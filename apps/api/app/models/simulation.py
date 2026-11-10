"""仿真盘域 ORM 模型：研究侧绑定（账户）与交易侧虚拟账户数据（持仓/委托/成交/权益/日志/结算）。

所有交易侧表携带 user_id/account_id 冗余索引，查询必须同时带 user_id 归属校验。
"""
from __future__ import annotations

import datetime
from sqlalchemy import JSON, DateTime, Float, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models import Base, utcnow

# 账户控制状态机（系统设计 §6.1）
SIM_STATUSES = ("stopped", "starting", "running", "stopping", "failed")


class SimulationAccountModel(Base):
    """研究侧绑定记录：策略/版本/初始资金/名称 + 控制状态与审计。"""

    __tablename__ = "simulation_accounts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    name: Mapped[str] = mapped_column(String(200), default="")
    strategy_id: Mapped[int] = mapped_column(Integer, index=True)
    version_id: Mapped[int] = mapped_column(Integer)
    run_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    market: Mapped[str] = mapped_column(String(16))  # stock | futures
    init_cash: Mapped[float] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(16), default="stopped")
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    audit: Mapped[list] = mapped_column(JSON, default=list)  # 版本切换/控制操作审计
    created_at: Mapped[datetime.datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime.datetime] = mapped_column(
        DateTime, default=utcnow, onupdate=utcnow
    )


class SimPositionModel(Base):
    __tablename__ = "sim_positions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(Integer, index=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    symbol: Mapped[str] = mapped_column(String(32))
    side: Mapped[str] = mapped_column(String(8), default="long")  # long | short
    volume: Mapped[int] = mapped_column(Integer, default=0)
    yd_position: Mapped[int] = mapped_column(Integer, default=0)  # 昨仓（股票=可卖）
    td_position: Mapped[int] = mapped_column(Integer, default=0)  # 今仓
    frozen_position: Mapped[int] = mapped_column(Integer, default=0)
    cost_price: Mapped[float] = mapped_column(Float, default=0.0)
    last_price: Mapped[float] = mapped_column(Float, default=0.0)
    multiplier: Mapped[float] = mapped_column(Float, default=1.0)
    margin_rate: Mapped[float] = mapped_column(Float, default=0.0)
    updated_at: Mapped[object] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class SimOrderModel(Base):
    __tablename__ = "sim_orders"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(Integer, index=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    symbol: Mapped[str] = mapped_column(String(32))
    direction: Mapped[str] = mapped_column(String(8))  # buy | sell
    offset: Mapped[str] = mapped_column(String(8), default="open")  # open | close
    quantity: Mapped[int] = mapped_column(Integer, default=0)
    filled_quantity: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(16), default="pending")  # pending|filled|cancelled|rejected
    price: Mapped[float] = mapped_column(Float, default=0.0)  # 最新成交价（委托参考价）
    reason: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[object] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[object] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class SimTradeModel(Base):
    __tablename__ = "sim_trades"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(Integer, index=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    order_id: Mapped[int] = mapped_column(Integer, index=True)  # 关联委托
    symbol: Mapped[str] = mapped_column(String(32))
    direction: Mapped[str] = mapped_column(String(8))
    offset: Mapped[str] = mapped_column(String(8))
    price: Mapped[float] = mapped_column(Float, default=0.0)
    quantity: Mapped[int] = mapped_column(Integer, default=0)
    amount: Mapped[float] = mapped_column(Float, default=0.0)
    fee: Mapped[float] = mapped_column(Float, default=0.0)
    close_pnl: Mapped[float] = mapped_column(Float, default=0.0)  # 平仓盈亏（开仓为 0）
    ts: Mapped[object] = mapped_column(DateTime, default=utcnow)
    trade_day: Mapped[str] = mapped_column(String(8), default="")  # YYYYMMDD


class SimEquityPointModel(Base):
    __tablename__ = "sim_equity_points"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(Integer, index=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    granularity: Mapped[str] = mapped_column(String(8), default="minute")  # minute | day
    trade_day: Mapped[str] = mapped_column(String(8), default="")
    point_time: Mapped[str] = mapped_column(String(32), default="")  # YYYYMMDDHHMM
    equity: Mapped[float] = mapped_column(Float, default=0.0)
    pnl: Mapped[float] = mapped_column(Float, default=0.0)
    created_at: Mapped[object] = mapped_column(DateTime, default=utcnow)


class SimLogModel(Base):
    __tablename__ = "sim_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(Integer, index=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    ts: Mapped[object] = mapped_column(DateTime, default=utcnow)
    level: Mapped[str] = mapped_column(String(8), default="info")  # info | warn | error
    text: Mapped[str] = mapped_column(Text, default="")


class SimDailySettlementModel(Base):
    __tablename__ = "sim_daily_settlements"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(Integer, index=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    trade_date: Mapped[str] = mapped_column(String(8))  # YYYYMMDD
    equity: Mapped[float] = mapped_column(Float, default=0.0)
    net_value: Mapped[float] = mapped_column(Float, default=1.0)
    pnl: Mapped[float] = mapped_column(Float, default=0.0)  # 当日盈亏
    daily_return: Mapped[float | None] = mapped_column(Float, nullable=True)
    total_pnl: Mapped[float] = mapped_column(Float, default=0.0)  # 累计盈亏
    commission: Mapped[float] = mapped_column(Float, default=0.0)  # 当日手续费
    market_value: Mapped[float] = mapped_column(Float, default=0.0)
    created_at: Mapped[object] = mapped_column(DateTime, default=utcnow)
