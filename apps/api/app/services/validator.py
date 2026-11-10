"""代码校验器：AST 语法检查、市场生命周期约束、因子结构与 formula 表达式。

校验结论只绑定提交时的代码哈希（sha256 前 16 位）。
"""
from __future__ import annotations

import ast
import hashlib
from typing import Any

STRATEGY_LIFECYCLE = ("initialize", "handle_bar")


def code_hash(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()[:16]


def _parse(code: str) -> tuple[ast.Module | None, list[dict[str, Any]]]:
    try:
        return ast.parse(code), []
    except SyntaxError as e:
        line = e.lineno or 1
        return None, [
            {"category": "syntax", "message": f"语法错误: {e.msg}", "line": line}
        ]


def validate_strategy_code(
    code: str, market: str, reference_market: str | None = None, scope: str = "backtest"
) -> dict[str, Any]:
    errors: list[dict[str, Any]] = []
    tree, syntax_errors = _parse(code)
    errors.extend(syntax_errors)

    if tree is not None:
        defined = {
            node.name for node in ast.walk(tree) if isinstance(node, ast.FunctionDef)
        }
        missing = [fn for fn in STRATEGY_LIFECYCLE if fn not in defined]
        for fn in missing:
            errors.append(
                {
                    "category": "market",
                    "message": f"{market} 市场策略缺少生命周期函数 {fn}",
                    "line": 1,
                }
            )
        if market not in ("stock", "futures"):
            errors.append(
                {"category": "market", "message": f"未知市场: {market}", "line": 1}
            )

    return {"ok": not errors, "errors": errors, "code_hash": code_hash(code)}


def validate_factor_code(
    code: str, code_type: str, market: str = "stock", scope: str = "analysis"
) -> dict[str, Any]:
    errors: list[dict[str, Any]] = []

    if code_type == "formula":
        try:
            ast.parse(code, mode="eval")
        except SyntaxError as e:
            errors.append(
                {
                    "category": "syntax",
                    "message": f"表达式语法错误: {e.msg}",
                    "line": e.lineno or 1,
                }
            )
        return {"ok": not errors, "errors": errors, "code_hash": code_hash(code)}

    if code_type != "python":
        errors.append(
            {"category": "invalid_param", "message": f"未知 code_type: {code_type}", "line": 1}
        )
        return {"ok": False, "errors": errors, "code_hash": code_hash(code)}

    tree, syntax_errors = _parse(code)
    errors.extend(syntax_errors)

    if tree is not None:
        # 仅允许一个继承 Factor 的类，且必须导入 Factor
        imported_factor = any(
            (isinstance(node, ast.ImportFrom) and any(a.name == "Factor" for a in node.names))
            or (isinstance(node, ast.Import) and any(a.name == "Factor" for a in node.names))
            for node in ast.walk(tree)
        )
        factor_classes = []
        for node in ast.walk(tree):
            if isinstance(node, ast.ClassDef):
                bases = {ast.unparse(b) for b in node.bases}
                if "Factor" in bases:
                    factor_classes.append(node.name)
        if not imported_factor:
            errors.append(
                {
                    "category": "structure",
                    "message": "缺少 Factor 导入（如 from factor_api import Factor）",
                    "line": 1,
                }
            )
        if len(factor_classes) == 0:
            errors.append(
                {
                    "category": "structure",
                    "message": "未定义继承 Factor 的因子类",
                    "line": 1,
                }
            )
        elif len(factor_classes) > 1:
            errors.append(
                {
                    "category": "structure",
                    "message": f"仅允许一个继承 Factor 的类，发现 {len(factor_classes)} 个: {', '.join(factor_classes)}",
                    "line": 1,
                }
            )

    return {"ok": not errors, "errors": errors, "code_hash": code_hash(code)}
