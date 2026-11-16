"""AST-based code validation for strategy and factor code."""
from __future__ import annotations

import ast
import hashlib
from typing import Optional

from ..core.envelope import ApiError, CODE_VALIDATION

ALLOWED_MODULES = {"math", "statistics"}
FORBIDDEN_NAMES = {"open", "exec", "eval", "__import__", "compile", "globals", "locals", "vars", "input"}
FORBIDDEN_ATTR_PREFIXES = ("os.", "sys.", "subprocess.", "socket.", "shutil.", "pathlib.")


def code_hash(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()[:16]


def _check_node(node: ast.AST, errors: list, module_stack: list) -> None:
    if isinstance(node, ast.Name) and node.id in FORBIDDEN_NAMES:
        errors.append({"category": "forbidden", "message": f"禁止使用 {node.id}", "line": getattr(node, "lineno", None)})
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        mod = None
        if isinstance(node, ast.Import):
            mod = node.names[0].name.split(".")[0]
        else:
            mod = (node.module or "").split(".")[0]
        if mod not in ALLOWED_MODULES:
            errors.append({"category": "forbidden_import", "message": f"禁止导入模块 {mod}（白名单: math, statistics）", "line": getattr(node, "lineno", None)})
    if isinstance(node, ast.Attribute):
        dotted = ast.unparse(node) if hasattr(ast, "unparse") else ""
        for pref in FORBIDDEN_ATTR_PREFIXES:
            if dotted.startswith(pref.split(".")[0] + "."):
                errors.append({"category": "forbidden", "message": f"禁止访问 {dotted}", "line": getattr(node, "lineno", None)})
                break
    for child in ast.iter_child_nodes(node):
        _check_node(child, errors, module_stack)


def validate_strategy_code(code: str, market: str, reference_market: str = "stock", scope: str = "full") -> dict:
    errors: list = []
    if not code or not code.strip():
        return {"ok": False, "errors": [{"category": "empty", "message": "策略代码为空，请先编写或生成代码"}], "code_hash": code_hash(code or "")}
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return {"ok": False, "errors": [{"category": "syntax", "message": f"Python 语法错误: {e.msg}", "line": e.lineno, "col": e.offset}], "code_hash": code_hash(code)}
    _check_node(tree, errors, [])
    funcs = set()
    has_params = False
    for node in tree.body:
        if isinstance(node, ast.FunctionDef):
            funcs.add(node.name)
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Name) and t.id == "STRATEGY_PARAMS":
                    has_params = True
                    if not isinstance(node.value, ast.Dict):
                        errors.append({"category": "params", "message": "STRATEGY_PARAMS 必须是字典字面量"})
    if "initialize" not in funcs:
        errors.append({"category": "structure", "message": "必须定义 initialize(ctx) 函数"})
    if "handle_bar" not in funcs:
        errors.append({"category": "structure", "message": "必须定义 handle_bar(ctx, data) 函数"})
    if not has_params:
        errors.append({"category": "params", "message": "必须定义 STRATEGY_PARAMS 字典"})
    return {"ok": not errors, "errors": errors, "code_hash": code_hash(code)}


FACTOR_FORMULA_FIELDS = {"close", "open", "high", "low", "volume", "amount", "returns"}
FACTOR_FORMULA_FUNCS_1 = {"rank", "log", "abs", "sign"}
FACTOR_FORMULA_FUNCS_2 = {"mean", "std", "ts_max", "ts_min", "ts_rank", "delay"}
_FORMULA_TOKENS_OK_CHARS = set("+-*/() ,.\t0123456789eE_")


def _validate_formula(code: str, errors: list) -> None:
    expr = code.strip()
    if not expr:
        errors.append({"category": "empty", "message": "因子公式为空"})
        return
    import re
    tokens = re.findall(r"[A-Za-z_][A-Za-z_0-9]*", expr)
    allowed = FACTOR_FORMULA_FIELDS | FACTOR_FORMULA_FUNCS_1 | FACTOR_FORMULA_FUNCS_2
    for t in tokens:
        if t not in allowed:
            errors.append({"category": "formula_token", "message": f"公式中不允许的标识符: {t}（可用字段: close/open/high/low/volume/amount/returns；算子: + - * / ** 与 rank/mean/std/ts_max/ts_min/ts_rank/delay/log/abs/sign）"})
    try:
        ast.parse(expr, mode="eval")
    except SyntaxError as e:
        errors.append({"category": "syntax", "message": f"公式语法错误: {e.msg}", "line": 1})


def _validate_factor_python(code: str, errors: list) -> None:
    if not code.strip():
        errors.append({"category": "empty", "message": "因子代码为空"})
        return
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        errors.append({"category": "syntax", "message": f"Python 语法错误: {e.msg}", "line": e.lineno})
        return
    _check_node(tree, errors, [])
    classes = [n for n in tree.body if isinstance(n, ast.ClassDef)]
    factor_classes = []
    for c in classes:
        for b in c.bases:
            base = b.id if isinstance(b, ast.Name) else (b.attr if isinstance(b, ast.Attribute) else None)
            if base == "Factor":
                factor_classes.append(c)
    if len(factor_classes) == 0:
        errors.append({"category": "structure", "message": "必须定义一个继承 Factor 的类"})
    elif len(factor_classes) > 1:
        errors.append({"category": "structure", "message": "只能定义一个继承 Factor 的类"})
    else:
        methods = {n.name for n in factor_classes[0].body if isinstance(n, ast.FunctionDef)}
        if "compute" not in methods:
            errors.append({"category": "structure", "message": "Factor 类必须定义 compute(self, data) 方法"})


def validate_factor_code(code: str, code_type: str, market: str, scope: str = "full") -> dict:
    errors: list = []
    if code_type == "formula":
        _validate_formula(code, errors)
    else:
        _validate_factor_python(code, errors)
    return {"ok": not errors, "errors": errors, "code_hash": code_hash(code or "")}
