# 资产域服务：策略/因子 CRUD + 修订号冲突 + 版本族
import json

from ..core.errors import ApiError
from ..models.db import db, new_id, now_iso
from . import validator

DEFAULT_BACKTEST_PARAMS = {
    "engine": "real",
    "init_balance": 1_000_000,
    "frequency": "1d",
    "commission_rate": 1.0,
    "slippage": 0.0,
    "period_start": "20240102",
    "period_end": "20251231",
    "standard_symbol": "上证指数",
}


def _table(asset_type: str) -> str:
    return "strategies" if asset_type == "strategy" else "factors"


def get_asset(asset_type: str, asset_id: str) -> dict | None:
    return db.one(f"SELECT * FROM {_table(asset_type)} WHERE id=?", (asset_id,))


def require_asset(asset_type: str, asset_id: str, user_id: str) -> dict:
    from ..core.auth import assert_owner
    what = "策略" if asset_type == "strategy" else "因子"
    return assert_owner(get_asset(asset_type, asset_id), user_id, what)


def create_asset(asset_type: str, user_id: str, body: dict) -> dict:
    name = (body.get("name") or "").strip()
    if not name:
        raise ApiError(40001, "名称不能为空")
    market = body.get("market")
    if market not in ("stock", "futures"):
        raise ApiError(40001, "market 必须为 stock 或 futures")
    aid = new_id()
    if asset_type == "strategy":
        rm = body.get("reference_market", market)
        if rm not in ("stock", "etf", "futures"):
            raise ApiError(40001, "reference_market 必须为 stock/etf/futures")
        db.execute("INSERT INTO strategies(id,user_id,name,description,market,reference_market,created_at,updated_at)"
                   " VALUES(?,?,?,?,?,?,?,?)",
                   (aid, user_id, name, body.get("description", ""), market, rm, now_iso(), now_iso()))
    else:
        db.execute("INSERT INTO factors(id,user_id,name,description,market,code_type,created_at,updated_at)"
                   " VALUES(?,?,?,?,?,?,?,?)",
                   (aid, user_id, name, body.get("description", ""), market,
                    body.get("code_type", "formula"), now_iso(), now_iso()))
    return {"id": aid}


def asset_detail(asset_type: str, row: dict) -> dict:
    params = json.loads(row.get("parameters") or "{}")
    out = {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "market": row["market"],
        "revision": row["revision"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    if asset_type == "strategy":
        out["reference_market"] = row["reference_market"]
        out["code"] = row["code"]
        parsed = validator.parse_strategy_params(row["code"] or "")
        out["parameters"] = {
            "backtest": {**DEFAULT_BACKTEST_PARAMS, **(params.get("backtest") or {})},
            "strategy": parsed if isinstance(parsed, dict) else {},
        }
    else:
        out["code_type"] = row["code_type"]
        out["code"] = row["code"]
        out["parameters"] = {
            "analysis": {**DEFAULT_ANALYSIS_PARAMS, **(params.get("analysis") or {})},
        }
    return out


DEFAULT_ANALYSIS_PARAMS = {
    "period_start": "20240102",
    "period_end": "20251231",
    "adjustment_cycle": 5,
    "group_number": 5,
    "factor_direction": 1,
    "stock_pool": "沪深300",
    "market_type": None,
}


def patch_asset(asset_type: str, row: dict, user_id: str, body: dict) -> dict:
    """修订号乐观锁：revision 不匹配返回 40901。"""
    expected = body.get("revision")
    if expected is None:
        raise ApiError(40001, "缺少 revision 字段")
    if expected != row["revision"]:
        raise ApiError(40901, f"修订号冲突：当前 revision={row['revision']}",
                       {"current_revision": row["revision"]})
    table = _table(asset_type)
    sets, args = [], []
    if "name" in body:
        if not (body["name"] or "").strip():
            raise ApiError(40001, "名称不能为空")
        sets.append("name=?"); args.append(body["name"].strip())
    if "description" in body:
        sets.append("description=?"); args.append(body["description"])
    if "code" in body:
        sets.append("code=?"); args.append(body["code"])
    if asset_type == "factor" and "code_type" in body:
        if body["code_type"] not in ("formula", "python"):
            raise ApiError(40001, "code_type 必须为 formula 或 python")
        sets.append("code_type=?"); args.append(body["code_type"])
    if "parameters" in body:
        params = json.loads(row["parameters"] or "{}")
        for section, values in (body["parameters"] or {}).items():
            merged = params.get(section) or {}
            merged.update(values or {})
            params[section] = merged
        sets.append("parameters=?"); args.append(json.dumps(params, ensure_ascii=False))
    if not sets:
        raise ApiError(40001, "没有可更新的字段")
    sets.append("revision=?"); args.append(row["revision"] + 1)
    sets.append("updated_at=?"); args.append(now_iso())
    args.extend([row["id"], user_id])
    db.execute(f"UPDATE {table} SET {', '.join(sets)} WHERE id=? AND user_id=?", args)
    return asset_detail(asset_type, require_asset(asset_type, row["id"], user_id))


def delete_asset(asset_type: str, row: dict, user_id: str, confirm_name: str | None):
    if confirm_name != row["name"]:
        raise ApiError(40001, f"confirm_name 与资产名称不匹配（需要 '{row['name']}'）")
    db.execute(f"DELETE FROM {_table(asset_type)} WHERE id=? AND user_id=?", (row["id"], user_id))
    db.execute("DELETE FROM asset_versions WHERE asset_type=? AND asset_id=?", (asset_type, row["id"]))
    return {"deleted": True}


# ---------- 版本族 ----------

def list_versions(asset_type: str, asset_id: str, user_id: str) -> list[dict]:
    require_asset(asset_type, asset_id, user_id)
    rows = db.query("SELECT * FROM asset_versions WHERE asset_type=? AND asset_id=? ORDER BY version_number",
                    (asset_type, asset_id))
    return [version_summary(r) for r in rows]


def version_summary(r: dict) -> dict:
    return {"id": r["id"], "asset_id": r["asset_id"], "run_id": r["run_id"],
            "version_number": r["version_number"], "name": r["name"], "created_at": r["created_at"]}


def create_version(asset_type: str, asset_id: str, user_id: str, body: dict) -> dict:
    row = require_asset(asset_type, asset_id, user_id)
    run_id = body.get("run_id")
    if run_id:
        run = db.one("SELECT * FROM runs WHERE id=? AND user_id=?", (run_id, user_id))
        if not run:
            raise ApiError(40401, "关联运行不存在")
        code = run["code"]
        params = run["params"]
    else:
        code = row["code"]
        params = row["parameters"]
    last = db.one("SELECT MAX(version_number) AS n FROM asset_versions WHERE asset_type=? AND asset_id=?",
                  (asset_type, asset_id))
    number = (last["n"] or 0) + 1
    vid = new_id()
    db.execute("INSERT INTO asset_versions(id,user_id,asset_type,asset_id,version_number,name,code,parameters,code_type,run_id,created_at)"
               " VALUES(?,?,?,?,?,?,?,?,?,?,?)",
               (vid, user_id, asset_type, asset_id, number, body.get("name") or f"v{number}",
                code, params, row.get("code_type") if asset_type == "factor" else None, run_id, now_iso()))
    return {"version_id": vid, "version_number": number}


def restore_version(asset_type: str, asset_id: str, version_id: str, user_id: str) -> dict:
    row = require_asset(asset_type, asset_id, user_id)
    v = db.one("SELECT * FROM asset_versions WHERE id=? AND asset_type=? AND asset_id=?",
               (version_id, asset_type, asset_id))
    if not v:
        raise ApiError(40401, "版本不存在")
    params = json.loads(row["parameters"] or "{}")
    if asset_type == "factor":
        # 版本参数保存的是分析参数节，恢复为 {analysis: ...}
        if "analysis" not in params and params:
            params = {"analysis": params}
    db.execute(f"UPDATE {_table(asset_type)} SET code=?, parameters=?, revision=revision+1, updated_at=? WHERE id=?",
               (v["code"], json.dumps(params, ensure_ascii=False), now_iso(), asset_id))
    return {"restored": True, "version_id": version_id, "revision": row["revision"] + 1}


def rename_version(asset_type: str, asset_id: str, version_id: str, user_id: str, name: str) -> dict:
    require_asset(asset_type, asset_id, user_id)
    v = db.one("SELECT * FROM asset_versions WHERE id=? AND asset_type=? AND asset_id=?",
               (version_id, asset_type, asset_id))
    if not v:
        raise ApiError(40401, "版本不存在")
    db.execute("UPDATE asset_versions SET name=? WHERE id=?", ((name or "").strip() or v["name"], version_id))
    return {"version_id": version_id, "name": (name or "").strip() or v["name"]}


def delete_version(asset_type: str, asset_id: str, version_id: str, user_id: str) -> dict:
    require_asset(asset_type, asset_id, user_id)
    v = db.one("SELECT * FROM asset_versions WHERE id=? AND asset_type=? AND asset_id=?",
               (version_id, asset_type, asset_id))
    if not v:
        raise ApiError(40401, "版本不存在")
    db.execute("DELETE FROM asset_versions WHERE id=?", (version_id,))
    return {"deleted": True}


def asset_page(asset_type: str, user_id: str, market: str | None, reference_market: str | None,
               q: str | None, offset: int, limit: int) -> list[dict]:
    where, args = ["user_id=?"], [user_id]
    if market:
        where.append("market=?"); args.append(market)
    if asset_type == "strategy" and reference_market:
        where.append("reference_market=?"); args.append(reference_market)
    if q:
        where.append("(name LIKE ? OR description LIKE ? OR code LIKE ?)")
        args.extend([f"%{q}%"] * 3)
    rows = db.query(f"SELECT * FROM {_table(asset_type)} WHERE {' AND '.join(where)} ORDER BY updated_at DESC", tuple(args))
    return [card(asset_type, r) for r in rows]


def card(asset_type: str, row: dict) -> dict:
    """列表卡片：含最近运行摘要与净值缩略图。"""
    run = db.one("SELECT * FROM runs WHERE asset_type=? AND asset_id=? AND status='succeeded' AND metrics IS NOT NULL"
                 " ORDER BY created_at DESC LIMIT 1", (asset_type, row["id"]))
    last_run_summary = None
    thumbnail = None
    if run:
        metrics = json.loads(run["metrics"])
        last_run_summary = {"run_id": run["id"], "status": run["status"],
                            "total_return": metrics.get("total_return"),
                            "sharpe": metrics.get("sharpe"), "max_drawdown": metrics.get("max_drawdown"),
                            "finished_at": run["finished_at"]}
        result = json.loads(run["result"] or "{}")
        equity = result.get("equity") or []
        if equity:
            n = len(equity)
            thumbnail = [{"ts": equity[i]["ts"], "equity": round(equity[i]["equity"], 2)}
                         for i in range(0, n, max(1, n // 20))][:20]
    out = {"id": row["id"], "name": row["name"], "description": row["description"],
           "market": row["market"], "updated_at": row["updated_at"],
           "last_run_summary": last_run_summary, "equity_thumbnail": thumbnail}
    if asset_type == "strategy":
        out["reference_market"] = row["reference_market"]
    else:
        out["code_type"] = row["code_type"]
    return out
