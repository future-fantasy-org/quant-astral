"""校验器单元：语法/市场约束/因子结构/formula 表达式 + 代码哈希绑定。"""
import hashlib

from app.services.validator import validate_factor_code, validate_strategy_code


def test_syntax_error_has_line():
    r = validate_strategy_code(
        code="def initialize(context):\n    x = = 1\n",
        market="stock",
        reference_market="stock",
        scope="backtest",
    )
    assert r["ok"] is False
    assert any(e["category"] == "syntax" and e["line"] == 2 for e in r["errors"])


def test_futures_requires_lifecycle_functions():
    code = "def initialize(context):\n    pass\n"
    r = validate_strategy_code(
        code=code, market="futures", reference_market="futures", scope="backtest"
    )
    assert r["ok"] is False
    missing = {e["message"] for e in r["errors"] if e["category"] == "market"}
    assert any("handle_bar" in m for m in missing)

    ok_code = (
        "def initialize(context):\n    pass\n\n\n"
        "def handle_bar(context, bar):\n    pass\n"
    )
    r2 = validate_strategy_code(
        code=ok_code, market="futures", reference_market="futures", scope="backtest"
    )
    assert r2["ok"] is True, r2["errors"]


def test_stock_strategy_valid_code_ok():
    code = (
        "def initialize(context):\n    pass\n\n\n"
        "def handle_bar(context, bar):\n    pass\n"
    )
    r = validate_strategy_code(
        code=code, market="stock", reference_market="stock", scope="backtest"
    )
    assert r["ok"] is True
    assert r["errors"] == []


def test_python_factor_rejects_multiple_factor_classes():
    code = (
        "from factor_api import Factor\n\n\n"
        "class A(Factor):\n    pass\n\n\n"
        "class B(Factor):\n    pass\n"
    )
    r = validate_factor_code(code=code, code_type="python", market="stock", scope="analysis")
    assert r["ok"] is False
    assert any("Factor" in e["message"] for e in r["errors"])

    single = "from factor_api import Factor\n\n\nclass MyFactor(Factor):\n    pass\n"
    r2 = validate_factor_code(single, "python", "stock", "analysis")
    assert r2["ok"] is True, r2["errors"]


def test_python_factor_requires_factor_inheritance():
    code = "class NotAFactor:\n    pass\n"
    r = validate_factor_code(code=code, code_type="python", market="stock", scope="analysis")
    assert r["ok"] is False
    assert any(e["category"] == "structure" for e in r["errors"])


def test_formula_invalid_expression_error():
    r = validate_factor_code(code="1 + + ", code_type="formula", market="stock", scope="analysis")
    assert r["ok"] is False
    assert r["errors"]

    r2 = validate_factor_code(code="close / ref(close, 1) - 1", code_type="formula", market="stock", scope="analysis")
    assert r2["ok"] is True


def test_validation_result_carries_code_hash():
    code = "def initialize(context):\n    pass\n"
    r = validate_strategy_code(code, "stock", "stock", "backtest")
    expected = hashlib.sha256(code.encode()).hexdigest()[:16]
    assert r["code_hash"] == expected
    assert len(r["code_hash"]) == 16
