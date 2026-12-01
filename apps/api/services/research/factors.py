"""Factor domain routes (contract §4)."""
from __future__ import annotations

import hashlib
import json
from typing import Optional

from fastapi import APIRouter, Header, Request
from pydantic import BaseModel, Field

from qalib.envelope import CODE_BAD_PARAM, CODE_CONFLICT, CODE_NOT_FOUND, ApiError, ok, page

from . import assets_service as assets
from . import runs_service as runs_svc
from .db import db, new_id, now, uj
from .deps import UserDep
from .validator import validate_factor_code

router = APIRouter()


def _get_factor_or_404(user: dict, fid: str):
    row = db.one("SELECT * FROM factors WHERE id=? AND user_id=?", (fid, user["id"]))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "因子不存在")
    return row


def _last_analysis(user_id: str, fid: str):
    row = db.one(
        "SELECT * FROM runs WHERE asset_type='factor' AND asset_id=? AND user_id=? AND run_type='factor_analysis' AND status='succeeded' ORDER BY created_at DESC LIMIT 1",
        (fid, user_id),
    )
    if not row:
        return None, None
    result = uj(row["result"], {}) or {}
    fd = result.get("factor_data") or {}
    summary = {
        "run_id": row["id"], "status": row["status"], "finished_at": row["finished_at"],
        "ic_mean": fd.get("ic_mean"), "icir": fd.get("icir"), "rank_ic_mean": fd.get("rank_ic_mean"),
        "monotonicity": fd.get("monotonicity"), "long_short_annual": fd.get("long_short_annual"),
        "data_version": row["data_version"],
    }
    rc = result.get("return_chart") or {}
    thumb = None
    if rc.get("long_short"):
        thumb = [{"ts": p["ts"], "equity": p["value"]} for p in rc["long_short"][-120:]]
    return summary, thumb


@router.get("/factor/page")
def factor_page(user: dict = UserDep, market: Optional[str] = None, q: str = "",
                offset: int = 0, limit: int = 20):
    limit = max(1, min(limit, 100))
    where, args = "user_id=?", [user["id"]]
    if market:
        where += " AND market=?"
        args.append(market)
    if q:
        where += " AND (name LIKE ? OR description LIKE ?)"
        args += [f"%{q}%", f"%{q}%"]
    total = db.val(f"SELECT COUNT(*) FROM factors WHERE {where}", tuple(args))
    rows = db.all(f"SELECT * FROM factors WHERE {where} ORDER BY updated_at DESC LIMIT ? OFFSET ?",
                  tuple(args + [limit, offset]))
    items = []
    for r in rows:
        summary, thumb = _last_analysis(user["id"], r["id"])
        items.append({
            "id": r["id"], "name": r["name"], "description": r["description"], "market": r["market"],
            "code_type": r["code_type"], "updated_at": r["updated_at"],
            "last_analysis_summary": summary, "return_thumbnail": thumb,
        })
    return ok(page(items, total, offset, limit))


class FactorCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = ""
    market: str
    code_type: str = "formula"
    code: str = ""


@router.post("/factor", status_code=201)
def create_factor(body: FactorCreate, user: dict = UserDep):
    if body.market not in ("stock", "futures"):
        raise ApiError(CODE_BAD_PARAM, "market 必须是 stock 或 futures")
    if body.code_type not in ("formula", "python"):
        raise ApiError(CODE_BAD_PARAM, "code_type 必须是 formula 或 python")
    f = assets.create_factor(user["id"], body.name, body.description, body.market, body.code_type, body.code)
    return ok({"id": f["id"]}, status_code=201)


@router.get("/factor/{fid}")
def get_factor(fid: str, user: dict = UserDep):
    row = _get_factor_or_404(user, fid)
    return ok({
        "id": row["id"], "name": row["name"], "description": row["description"], "market": row["market"],
        "code_type": row["code_type"], "code": row["code"], "parameters": uj(row["parameters"], {}),
        "revision": row["revision"], "created_at": row["created_at"], "updated_at": row["updated_at"],
    })


class FactorPatch(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    code: Optional[str] = None
    code_type: Optional[str] = None
    parameters: Optional[dict] = None
    revision: int


@router.patch("/factor/{fid}")
def patch_factor(fid: str, body: FactorPatch, user: dict = UserDep):
    row = _get_factor_or_404(user, fid)
    if body.revision != row["revision"]:
        raise ApiError(CODE_CONFLICT, f"修订号不匹配：当前 revision={row['revision']}")
    code_type = row["code_type"]
    if body.code_type is not None:
        if body.code_type not in ("formula", "python"):
            raise ApiError(CODE_BAD_PARAM, "code_type 必须是 formula 或 python")
        code_type = body.code_type  # switching keeps code text as-is
    params = uj(row["parameters"], {}) or {}
    if body.parameters is not None:
        params.update(body.parameters)
    with db.tx() as conn:
        conn.execute("UPDATE factors SET name=?, description=?, code=?, code_type=?, parameters=?, revision=revision+1, updated_at=? WHERE id=?",
                     (body.name if body.name is not None else row["name"],
                      body.description if body.description is not None else row["description"],
                      body.code if body.code is not None else row["code"],
                      code_type, json.dumps(params, ensure_ascii=False), now(), fid))
    return ok({"revision": row["revision"] + 1})


@router.delete("/factor/{fid}")
def delete_factor(fid: str, user: dict = UserDep, confirm_name: str = ""):
    row = _get_factor_or_404(user, fid)
    if confirm_name != row["name"]:
        raise ApiError(CODE_BAD_PARAM, "confirm_name 与因子名称不匹配，删除需二次确认")
    with db.tx() as conn:
        conn.execute("DELETE FROM factors WHERE id=?", (fid,))
        conn.execute("DELETE FROM asset_versions WHERE asset_type='factor' AND asset_id=?", (fid,))
        conn.execute("UPDATE runs SET status='deleted' WHERE asset_type='factor' AND asset_id=?", (fid,))
    return ok(None)


class FactorValidateIn(BaseModel):
    code: str
    code_type: str = "formula"
    market: str = "stock"
    scope: str = "full"


@router.post("/factor/validate-code")
def validate_code(body: FactorValidateIn, user: dict = UserDep):
    return ok(validate_factor_code(body.code, body.code_type, body.market, body.scope))


@router.post("/factor/run-analysis/{fid}", status_code=201)
async def run_analysis(fid: str, request: Request, user: dict = UserDep,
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
    result = runs_svc.submit_factor_analysis(user, fid, body or None)
    if idempotency_key:
        with db.tx() as conn:
            conn.execute("INSERT OR IGNORE INTO idempotency_keys(key, user_id, fingerprint, run_id, created_at) VALUES(?,?,?,?,?)",
                         (idempotency_key, user["id"], fp, result["run_id"], now()))
    return ok(result, status_code=201)


@router.get("/factor/runs/{fid}")
def factor_runs(fid: str, user: dict = UserDep, offset: int = 0, limit: int = 20):
    _get_factor_or_404(user, fid)
    limit = max(1, min(limit, 100))
    total = db.val("SELECT COUNT(*) FROM runs WHERE asset_type='factor' AND asset_id=? AND user_id=? AND run_type='factor_analysis'",
                   (fid, user["id"]))
    rows = db.all("SELECT * FROM runs WHERE asset_type='factor' AND asset_id=? AND user_id=? AND run_type='factor_analysis' ORDER BY created_at DESC LIMIT ? OFFSET ?",
                  (fid, user["id"], limit, offset))
    return ok(page([runs_svc.run_snapshot(r) for r in rows], total, offset, limit))


# ---------------- versions ----------------

@router.get("/factor/{fid}/versions")
def list_versions(fid: str, user: dict = UserDep):
    _get_factor_or_404(user, fid)
    rows = db.all("SELECT * FROM asset_versions WHERE asset_type='factor' AND asset_id=? ORDER BY version_number", (fid,))
    return ok({
        "items": [{"id": v["id"], "asset_id": v["asset_id"], "run_id": v["run_id"],
                   "version_number": v["version_number"], "name": v["name"], "created_at": v["created_at"]}
                  for v in rows],
        "total": len(rows),
    })


class VersionCreate(BaseModel):
    run_id: Optional[str] = None
    name: Optional[str] = None


@router.post("/factor/{fid}/versions", status_code=201)
def create_version(fid: str, body: VersionCreate, user: dict = UserDep):
    _get_factor_or_404(user, fid)
    if body.run_id:
        r = db.one("SELECT * FROM runs WHERE id=? AND user_id=? AND asset_type='factor' AND asset_id=?",
                   (body.run_id, user["id"], fid))
        if not r:
            raise ApiError(CODE_NOT_FOUND, "关联运行不存在")
    out = assets.save_version(user["id"], "factor", fid, body.name or "", body.run_id)
    return ok({"version_id": out["version_id"], "version_number": out["version_number"]}, status_code=201)


def _get_version(user: dict, fid: str, vid: str):
    _get_factor_or_404(user, fid)
    v = db.one("SELECT * FROM asset_versions WHERE id=? AND asset_type='factor' AND asset_id=?", (vid, fid))
    if not v:
        raise ApiError(CODE_NOT_FOUND, "版本不存在")
    return v


@router.post("/factor/{fid}/versions/{vid}/restore")
def restore_version(fid: str, vid: str, user: dict = UserDep):
    row = _get_factor_or_404(user, fid)
    v = _get_version(user, fid, vid)
    with db.tx() as conn:
        conn.execute("UPDATE factors SET code=?, parameters=?, revision=revision+1, updated_at=? WHERE id=?",
                     (v["code"], v["parameters"], now(), fid))
    return ok({"revision": row["revision"] + 1, "restored_version": v["version_number"]})


class VersionPatch(BaseModel):
    name: str


@router.patch("/factor/{fid}/versions/{vid}")
def patch_version(fid: str, vid: str, body: VersionPatch, user: dict = UserDep):
    _get_version(user, fid, vid)
    with db.tx() as conn:
        conn.execute("UPDATE asset_versions SET name=? WHERE id=?", (body.name, vid))
    return ok({"id": vid, "name": body.name})


@router.delete("/factor/{fid}/versions/{vid}")
def delete_version(fid: str, vid: str, user: dict = UserDep):
    _get_version(user, fid, vid)
    with db.tx() as conn:
        conn.execute("DELETE FROM asset_versions WHERE id=?", (vid,))
    return ok(None)


# ---------------- to-strategy & ai-optimize ----------------

class ToStrategyIn(BaseModel):
    name: Optional[str] = None
    strategy_name: Optional[str] = None
    market: Optional[str] = None
    description: Optional[str] = None
    top_n: Optional[int] = None
    rebalance_days: Optional[int] = None


def _start_factor_agent_run(user: dict, title: str, prompt: str, *, fid: str, sid: Optional[str] = None) -> dict:
    from qalib.config import API_PREFIX, PORT_AGENT, svc_url
    from qalib.rpc import Rpc, RpcError
    rpc = Rpc(svc_url(PORT_AGENT), timeout=15.0)
    try:
        conv = rpc.post(API_PREFIX + "/chat/conversations", user=user, json_body={"title": title[:60]})
        cid = (conv or {}).get("id")
        if not cid:
            return {"conversation_id": new_id("cv"), "run_id": new_id("ar"), "queued": True}
        run = rpc.post(API_PREFIX + "/chat/runs", user=user, json_body={
            "conversation_id": cid,
            "input": prompt,
            "active_factor_id": fid,
            "active_strategy_id": sid,
            "approval_mode": "ask",
        })
        return {
            "conversation_id": (run or {}).get("conversation_id") or cid,
            "run_id": (run or {}).get("run_id") or new_id("ar"),
            "queued": True,
        }
    except RpcError as e:
        if e.status >= 500:
            return {"conversation_id": new_id("cv"), "run_id": new_id("ar"), "queued": True}
        raise ApiError(e.code, e.message)


@router.post("/factor/{fid}/to-strategy", status_code=201)
def to_strategy(fid: str, body: ToStrategyIn, user: dict = UserDep):
    row = _get_factor_or_404(user, fid)
    market = body.market or ("futures" if row["market"] == "futures" else "stock")
    reference_market = "futures" if market == "futures" else "stock"
    sname = (body.strategy_name or body.name or f"{row['name']}-策略").strip()
    strat = assets.create_strategy(user["id"], sname,
                                   body.description or f"由因子「{row['name']}」转化生成的量化策略",
                                   market, reference_market)
    rebal = body.rebalance_days or 5
    prompt = (
        f"请将因子「{row['name']}」（id={fid}，市场={market}，模式={row['code_type']}）转化为完整可运行的交易策略，"
        f"并写入已创建的策略壳「{sname}」（strategy_id=\"{strat['id']}\"，建议调仓周期 {rebal} 日）。\n\n"
        f"【因子定义】\n```\n{(row['code'] or '')[:4000]}\n```\n\n"
        f"请直接调用 edit_strategy 工具（strategy_id=\"{strat['id']}\"）提交生成的策略代码，先不要自动发起回测。"
    )
    ag = _start_factor_agent_run(user, f"因子转策略 · {row['name']}", prompt, fid=fid, sid=strat["id"])
    return ok({"strategy_id": strat["id"], **ag}, status_code=201)


@router.post("/factor/{fid}/ai-optimize", status_code=202)
def ai_optimize(fid: str, user: dict = UserDep):
    row = _get_factor_or_404(user, fid)
    last_run = db.one(
        "SELECT id, result FROM runs WHERE asset_type='factor' AND asset_id=? AND user_id=? AND status='succeeded' ORDER BY created_at DESC LIMIT 1",
        (fid, user["id"]),
    )
    fd = ((uj(last_run["result"], {}) or {}).get("factor_data") or {}) if last_run else {}
    baseline = (
        f"最近因子分析基线：IC均值={fd.get('ic_mean')}，IR={fd.get('ir')}，t统计量={fd.get('t_stat')}。"
        if fd else "暂无历史因子分析基线。"
    )
    prompt = (
        f"请帮我优化因子「{row['name']}」（id={fid}，市场={row['market']}，模式={row['code_type']}）。\n\n"
        f"【分析基线】\n{baseline}\n\n"
        f"【当前因子定义】\n```\n{(row['code'] or '')[:4000]}\n```\n\n"
        f"请从平滑降噪、波动率归一化或动量/反转周期改进角度优化该因子，直接调用 edit_factor 工具（factor_id=\"{fid}\"）提交优化后的因子代码，并简要说明改进逻辑。"
    )
    ag = _start_factor_agent_run(user, f"AI 优化因子 · {row['name']}", prompt, fid=fid)
    return ok(ag, status_code=202)
