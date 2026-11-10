"""全局能力 ORM 模型：通知、算力钱包（含账务流水）、审计日志。"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import JSON, DateTime, Float, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models import Base, utcnow


class NotificationModel(Base):
    """通知：已读状态只影响用户提示，不影响任务与账务记录。"""

    __tablename__ = "notifications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    type: Mapped[str] = mapped_column(String(32))  # task | system | ...
    title: Mapped[str] = mapped_column(String(200))
    content: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(16), default="unread")  # unread | read
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class WalletModel(Base):
    """算力钱包：每用户一行；可用额度以 computingPower 为准，客户端不自行叠加。"""

    __tablename__ = "wallets"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True, unique=True)
    computing_power: Mapped[float] = mapped_column(Float, default=1000)
    free_balance: Mapped[float] = mapped_column(Float, default=0)
    recharge_balance: Mapped[float] = mapped_column(Float, default=0)
    gift_balance: Mapped[float] = mapped_column(Float, default=0)
    subscription_balance: Mapped[float] = mapped_column(Float, default=0)
    debt: Mapped[float] = mapped_column(Float, default=0)
    expire_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class WalletLedgerModel(Base):
    """钱包流水：ts/kind/amount/balance_after 可核对扣减与回退。"""

    __tablename__ = "wallet_ledger"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    kind: Mapped[str] = mapped_column(String(32))  # charge_backtest | refund_backtest | ...
    amount: Mapped[float] = mapped_column(Float)  # 扣减为负数，回退为正数
    balance_after: Mapped[float] = mapped_column(Float)
    ref_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    ts: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class AuditLogModel(Base):
    """审计事件：影响资产与任务状态的操作。"""

    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    resource: Mapped[str] = mapped_column(String(32))
    action: Mapped[str] = mapped_column(String(32))
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    detail: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
