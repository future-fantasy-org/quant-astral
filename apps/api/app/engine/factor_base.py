"""因子基类：用户 Python 因子继承此类（沙箱子进程内可用）。"""
from __future__ import annotations

from typing import Any


class Factor:
    """compute(bars) -> dict[symbol, float]

    bars: {symbol: [bar, ...]}，每 symbol 为截至当前调仓日的日 K 序列。
    """

    def compute(self, bars: dict[str, list[dict[str, Any]]]) -> dict[str, float]:
        raise NotImplementedError
