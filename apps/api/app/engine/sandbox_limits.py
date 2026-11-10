"""子进程沙箱资源限制（rlimit）：CPU / 地址空间内存 / 进程数 / 文件大小。

设计约束（§9 沙箱与隔离）：
- CPU：回测 300s、技能 60s（外层另有 wall-clock 超时兜底）。
- AS：2GB 地址空间上限。
- NPROC：256；FSIZE：64MB。
- 网络限制尽力而为：POSIX rlimit 无网络配额，macOS 亦无进程级网络隔离；
  无法限制时跳过（此处不做操作），生产部署用容器层（network namespace）落地。

返回可直接用于 subprocess 的 preexec_fn；单条限制失败不阻断整体（尽力而为），
硬超限场景由外层超时与子进程异常路径收敛为 failed。
"""
from __future__ import annotations

import resource
from typing import Callable

BACKTEST_CPU_SECONDS = 300
SKILL_CPU_SECONDS = 60
MEMORY_LIMIT_BYTES = 2 * 1024**3
NPROC_LIMIT = 256
FSIZE_LIMIT_BYTES = 64 * 1024**2


def _set(limit: int, soft: int) -> None:
    cur_soft, cur_hard = resource.getrlimit(limit)
    new_hard = cur_hard if cur_hard == resource.RLIM_INFINITY else min(cur_hard, soft)
    new_soft = min(cur_soft, soft) if cur_soft != resource.RLIM_INFINITY else soft
    try:
        resource.setrlimit(limit, (new_soft, new_hard))
    except (ValueError, OSError):
        # macOS 对 RLIMIT_AS 收紧自 RLIM_INFINITY 会报 EINVAL（内核限制）：
        # 单条尽力而为，跳过该限制，由外层超时与容器部署兜底。
        pass


def make_preexec_fn(cpu_seconds: int) -> Callable[[], None]:
    """构造子进程 preexec_fn：在 fork 后、exec 前施加 rlimit。"""

    def _apply() -> None:
        for limit, value in (
            (resource.RLIMIT_CPU, cpu_seconds),
            (resource.RLIMIT_AS, MEMORY_LIMIT_BYTES),
            (resource.RLIMIT_NPROC, NPROC_LIMIT),
            (resource.RLIMIT_FSIZE, FSIZE_LIMIT_BYTES),
        ):
            try:
                _set(limit, value)
            except (ValueError, OSError):
                # 平台不支持或超硬限制：单条跳过，不影响其余限制
                pass
        # 网络限制尽力而为：rlimit 无法限制网络；macOS 无 net 隔离，
        # 部署时按设计 §9 用容器落地（此处无操作即跳过）。

    return _apply
