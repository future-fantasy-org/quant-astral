# 代码校验器：策略 AST 规则 + 因子 formula 表达式 / python Factor 类规则
import ast
import hashlib
import re

IMPORT_WHITELIST = {"math", "statistics"}
FORBIDDEN_NAMES = {"open", "exec", "eval", "__import__", "compile", "globals", "locals", "vars", "input"}
FORBIDDEN_ATTR_PREFIXES = ("os.", "sys.", "subprocess.", "socket.", "shutil.", "pathlib.")

# 因子公式允许的字段/函数
FORMULA_FIELDS = {"close", "open", "high", "low", "volume", "amount", "returns"}
FORMULA_FUNCS = {"rank", "mean", "std", "ts_max", "ts_min", "ts_rank", "delay", "log", "abs", "sign"}
_TOKEN_RE = re.compile(r"\s*(?:(\d+\.?\d*)|([A-Za-z_][A-Za-z_0-9]*)|(\*\*|[+\-*/(),]))")


def code_hash(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()[:16]


def _err(category, message, line=None, col=None):
    e = {"category": category, "message": message}
    if line is not None:
        e["line"] = line
    if col is not None:
        e["col"] = col
    return e


# ---------- 通用 AST 检查 ----------

def _check_ast_common(tree: ast.Module, errors: list):
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                root = a.name.split(".")[0]
                if root not in IMPORT_WHITELIST:
                    errors.append(_err("import", f"禁止导入模块 {a.name}（白名单: {sorted(IMPORT_WHITELIST)}）", node.lineno))
        elif isinstance(node, ast.ImportFrom):
            root = (node.module or "").split(".")[0]
            if root not in IMPORT_WHITELIST:
                errors.append(_err("import", f"禁止导入模块 {node.module}", node.lineno))
        elif isinstance(node, ast.Name):
            if node.id in FORBIDDEN_NAMES:
                errors.append(_err("forbidden", f"禁止调用 {node.id}()", node.lineno, node.col_offset + 1))
        elif isinstance(node, ast.Attribute):
            dump = ast.unparse(node)
            if any(dump.startswith(p) or dump.startswith("self." + p) for p in FORBIDDEN_ATTR_PREFIXES):
                errors.append(_err("forbidden", f"禁止访问 {dump}", node.lineno, node.col_offset + 1))


def parse_strategy_params(code: str) -> dict | None:
    """从代码中解析 STRATEGY_PARAMS 字典字面量（仅支持常量值）。"""
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return None
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Name) and t.id == "STRATEGY_PARAMS":
                    try:
                        return ast.literal_eval(node.value)
                    except Exception:
                        return None
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.target.id == "STRATEGY_PARAMS":
            try:
                return ast.literal_eval(node.value) if node.value else None
            except Exception:
                return None
    return None


# ---------- 策略校验 ----------

def validate_strategy_code(code: str, market: str, reference_market: str | None = None, scope: str = "full") -> dict:
    errors: list[dict] = []
    if not code or not code.strip():
        return {"ok": False, "errors": [_err("empty", "代码不能为空")], "code_hash": code_hash(code or "")}
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return {"ok": False, "errors": [_err("syntax", f"语法错误: {e.msg}", e.lineno, e.offset)],
                "code_hash": code_hash(code)}
    _check_ast_common(tree, errors)
    functions = {}
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            functions[node.name] = node
    if "initialize" not in functions:
        errors.append(_err("structure", "必须定义 initialize(ctx) 函数"))
    if "handle_bar" not in functions:
        errors.append(_err("structure", "必须定义 handle_bar(ctx, data) 函数"))
    if market == "futures" and "handle_tick" in functions:
        args = [a.arg for a in functions["handle_tick"].args.args]
        if args[:2] != ["ctx", "data"]:
            errors.append(_err("structure", "handle_tick(ctx, data) 签名不正确"))
    for fn in ("initialize", "handle_bar"):
        if fn in functions:
            args = [a.arg for a in functions[fn].args.args]
            if args[:2] != ["ctx", "data"] and not (fn == "initialize" and args[:1] == ["ctx"]):
                errors.append(_err("structure", f"{fn} 签名不正确（期望 ctx[, data]）"))
    params = parse_strategy_params(code)
    if params is None:
        errors.append(_err("structure", "必须定义 STRATEGY_PARAMS 字典（且为常量字面量）"))
    elif not isinstance(params, dict):
        errors.append(_err("structure", "STRATEGY_PARAMS 必须是字典"))
    return {"ok": not errors, "errors": errors, "code_hash": code_hash(code)}


# ---------- 因子校验 ----------

def validate_factor_formula(code: str) -> list[dict]:
    """表达式校验：字段/算子/函数白名单 + token 完整性。"""
    errors: list[dict] = []
    text = code.strip()
    if not text:
        return [_err("empty", "公式不能为空")]
    pos = 0
    tokens = []
    while pos < len(text):
        m = _TOKEN_RE.match(text, pos)
        if not m:
            if text[pos].isspace():
                pos += 1
                continue
            errors.append(_err("syntax", f"非法字符 {text[pos]!r}（位置 {pos}）"))
            pos += 1
            continue
        num, ident, op = m.groups()
        if num:
            tokens.append(("num", num))
        elif ident:
            tokens.append(("ident", ident))
        else:
            tokens.append(("op", op))
        pos = m.end()
    # 括号配平 + 悬空运算符/逗号检查
    depth = 0
    prev = None  # 上一 token（含左括号/逗号）
    for kind, val in tokens:
        if val == "(":
            depth += 1
        elif val == ")":
            depth -= 1
            if depth < 0:
                errors.append(_err("syntax", "括号不匹配"))
                break
        is_op = val in ("+", "-", "*", "/", "**", ",")
        if is_op and prev in ("(", ",", "+", "-", "*", "/", "**"):
            if not (val in ("+", "-") and prev == "("):
                errors.append(_err("syntax", f"运算符位置非法（{val} 前不能是 {prev}）"))
        prev = val
    if depth != 0:
        errors.append(_err("syntax", "括号不匹配"))
    if prev in ("+", "-", "*", "/", "**", ",", "(", None):
        errors.append(_err("syntax", "表达式不完整"))
    if not tokens:
        errors.append(_err("syntax", "表达式为空"))
    idents = [v for k, v in tokens if k == "ident"]
    for ident in set(idents):
        if ident not in FORMULA_FIELDS and ident not in FORMULA_FUNCS:
            errors.append(_err("whitelist", f"非法标识符 {ident}（允许字段: {sorted(FORMULA_FIELDS)}，函数: {sorted(FORMULA_FUNCS)}）"))
    # 函数必须跟括号调用
    for i, (k, v) in enumerate(tokens):
        if k == "ident" and v in FORMULA_FUNCS:
            if i + 1 >= len(tokens) or tokens[i + 1] != ("op", "("):
                errors.append(_err("syntax", f"函数 {v} 必须以调用形式出现: {v}(...)"))
    return errors


def validate_factor_python(code: str) -> list[dict]:
    errors: list[dict] = []
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return [_err("syntax", f"语法错误: {e.msg}", e.lineno, e.offset)]
    _check_ast_common(tree, errors)
    factor_classes = []
    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            bases = [ast.unparse(b) for b in node.bases]
            if any(b == "Factor" or b.endswith(".Factor") for b in bases):
                factor_classes.append(node)
    if len(factor_classes) == 0:
        errors.append(_err("structure", "必须定义一个继承 Factor 的类"))
    elif len(factor_classes) > 1:
        errors.append(_err("structure", f"必须且只能定义一个继承 Factor 的类（发现 {len(factor_classes)} 个）"))
    else:
        cls = factor_classes[0]
        methods = {n.name: n for n in cls.body if isinstance(n, ast.FunctionDef)}
        if "compute" not in methods:
            errors.append(_err("structure", "Factor 类必须定义 compute(self, data) 方法"))
        else:
            args = [a.arg for a in methods["compute"].args.args]
            if args[:2] != ["self", "data"]:
                errors.append(_err("structure", "compute 方法签名应为 compute(self, data)"))
    return errors


def validate_factor_code(code: str, code_type: str, market: str, scope: str = "full") -> dict:
    if code_type == "formula":
        errors = validate_factor_formula(code)
    elif code_type == "python":
        errors = validate_factor_python(code)
    else:
        errors = [_err("param", "code_type 必须为 formula 或 python")]
    return {"ok": not errors, "errors": errors, "code_hash": code_hash(code or "")}
