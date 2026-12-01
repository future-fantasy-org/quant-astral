"""Asset (strategy / factor) persistence helpers."""
from __future__ import annotations

from typing import Optional

from qalib.envelope import ApiError, CODE_NOT_FOUND, CODE_VALIDATION

from .db import db, j, new_id, now, uj


def create_strategy(user_id: str, name: str, description: str, market: str, reference_market: str,
                    code: str = "", parameters: Optional[dict] = None) -> dict:
    sid = new_id("st")
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO strategies(id, user_id, name, description, market, reference_market, code, parameters, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (sid, user_id, name.strip() or "未命名策略", description or "", market, reference_market,
             code or "", j(parameters or {"backtest": {}, "strategy": {}}), now(), now()),
        )
    return get_strategy(user_id, sid)


def create_factor(user_id: str, name: str, description: str, market: str, code_type: str = "formula",
                  code: str = "", parameters: Optional[dict] = None) -> dict:
    fid = new_id("fc")
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO factors(id, user_id, name, description, market, code_type, code, parameters, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (fid, user_id, name.strip() or "未命名因子", description or "", market, code_type, code or "",
             j(parameters or {}), now(), now()),
        )
    return get_factor(user_id, fid)


def get_strategy(user_id: str, strategy_id: str) -> dict:
    row = db.one("SELECT * FROM strategies WHERE id=? AND user_id=?", (strategy_id, user_id))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "策略不存在")
    return {
        "id": row["id"], "name": row["name"], "description": row["description"],
        "market": row["market"], "reference_market": row["reference_market"],
        "code": row["code"], "parameters": uj(row["parameters"], {"backtest": {}, "strategy": {}}),
        "revision": row["revision"], "created_at": row["created_at"], "updated_at": row["updated_at"],
    }


def get_factor(user_id: str, factor_id: str) -> dict:
    row = db.one("SELECT * FROM factors WHERE id=? AND user_id=?", (factor_id, user_id))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "因子不存在")
    return {
        "id": row["id"], "name": row["name"], "description": row["description"],
        "market": row["market"], "code_type": row["code_type"], "code": row["code"],
        "parameters": uj(row["parameters"], {}), "revision": row["revision"],
        "created_at": row["created_at"], "updated_at": row["updated_at"],
    }


def save_version(user_id: str, asset_type: str, asset_id: str, name: str, run_id: Optional[str] = None) -> dict:
    table = "strategies" if asset_type == "strategy" else "factors"
    row = db.one(f"SELECT * FROM {table} WHERE id=? AND user_id=?", (asset_id, user_id))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "资产不存在")
    if asset_type == "strategy":
        code = row["code"] or ""
        if code.strip():
            from .validator import validate_strategy_code
            val = validate_strategy_code(code, row["market"], row["reference_market"])
            if not val["ok"]:
                raise ApiError(CODE_VALIDATION, "策略代码校验未通过，不能保存版本", data={"errors": val["errors"]})
    num = db.val("SELECT COALESCE(MAX(version_number),0)+1 FROM asset_versions WHERE asset_type=? AND asset_id=?",
                 (asset_type, asset_id)) or 1
    vid = new_id("v")
    with db.tx() as conn:
        conn.execute(
            "INSERT INTO asset_versions(id, asset_type, asset_id, run_id, version_number, name, code, parameters, created_at) VALUES(?,?,?,?,?,?,?,?,?)",
            (vid, asset_type, asset_id, run_id, num, name or f"v{num}", row["code"], row["parameters"], now()),
        )
    return {"version_id": vid, "version_number": num, "name": name or f"v{num}"}


# internal read models (for agent / simulation services)

def int_strategy(user_id: Optional[str], strategy_id: str) -> dict:
    if user_id:
        row = db.one("SELECT * FROM strategies WHERE id=? AND user_id=?", (strategy_id, user_id))
    else:
        row = db.one("SELECT * FROM strategies WHERE id=?", (strategy_id,))
    if not row:
        raise ApiError(CODE_NOT_FOUND, "策略不存在")
    return {
        "id": row["id"], "user_id": row["user_id"], "name": row["name"], "description": row["description"],
        "market": row["market"], "reference_market": row["reference_market"], "code": row["code"],
        "parameters": uj(row["parameters"], {}), "revision": row["revision"],
        "created_at": row["created_at"], "updated_at": row["updated_at"],
    }


def int_strategy_version(vid: str) -> dict:
    v = db.one("SELECT * FROM asset_versions WHERE id=? AND asset_type='strategy'", (vid,))
    if not v:
        raise ApiError(CODE_NOT_FOUND, "策略版本不存在")
    strat = db.one("SELECT * FROM strategies WHERE id=?", (v["asset_id"],))
    return {
        "id": v["id"], "strategy_id": v["asset_id"], "run_id": v["run_id"],
        "version_number": v["version_number"], "name": v["name"],
        "code": v["code"], "parameters": uj(v["parameters"], {}),
        "market": strat["market"] if strat else None,
        "reference_market": strat["reference_market"] if strat else None,
        "strategy_name": strat["name"] if strat else None,
        "user_id": strat["user_id"] if strat else None,
        "created_at": v["created_at"],
    }
