"""算力钱包服务：受理点扣减、失败回退、流水可核对。

- 每用户一行 WalletModel，初始 computingPower=1000。
- 扣减价目：回测 10 / 因子分析 10 / 调优任务 50 / 对话 run 5。
- 余额不足抛 ApiError("quota_exceeded")，不受理任务。
- 失败回退按原价目正数入账；流水 kind/amount/balance_after/ts 可核对。
"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.envelope import ApiError
from app.models import WalletLedgerModel, WalletModel

PRICES: dict[str, float] = {
    "backtest": 10,
    "analysis": 10,
    "tuning": 50,
    "chat": 5,
}

INITIAL_POWER = 1000


def get_or_create(session: Session, user_id: int) -> WalletModel:
    wallet = session.scalar(select(WalletModel).where(WalletModel.user_id == user_id))
    if wallet is None:
        wallet = WalletModel(user_id=user_id, computing_power=INITIAL_POWER)
        session.add(wallet)
        session.commit()
    return wallet


def wallet_dict(wallet: WalletModel) -> dict:
    return {
        "computingPower": wallet.computing_power,
        "freeBalance": wallet.free_balance,
        "rechargeBalance": wallet.recharge_balance,
        "giftBalance": wallet.gift_balance,
        "subscriptionBalance": wallet.subscription_balance,
        "debt": wallet.debt,
        "expireAt": wallet.expire_at.isoformat() if wallet.expire_at else None,
    }


def _ledger(session: Session, wallet: WalletModel, kind: str, amount: float, ref_id: str | None) -> None:
    session.add(
        WalletLedgerModel(
            user_id=wallet.user_id,
            kind=kind,
            amount=amount,
            balance_after=wallet.computing_power,
            ref_id=ref_id,
        )
    )


def charge(session: Session, user_id: int, kind: str, ref_id: str | None = None) -> WalletModel:
    """受理点扣减；余额不足 → quota_exceeded（任务不受理）。"""
    price = PRICES.get(kind)
    if price is None:
        raise ApiError("invalid_param", f"未知钱包扣减类型 {kind}")
    wallet = get_or_create(session, user_id)
    if wallet.computing_power < price:
        raise ApiError("quota_exceeded", f"算力余额不足（需 {price}，余 {wallet.computing_power}）")
    wallet.computing_power -= price
    _ledger(session, wallet, f"charge_{kind}", -price, ref_id)
    session.commit()
    return wallet


def refund(session: Session, user_id: int, kind: str, ref_id: str | None = None) -> WalletModel | None:
    """任务失败回退扣减（按原价目正数入账）；重复回退由调用方保证不发生。"""
    price = PRICES.get(kind)
    if price is None:
        return None
    wallet = get_or_create(session, user_id)
    wallet.computing_power += price
    _ledger(session, wallet, f"refund_{kind}", price, ref_id)
    session.commit()
    return wallet


def ledger_list(session: Session, user_id: int, limit: int = 100) -> list[dict]:
    rows = session.scalars(
        select(WalletLedgerModel)
        .where(WalletLedgerModel.user_id == user_id)
        .order_by(WalletLedgerModel.id.desc())
        .limit(limit)
    ).all()
    return [
        {
            "id": r.id,
            "kind": r.kind,
            "amount": r.amount,
            "balance_after": r.balance_after,
            "ref_id": r.ref_id,
            "ts": r.ts.isoformat(),
        }
        for r in rows
    ]
