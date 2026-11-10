"""运行/任务状态常量单一来源：字符串常量（不上 Enum，避免大范围改动）。

runs（回测/因子）、agent_runs（对话编排）、调优候选共用终态集合；
queued/cancelling 等 run 专属状态也在此定义，供路由与服务层引用同一处。
"""

# 运行终态（RunModel / AgentRunModel / 调优候选通用）
STATUS_SUCCEEDED = "succeeded"
STATUS_FAILED = "failed"
STATUS_CANCELLED = "cancelled"

TERMINAL_STATUSES = frozenset({STATUS_SUCCEEDED, STATUS_FAILED, STATUS_CANCELLED})

# 回测/因子运行非终态
STATUS_QUEUED = "queued"
STATUS_RUNNING = "running"
STATUS_CANCELLING = "cancelling"

# 对话 Agent 运行非终态
STATUS_WAITING_APPROVAL = "waiting_approval"

ACTIVE_RUN_STATUSES = frozenset({STATUS_RUNNING, STATUS_WAITING_APPROVAL})
