# M3 指标口径测试：样本不足返回 None、与引擎一致的公式
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.engine import metrics as M  # noqa: E402


def test_insufficient_returns_null():
    assert M.total_return([100], 100) == 0.0
    assert M.annual_return([100], 100) is None  # 单点不足
    assert M.max_drawdown([100]) is None
    assert M.sharpe([100, 101]) is None  # 少于 3 期
    assert M.sortino([100, 101]) is None
    assert M.calmar([100], 100) is None
    assert M.win_rate([]) is None
    m = M.compute_metrics([100], 100, None, 0, [])
    assert m["total_return"] == 0.0
    assert m["annual_return"] is None
    assert m["sharpe"] is None


def test_known_values():
    # 恒定增长：每日 1%，年化 ≈ 1.01^252 - 1
    equity = [100 * 1.01 ** i for i in range(253)]
    ar = M.annual_return(equity, 100)
    assert abs(ar - (1.01 ** 252 - 1)) < 1e-6
    assert abs(M.total_return(equity, 100) - (1.01 ** 252 - 1)) < 1e-9
    assert M.max_drawdown(equity) == 0.0
    # 无波动 → sharpe None（std=0）
    assert M.sharpe([100, 101, 102, 103]) is None or M.sharpe(equity) > 10


def test_max_drawdown_negative():
    eq = [100, 120, 90, 110]
    assert M.max_drawdown(eq) == 0.75 - 1  # 90/120 - 1


def test_win_rate():
    assert M.win_rate([1, -2, 3]) == 2 / 3
    assert M.win_rate([-1, -2]) == 0.0


def test_benchmark():
    m = M.compute_metrics([100, 110], 100, [1000, 1200], 0, [])
    assert abs(m["benchmark_return"] - 0.2) < 1e-9
    m2 = M.compute_metrics([100, 110], 100, None, 0, [])
    assert m2["benchmark_return"] is None
