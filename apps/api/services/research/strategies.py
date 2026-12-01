"""Strategy domain routes (contract §3)."""
from __future__ import annotations

import hashlib
import json
from typing import Optional

from fastapi import APIRouter, Body, Header, Request
from pydantic import BaseModel, Field

from qalib.config import API_PREFIX, PORT_AGENT, svc_url
from qalib.envelope import (CODE_BAD_PARAM, CODE_CONFLICT, CODE_NOT_FOUND, CODE_VALIDATION, CODE_STATE_CONFLICT,
                            ApiError, ok, page)
from qalib.rpc import Rpc, RpcError

from . import assets_service as assets
from . import runs_service as runs_svc
from .db import db, j, new_id, now, uj
from .deps import UserDep
from .runs_service import DEFAULT_BACKTEST
from .validator import validate_strategy_code

router = APIRouter()
agent_rpc = Rpc(svc_url(PORT_AGENT), timeout=15.0)

_SORT_KEYS = {"updated_at", "created_at", "name", "total_return", "sharpe"}


def _get_strategy_or_404(user: dict, sid: str):
    row = db.one("SELECT * FROM strategies WHERE id=? AND user_id=?", (sid, user["id"]))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "策略不存在")
    return row


def _last_success_summary(user_id: str, sid: str):
    row = db.one(
        "SELECT * FROM runs WHERE asset_type='strategy' AND asset_id=? AND user_id=? AND run_type='backtest' AND status='succeeded' ORDER BY created_at DESC LIMIT 1",
        (sid, user_id),
    )
    if not row:
        return None, None
    result = uj(row["result"], {}) or {}
    metrics = uj(row["metrics"], {}) or {}
    summary = {
        "run_id": row["id"], "status": row["status"], "finished_at": row["finished_at"],
        "total_return": metrics.get("total_return"), "sharpe": metrics.get("sharpe"),
        "max_drawdown": metrics.get("max_drawdown"), "trade_count": metrics.get("trade_count"),
        "annual_return": metrics.get("annual_return"), "data_version": row["data_version"],
    }
    thumb = [{"ts": p["ts"], "equity": p["equity"]} for p in result.get("equity", [])[-120:]]
    return summary, (thumb or None)


@router.get("/strategy/page")
def strategy_page(user: dict = UserDep, market: Optional[str] = None, reference_market: Optional[str] = None,
                  q: str = "", sort_by: str = "updated_at", sort_order: str = "desc",
                  offset: int = 0, limit: int = 20):
    limit = max(1, min(limit, 100))
    where, args = "user_id=?", [user["id"]]
    if market:
        where += " AND market=?"
        args.append(market)
    if reference_market:
        where += " AND reference_market=?"
        args.append(reference_market)
    if q:
        where += " AND (name LIKE ? OR description LIKE ?)"
        args += [f"%{q}%", f"%{q}%"]
    if sort_by not in _SORT_KEYS:
        sort_by = "updated_at"
    desc = sort_order.lower() != "asc"
    total = db.val(f"SELECT COUNT(*) FROM strategies WHERE {where}", tuple(args))
    if sort_by in ("total_return", "sharpe"):
        rows = db.all(f"SELECT * FROM strategies WHERE {where} ORDER BY updated_at DESC", tuple(args))
        all_items = []
        for r in rows:
            summary, thumb = _last_success_summary(user["id"], r["id"])
            all_items.append({
                "id": r["id"], "name": r["name"], "description": r["description"],
                "market": r["market"], "reference_market": r["reference_market"],
                "updated_at": r["updated_at"], "last_run_summary": summary, "equity_thumbnail": thumb,
            })
        with_val = [x for x in all_items if (x.get("last_run_summary") or {}).get(sort_by) is not None]
        no_val = [x for x in all_items if (x.get("last_run_summary") or {}).get(sort_by) is None]
        with_val.sort(key=lambda x: float(x["last_run_summary"][sort_by]), reverse=desc)
        items = (with_val + no_val)[offset:offset + limit]
        return ok(page(items, total, offset, limit))

    direction = "DESC" if desc else "ASC"
    rows = db.all(f"SELECT * FROM strategies WHERE {where} ORDER BY {sort_by} {direction} LIMIT ? OFFSET ?",
                  tuple(args + [limit, offset]))
    items = []
    for r in rows:
        summary, thumb = _last_success_summary(user["id"], r["id"])
        items.append({
            "id": r["id"], "name": r["name"], "description": r["description"],
            "market": r["market"], "reference_market": r["reference_market"],
            "updated_at": r["updated_at"], "last_run_summary": summary, "equity_thumbnail": thumb,
        })
    return ok(page(items, total, offset, limit))


@router.get("/strategy/versioned-page")
def versioned_page(user: dict = UserDep, market: Optional[str] = None, offset: int = 0, limit: int = 20):
    limit = max(1, min(limit, 100))
    where, args = "s.user_id=?", [user["id"]]
    if market:
        where += " AND s.market=?"
        args.append(market)
    exists_sql = "EXISTS(SELECT 1 FROM asset_versions v WHERE v.asset_type='strategy' AND v.asset_id=s.id)"
    rows = db.all(
        f"SELECT s.* FROM strategies s WHERE {where} AND {exists_sql} ORDER BY s.updated_at DESC LIMIT ? OFFSET ?",
        tuple(args + [limit, offset]),
    )
    total = db.val(f"SELECT COUNT(*) FROM strategies s WHERE {where} AND {exists_sql}", tuple(args))
    items = []
    for r in rows:
        vers = db.all("SELECT id, version_number, name, created_at FROM asset_versions WHERE asset_type='strategy' AND asset_id=? ORDER BY version_number", (r["id"],))
        items.append({
            "id": r["id"], "name": r["name"], "market": r["market"], "reference_market": r["reference_market"],
            "updated_at": r["updated_at"],
            "versions": [{"id": v["id"], "version_number": v["version_number"], "name": v["name"],
                          "updated_at": v["created_at"]} for v in vers],
        })
    return ok(page(items, total, offset, limit))


class StrategyCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = ""
    market: str
    reference_market: str


@router.post("/strategy", status_code=201)
def create_strategy(body: StrategyCreate, user: dict = UserDep):
    if body.market not in ("stock", "futures"):
        raise ApiError(CODE_BAD_PARAM, "market 必须是 stock 或 futures")
    if body.reference_market not in ("stock", "etf", "futures"):
        raise ApiError(CODE_BAD_PARAM, "reference_market 必须是 stock/etf/futures")
    s = assets.create_strategy(user["id"], body.name, body.description, body.market, body.reference_market)
    return ok({"id": s["id"]}, status_code=201)


@router.get("/strategy/{sid}")
def get_strategy(sid: str, user: dict = UserDep):
    row = _get_strategy_or_404(user, sid)
    params = uj(row["parameters"], {}) or {}
    return ok({
        "id": row["id"], "name": row["name"], "description": row["description"],
        "market": row["market"], "reference_market": row["reference_market"],
        "code": row["code"],
        "parameters": {"backtest": params.get("backtest", dict(DEFAULT_BACKTEST)),
                       "strategy": _code_strategy_params(row["code"])},
        "revision": row["revision"], "created_at": row["created_at"], "updated_at": row["updated_at"],
    })


def _code_strategy_params(code: str) -> dict:
    if not code:
        return {}
    try:
        import ast as _ast
        tree = _ast.parse(code)
        for node in tree.body:
            if isinstance(node, _ast.Assign):
                for t in node.targets:
                    if isinstance(t, _ast.Name) and t.id == "STRATEGY_PARAMS" and isinstance(node.value, _ast.Dict):
                        out = {}
                        for k, v in zip(node.value.keys, node.value.values):
                            key = k.value if isinstance(k, _ast.Constant) else _ast.unparse(k)
                            try:
                                out[key] = _ast.literal_eval(v)
                            except Exception:
                                out[key] = _ast.unparse(v)
                        return out
    except Exception:
        pass
    return {}


class StrategyPatch(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    code: Optional[str] = None
    parameters: Optional[dict] = None
    revision: int


@router.patch("/strategy/{sid}")
def patch_strategy(sid: str, body: StrategyPatch, user: dict = UserDep):
    row = _get_strategy_or_404(user, sid)
    if body.revision != row["revision"]:
        raise ApiError(CODE_CONFLICT, f"修订号不匹配：当前 revision={row['revision']}")
    if body.code is not None and body.code.strip():
        v = validate_strategy_code(body.code, row["market"], row["reference_market"])
        if not v["ok"]:
            raise ApiError(CODE_VALIDATION, "策略代码校验未通过", data={"errors": v["errors"]})
    params = uj(row["parameters"], {"backtest": {}, "strategy": {}}) or {}
    if body.parameters is not None:
        merged = {"backtest": params.get("backtest", {}), "strategy": params.get("strategy", {})}
        merged.update({k: v for k, v in body.parameters.items() if v is not None})
        params = merged
    with db.tx() as conn:
        conn.execute(
            "UPDATE strategies SET name=?, description=?, code=?, parameters=?, revision=revision+1, updated_at=? WHERE id=?",
            (body.name if body.name is not None else row["name"],
             body.description if body.description is not None else row["description"],
             body.code if body.code is not None else row["code"],
             j(params), now(), sid),
        )
    return ok({"revision": row["revision"] + 1, "updated_at": now()})


@router.delete("/strategy/{sid}")
def delete_strategy(sid: str, user: dict = UserDep, confirm_name: str = ""):
    row = _get_strategy_or_404(user, sid)
    if confirm_name != row["name"]:
        raise ApiError(CODE_BAD_PARAM, "confirm_name 与策略名称不匹配，删除需二次确认")
    with db.tx() as conn:
        conn.execute("DELETE FROM strategies WHERE id=?", (sid,))
        conn.execute("DELETE FROM asset_versions WHERE asset_type='strategy' AND asset_id=?", (sid,))
        conn.execute("UPDATE runs SET status='deleted' WHERE asset_type='strategy' AND asset_id=?", (sid,))
    return ok(None)


class ValidateCodeIn(BaseModel):
    code: str
    market: str = "stock"
    reference_market: str = "stock"
    scope: str = "full"


@router.post("/strategy/validate-code")
def validate_code(body: ValidateCodeIn, user: dict = UserDep):
    return ok(validate_strategy_code(body.code, body.market, body.reference_market, body.scope))


@router.post("/strategy/run-backtest/{sid}", status_code=201)
async def run_backtest(sid: str, request: Request, user: dict = UserDep,
                       idempotency_key: Optional[str] = Header(default=None)):
    try:
        body = await request.json()
        if not isinstance(body, dict):
            body = {}
    except Exception:
        body = {}
    fp = hashlib.sha256(json.dumps(body or {}, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    if idempotency_key:
        existing = runs_svc.check_idempotency(user["id"], idempotency_key, fp)
        if existing:
            row = db.one("SELECT id, status, params FROM runs WHERE id=?", (existing,))
            return ok({"run_id": existing, "status": row["status"] if row else "queued",
                       "params": uj(row["params"], {}) if row else {}}, status_code=201)
    _BT_KEYS = {"init_balance", "init_cash", "period_start", "period_end", "frequency",
                "slippage", "commission_rate", "margin_rate", "standard_symbol", "benchmark"}
    bt_override = (body or {}).get("backtest")
    if bt_override is None and body and any(k in body for k in _BT_KEYS):
        bt_override = {k: v for k, v in body.items() if k in _BT_KEYS}   # flat-body compatibility
    result = runs_svc.submit_backtest(
        user, sid,
        bt_override=bt_override,
        sp_override=(body or {}).get("strategy"),
        idem_key=idempotency_key, fingerprint=fp,
    )
    return ok(result, status_code=201)


@router.get("/strategy/runs/{sid}")
def strategy_runs(sid: str, user: dict = UserDep, offset: int = 0, limit: int = 20):
    _get_strategy_or_404(user, sid)
    limit = max(1, min(limit, 100))
    total = db.val("SELECT COUNT(*) FROM runs WHERE asset_type='strategy' AND asset_id=? AND user_id=? AND run_type='backtest'",
                   (sid, user["id"]))
    rows = db.all("SELECT * FROM runs WHERE asset_type='strategy' AND asset_id=? AND user_id=? AND run_type='backtest' ORDER BY created_at DESC LIMIT ? OFFSET ?",
                  (sid, user["id"], limit, offset))
    return ok(page([runs_svc.run_snapshot(r) for r in rows], total, offset, limit))


# ---------------- versions ----------------

@router.get("/strategy/{sid}/versions")
def list_versions(sid: str, user: dict = UserDep):
    _get_strategy_or_404(user, sid)
    rows = db.all("SELECT * FROM asset_versions WHERE asset_type='strategy' AND asset_id=? ORDER BY version_number", (sid,))
    return ok({
        "items": [{"id": v["id"], "asset_id": v["asset_id"], "run_id": v["run_id"],
                   "version_number": v["version_number"], "name": v["name"], "created_at": v["created_at"]}
                  for v in rows],
        "total": len(rows),
    })


class VersionCreate(BaseModel):
    run_id: Optional[str] = None
    name: Optional[str] = None


@router.post("/strategy/{sid}/versions", status_code=201)
def create_version(sid: str, body: VersionCreate, user: dict = UserDep):
    _get_strategy_or_404(user, sid)
    if body.run_id:
        r = db.one("SELECT * FROM runs WHERE id=? AND user_id=? AND asset_type='strategy' AND asset_id=?",
                   (body.run_id, user["id"], sid))
        if not r:
            raise ApiError(CODE_NOT_FOUND, "关联运行不存在")
    out = assets.save_version(user["id"], "strategy", sid, body.name or "", body.run_id)
    return ok({"version_id": out["version_id"], "version_number": out["version_number"]}, status_code=201)


def _get_version(user: dict, sid: str, vid: str):
    _get_strategy_or_404(user, sid)
    v = db.one("SELECT * FROM asset_versions WHERE id=? AND asset_type='strategy' AND asset_id=?", (vid, sid))
    if not v:
        raise ApiError(CODE_NOT_FOUND, "版本不存在")
    return v


@router.post("/strategy/{sid}/versions/{vid}/restore")
def restore_version(sid: str, vid: str, user: dict = UserDep):
    row = _get_strategy_or_404(user, sid)
    v = _get_version(user, sid, vid)
    val = validate_strategy_code(v["code"] or "", row["market"], row["reference_market"])
    if not val["ok"]:
        raise ApiError(CODE_VALIDATION, "版本代码未通过当前校验规则，无法恢复", data={"errors": val["errors"]})
    with db.tx() as conn:
        conn.execute("UPDATE strategies SET code=?, parameters=?, revision=revision+1, updated_at=? WHERE id=?",
                     (v["code"], v["parameters"], now(), sid))
    return ok({"revision": row["revision"] + 1, "restored_version": v["version_number"]})


class VersionPatch(BaseModel):
    name: str


@router.patch("/strategy/{sid}/versions/{vid}")
def patch_version(sid: str, vid: str, body: VersionPatch, user: dict = UserDep):
    _get_version(user, sid, vid)
    with db.tx() as conn:
        conn.execute("UPDATE asset_versions SET name=? WHERE id=?", (body.name, vid))
    return ok({"id": vid, "name": body.name})


@router.delete("/strategy/{sid}/versions/{vid}")
def delete_version(sid: str, vid: str, user: dict = UserDep):
    _get_version(user, sid, vid)
    with db.tx() as conn:
        conn.execute("DELETE FROM asset_versions WHERE id=?", (vid,))
    return ok(None)


# ---------------- AI repair / optimize (delegated to agent service) ----------------

class AiStrategyIn(BaseModel):
    code: Optional[str] = None
    errors: Optional[list] = None


def _agent_placeholder(user: dict, strategy_row, kind: str, extra_ctx: str = "") -> dict:
    return {
        "conversation_id": new_id("cv"),
        "run_id": new_id("ar"),
        "queued": True,
        "note": f"AI {kind}已排队（agent 服务离线兜底）{extra_ctx}",
    }


def _start_strategy_agent_run(user: dict, strategy_row, kind: str, title: str, prompt: str) -> dict:
    try:
        conv = agent_rpc.post(API_PREFIX + "/chat/conversations", user=user, json_body={"title": title[:60]})
        cid = (conv or {}).get("id")
        if not cid:
            return _agent_placeholder(user, strategy_row, kind)
        run = agent_rpc.post(API_PREFIX + "/chat/runs", user=user, json_body={
            "conversation_id": cid,
            "input": prompt,
            "active_strategy_id": strategy_row["id"],
            "approval_mode": "ask",
        })
        return {
            "conversation_id": (run or {}).get("conversation_id") or cid,
            "run_id": (run or {}).get("run_id") or new_id("ar"),
            "queued": True,
        }
    except RpcError as e:
        if e.status >= 500:
            return _agent_placeholder(user, strategy_row, kind)
        raise ApiError(e.code, e.message)


@router.post("/strategy/{sid}/ai-repair")
def ai_repair(sid: str, user: dict = UserDep, body: Optional[AiStrategyIn] = Body(default=None)):
    row = _get_strategy_or_404(user, sid)
    target_code = (body.code if body and body.code is not None else row["code"]) or ""
    val = validate_strategy_code(target_code, row["market"], row["reference_market"])
    val_errors = val.get("errors") or (body.errors if body and body.errors else [])
    failed_run = db.one(
        "SELECT id, error, created_at FROM runs WHERE asset_type='strategy' AND asset_id=? AND user_id=? AND status='failed' ORDER BY created_at DESC LIMIT 1",
        (sid, user["id"]),
    )
    diag_lines = []
    if val_errors:
        diag_lines.append("语法/规范校验错误：\n" + "\n".join(f"- {e.get('message') or e}" if isinstance(e, dict) else f"- {e}" for e in val_errors[:8]))
    if failed_run and failed_run["error"]:
        diag_lines.append(f"最近一次回测失败信息（run={failed_run['id']}）：{failed_run['error']}")
    if not diag_lines:
        diag_lines.append("当前代码未检出显式语法错误，请排查潜在运行时异常（如空历史K线、None收盘价、持仓键判断、股票手数/期货开平仓API误用）并修复加固。")
    diag_block = "\n".join(diag_lines)
    prompt = (
        f"请帮我修复策略「{row['name']}」（id={sid}，市场={row['market']}/{row['reference_market']}）。\n\n"
        f"【诊断线索】\n{diag_block}\n\n"
        f"【当前策略代码】\n```python\n{target_code[:6000]}\n```\n\n"
        f"请定位问题根因，编写符合平台规范的完整可运行策略代码，直接调用 edit_strategy 工具（strategy_id=\"{sid}\"）提交修复代码，并简要说明修复点。"
    )
    res = _start_strategy_agent_run(user, row, "修复", f"AI 修复 · {row['name']}", prompt)
    return ok(res, status_code=202)


@router.post("/strategy/{sid}/ai-optimize")
def ai_optimize(sid: str, user: dict = UserDep, body: Optional[AiStrategyIn] = Body(default=None)):
    row = _get_strategy_or_404(user, sid)
    target_code = (body.code if body and body.code is not None else row["code"]) or ""
    summary, _ = _last_success_summary(user["id"], sid)
    if summary:
        baseline = (
            f"最近回测基线（run={summary.get('run_id')}）：累计收益 {summary.get('total_return')}，"
            f"年化收益 {summary.get('annual_return')}，夏普 {summary.get('sharpe')}，"
            f"最大回撤 {summary.get('max_drawdown')}，交易 {summary.get('trade_count')} 笔。"
        )
    else:
        baseline = "暂无历史成功回测基线，请结合代码逻辑进行信号质量与风控结构优化。"
    prompt = (
        f"请帮我优化策略「{row['name']}」（id={sid}，市场={row['market']}/{row['reference_market']}）。\n\n"
        f"【回测基线】\n{baseline}\n\n"
        f"【当前策略代码】\n```python\n{target_code[:6000]}\n```\n\n"
        f"请从趋势/动量过滤、波动率动态仓位或止损止盈风控等维度优化该策略（注意仅可使用 math/statistics 标准库与平台 ctx API，保留可调参数在 STRATEGY_PARAMS 中），"
        f"直接调用 edit_strategy 工具（strategy_id=\"{sid}\"）提交优化后的完整代码，并总结核心改进点。"
    )
    res = _start_strategy_agent_run(user, row, "优化", f"AI 优化 · {row['name']}", prompt)
    return ok(res, status_code=202)
