# M2 校验器测试：策略 AST 规则、因子 formula/python 规则
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.services import validator  # noqa: E402

VALID = '''
STRATEGY_PARAMS = {"symbols": ["600000.SH"], "n": 5}

def initialize(ctx):
    pass

def handle_bar(ctx, data):
    ctx.buy(ctx.params["symbols"][0], 100, "buy")
'''


def test_valid_strategy():
    r = validator.validate_strategy_code(VALID, "stock")
    assert r["ok"], r["errors"]
    assert len(r["code_hash"]) == 16


def test_syntax_error():
    r = validator.validate_strategy_code("def (:", "stock")
    assert not r["ok"]
    assert r["errors"][0]["category"] == "syntax"


def test_missing_structure():
    code = "STRATEGY_PARAMS = {}\ndef initialize(ctx):\n    pass\n"
    r = validator.validate_strategy_code(code, "stock")
    assert not r["ok"]
    cats = [e["category"] for e in r["errors"]]
    assert "structure" in cats


def test_missing_params_dict():
    code = VALID.replace('STRATEGY_PARAMS = {"symbols": ["600000.SH"], "n": 5}', "X = 1")
    r = validator.validate_strategy_code(code, "stock")
    assert not r["ok"] and any(e["category"] == "structure" for e in r["errors"])


def test_import_whitelist():
    for bad in ("import os", "import sys", "from subprocess import run", "import socket"):
        r = validator.validate_strategy_code(VALID + "\n" + bad + "\n", "stock")
        assert not r["ok"] and any(e["category"] == "import" for e in r["errors"]), bad


def test_forbidden_calls():
    for bad in ("open('/etc/passwd')", "exec('1')", "eval('1')", "__import__('os')"):
        r = validator.validate_strategy_code(VALID + "\n" + bad + "\n", "stock")
        assert not r["ok"] and any(e["category"] == "forbidden" for e in r["errors"]), bad


def test_allowed_imports():
    r = validator.validate_strategy_code("import math\nimport statistics\n" + VALID, "stock")
    assert r["ok"], r["errors"]


def test_factor_formula_ok():
    for code in ("close / delay(close, 20) - 1",
                 "rank(volume) * sign(returns)",
                 "ts_max(high, 10) / ts_min(low, 10)",
                 "(close - mean(close, 5)) / std(close, 5) ** 2"):
        r = validator.validate_factor_code(code, "formula", "stock")
        assert r["ok"], (code, r["errors"])


def test_factor_formula_bad():
    cases = {
        "__import__('os')": "whitelist",
        "close + foo(close)": "whitelist",
        "close +": "syntax" ,
        "print(close)": "whitelist",
        "close / delay(close, 20": "syntax",
    }
    for code, cat in cases.items():
        r = validator.validate_factor_code(code, "formula", "stock")
        assert not r["ok"], code
        assert any(e["category"] == cat for e in r["errors"]), (code, r["errors"])


VALID_PY_FACTOR = '''
import math

class MyFactor(Factor):
    def compute(self, data):
        closes = data["close"]
        return [c / closes[-20] - 1 for c in closes]
'''


def test_factor_python_ok():
    r = validator.validate_factor_code(VALID_PY_FACTOR, "python", "stock")
    assert r["ok"], r["errors"]


def test_factor_python_rules():
    # 无 Factor 类
    r = validator.validate_factor_code("class A:\n    pass\n", "python", "stock")
    assert not r["ok"]
    # 两个 Factor 类
    two = VALID_PY_FACTOR + "\n" + VALID_PY_FACTOR.replace("MyFactor", "Other")
    r = validator.validate_factor_code(two, "python", "stock")
    assert not r["ok"] and "只能" in r["errors"][0]["message"]
    # compute 签名错误
    bad = VALID_PY_FACTOR.replace("def compute(self, data):", "def compute(self):")
    r = validator.validate_factor_code(bad, "python", "stock")
    assert not r["ok"]
    # 禁止导入
    r = validator.validate_factor_code("import os\n" + VALID_PY_FACTOR, "python", "stock")
    assert not r["ok"]
