"""资产域 ORM 模型：策略/因子共享资产表（kind 区分），版本快照不可变。"""
from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import JSON, Boolean, DateTime, Float, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class AssetModel(Base):
    __tablename__ = "assets"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    kind: Mapped[str] = mapped_column(String(16))  # strategy | factor
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    market: Mapped[str] = mapped_column(String(16))  # stock | futures
    reference_market: Mapped[str | None] = mapped_column(String(16), nullable=True)  # stock | etf | futures
    code: Mapped[str] = mapped_column(Text, default="")
    code_type: Mapped[str | None] = mapped_column(String(16), nullable=True)  # factor: formula | python
    parameters: Mapped[dict] = mapped_column(JSON, default=dict)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)


class AssetVersionModel(Base):
    __tablename__ = "asset_versions"
    __table_args__ = (UniqueConstraint("asset_id", "version_number"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    asset_id: Mapped[int] = mapped_column(Integer, index=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    version_number: Mapped[int] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(String(200))
    run_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    code: Mapped[str] = mapped_column(Text, default="")
    code_type: Mapped[str | None] = mapped_column(String(16), nullable=True)
    parameters: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class RunModel(Base):
    """运行归档：提交时冻结代码/参数/数据范围快照（不可变）。"""

    __tablename__ = "runs"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    kind: Mapped[str] = mapped_column(String(16))  # strategy | factor
    asset_id: Mapped[int] = mapped_column(Integer, index=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    market: Mapped[str] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(16), default="queued")  # queued|running|succeeded|failed|cancelled|cancelling
    event_seq: Mapped[int] = mapped_column(Integer, default=0)
    cancel_requested: Mapped[bool] = mapped_column(Boolean, default=False)
    progress: Mapped[int] = mapped_column(Integer, default=0)
    params: Mapped[dict] = mapped_column(JSON, default=dict)
    code: Mapped[str] = mapped_column(Text, default="")
    code_type: Mapped[str | None] = mapped_column(String(16), nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    events: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class RunResultModel(Base):
    """运行结果：曲线/成交/归因等 JSON 归档；失败或取消运行允许无结果。"""

    __tablename__ = "run_results"

    run_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    result: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

class TuningTaskModel(Base):
    """参数调优任务：冻结来源代码/参数快照，驱动候选运行并汇总进度。"""

    __tablename__ = "tuning_tasks"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    strategy_id: Mapped[int] = mapped_column(Integer, index=True)
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    objective: Mapped[str] = mapped_column(String(64))  # annual_return | sharpe | ...
    status: Mapped[str] = mapped_column(String(16), default="running")  # running|completed|cancelled
    param_space: Mapped[dict] = mapped_column(JSON, default=dict)
    baseline_run_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    best_run_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    code: Mapped[str] = mapped_column(Text, default="")  # 来源代码快照
    source_params: Mapped[dict] = mapped_column(JSON, default=dict)  # 来源参数快照（strategy 范围）
    source_code_hash: Mapped[str] = mapped_column(String(64), default="")
    source_params_hash: Mapped[str] = mapped_column(String(64), default="")
    total_candidates: Mapped[int] = mapped_column(Integer, default=0)
    completed_count: Mapped[int] = mapped_column(Integer, default=0)
    failed_count: Mapped[int] = mapped_column(Integer, default=0)
    cancelled_count: Mapped[int] = mapped_column(Integer, default=0)
    warnings: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class TuningCandidateModel(Base):
    """调优候选：一个候选组合对应一次独立运行及其结果归档。"""

    __tablename__ = "tuning_candidates"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    tuning_id: Mapped[str] = mapped_column(String(64), index=True)
    run_id: Mapped[str] = mapped_column(String(64))
    candidate_params: Mapped[dict] = mapped_column(JSON, default=dict)
    effective_strategy_params: Mapped[dict] = mapped_column(JSON, default=dict)
    is_baseline: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(16), default="queued")  # queued|running|succeeded|failed|cancelled
    objective_value: Mapped[float | None] = mapped_column(Float, nullable=True)
    metrics: Mapped[dict] = mapped_column(JSON, default=dict)
    equity: Mapped[list] = mapped_column(JSON, default=list)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    applied_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


# 对话域模型
from app.models.conversation import (  # noqa: F401
    AgentRunModel,
    ApprovalModel,
    ConversationArtifactModel,
    ConversationModel,
    MessageModel,
)

# 仿真盘域模型
from app.models.simulation import (  # noqa: F401
    SimDailySettlementModel,
    SimEquityPointModel,
    SimLogModel,
    SimOrderModel,
    SimPositionModel,
    SimTradeModel,
    SimulationAccountModel,
)

# QuantSkill 域模型
from app.models.skill import SkillRunModel  # noqa: F401

# 用户与令牌域模型
from app.models.user import UserModel, UserTokenModel  # noqa: F401

# 全局能力域模型（通知/钱包/审计）
from app.models.global_models import (  # noqa: F401
    AuditLogModel,
    NotificationModel,
    WalletLedgerModel,
    WalletModel,
)
