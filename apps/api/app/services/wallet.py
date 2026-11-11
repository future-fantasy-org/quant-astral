# 钱包服务：算力余额查询 + 固定扣减（回测 50 / 分析 30 / 调优 20每候选 / LLM 5每次）
from ..core.errors import ApiError
from ..models.db import db, now_iso

COST_BACKTEST = 50
COST_ANALYSIS = 30
COST_TUNING_PER_CANDIDATE = 20
COST_LLM = 5


def get_wallet(user_id: str) -> dict:
    w = db.one("SELECT * FROM wallets WHERE user_id=?", (user_id,))
    if not w:
        db.execute("INSERT INTO wallets(user_id,computing_power,updated_at) VALUES(?,10000,?)",
                   (user_id, now_iso()))
        w = db.one("SELECT * FROM wallets WHERE user_id=?", (user_id,))
    return {"computingPower": w["computing_power"], "freeBalance": w["free_balance"],
            "rechargeBalance": w["recharge_balance"], "giftBalance": w["gift_balance"],
            "subscriptionBalance": w["subscription_balance"], "debt": w["debt"],
            "updated_at": w["updated_at"]}


def deduct(user_id: str, amount: int, reason: str) -> int:
    """扣减算力；不足抛 41001。返回剩余额度。"""
    if amount <= 0:
        return get_wallet(user_id)["computingPower"]
    w = db.one("SELECT * FROM wallets WHERE user_id=?", (user_id,))
    if not w or w["computing_power"] < amount:
        have = w["computing_power"] if w else 0
        raise ApiError(41001, f"算力额度不足：本次需要 {amount}，剩余 {have}")
    db.execute("UPDATE wallets SET computing_power=computing_power-?, updated_at=? WHERE user_id=?",
               (amount, now_iso(), user_id))
    from . import notify
    notify.push(user_id, "算力扣减", f"{reason} 扣减 {amount} 算力", ntype="billing")
    return w["computing_power"] - amount
