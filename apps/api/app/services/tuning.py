# 参数调优服务：≤63 候选+基准、每候选独立运行、目标排序、取消、apply（AST 定位替换 STRATEGY_PARAMS）
import ast
import itertools
import json
import threading
import time

from ..core.errors import ApiError
from ..models.db import db, new_id, now_iso
from . import validator
from .assets import DEFAULT_BACKTEST_PARAMS, require_asset
from .runs import get_run, run_row

MAX_CANDIDATES = 63


def code_hash(code: str) -> str:
    return validator.code_hash(code)


def replace_strategy_params(code: str, new_params: dict) -> str:
    """AST 定位 STRATEGY_PARAMS 字典字面量并整体替换。"""
    tree = ast.parse(code)
    lines = code.splitlines(keepends=True)
    for node in tree.body:
        target = None
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "STRATEGY_PARAMS" for t in node.targets):
            target = node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.target.id == "STRATEGY_PARAMS" and node.value:
            target = node.value
        if target is not None:
            start_line, start_col = target.lineno - 1, target.col_offset
            end_line, end_col = target.end_lineno - 1, target.end_col_offset
            literal = json.dumps(new_params, ensure_ascii=False, indent=2)
            before = lines[start_line][:start_col]
            after = lines[end_line][end_col:]
            replaced = [before + literal + after]
            new_lines = lines[:start_line] + replaced + lines[end_line + 1:]
            return "".join(new_lines)
    raise ApiError(43001, "未在代码中找到 STRATEGY_PARAMS 字典字面量")


def unused_param_check(code: str, param_names: list[str]) -> list[str]:
    """参数在 STRATEGY_PARAMS 字面量之外无引用 → 视为未参与计算（提示用）。"""
    tree = ast.parse(code)
    params_node = None
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "STRATEGY_PARAMS" for t in node.targets):
            params_node = node
    params_segment = ast.get_source_segment(code, params_node.value) if params_node else ""
    unused = []
    for name in param_names:
        if name not in params_segment and name not in code:
            # 代码中完全未出现（含字面量）→ 无效
            unused.append(name)
        elif name not in code.replace(params_segment or name, ""):
            # 仅出现在 STRATEGY_PARAMS 字面量中 → 可能未参与信号计算
            unused.append(name)
    return unused


def tuning_page(user_id: str, market: str | None, q: str | None, offset: int, limit: int) -> list[dict]:
    where, args = ["s.user_id=?"], [user_id]
    if market:
        where.append("s.market=?"); args.append(market)
    if q:
        where.append("s.name LIKE ?"); args.append(f"%{q}%")
    rows = db.query(f"SELECT s.* FROM strategies s WHERE {' AND '.join(where)} ORDER BY s.updated_at DESC", tuple(args))
    out = []
    for s in rows:
        agg = db.one("SELECT COUNT(*) AS n, MAX(created_at) AS last_at FROM tuning_tasks WHERE strategy_id=? AND user_id=?",
                     (s["id"], user_id))
        if agg["n"] == 0:
            continue
        out.append({"strategy_id": s["id"], "name": s["name"], "market": s["market"],
                    "last_run_at": agg["last_at"], "run_count": agg["n"]})
    return out[offset:offset + limit]


def list_tunings(user_id: str, strategy_id: str) -> list[dict]:
    require_asset("strategy", strategy_id, user_id)
    rows = db.query("SELECT * FROM tuning_tasks WHERE strategy_id=? AND user_id=? ORDER BY created_at DESC",
                    (strategy_id, user_id))
    return [{"id": r["id"], "strategy_id": r["strategy_id"], "objective": r["objective"],
             "status": r["status"], "total": r["total"], "finished": r["finished"],
             "created_at": r["created_at"]} for r in rows]


def get_tuning(tid: str, user_id: str) -> dict:
    t = db.one("SELECT * FROM tuning_tasks WHERE id=?", (tid,))
    if t is None:
        raise ApiError(40401, "调优任务不存在")
    if t["user_id"] != user_id:
        raise ApiError(40301, "无权限访问该调优任务")
    return t


def create_tuning(user_id: str, strategy_id: str, body: dict) -> dict:
    require_asset("strategy", strategy_id, user_id)
    objective = body.get("objective", "sharpe")
    if objective not in ("sharpe", "total_return", "calmar"):
        raise ApiError(40001, "objective 必须为 sharpe/total_return/calmar")
    space = body.get("param_space") or {}
    if not isinstance(space, dict) or not space:
        raise ApiError(40001, "param_space 不能为空")
    max_candidates = int(body.get("max_candidates", 15))
    if max_candidates < 1 or max_candidates > MAX_CANDIDATES:
        raise ApiError(40001, f"max_candidates 需在 1~{MAX_CANDIDATES} 之间")

    asset = require_asset("strategy", strategy_id, user_id)
    source_params = validator.parse_strategy_params(asset["code"]) or {}
    combos = list(itertools.product(*[space[k] for k in sorted(space)]))[:max_candidates]
    from . import wallet
    wallet.deduct(user_id, wallet.COST_TUNING_PER_CANDIDATE * len(combos), "参数调优任务")
    tid = new_id()
    db.execute("INSERT INTO tuning_tasks(id,user_id,strategy_id,objective,param_space,source_code_hash,"
               "source_params,source_code,status,total,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
               (tid, user_id, strategy_id, objective, json.dumps(space, ensure_ascii=False),
                code_hash(asset["code"]), json.dumps(source_params, ensure_ascii=False),
                asset["code"], "queued", len(combos) + 1, now_iso()))
    # 基准候选
    base_run = new_id()
    db.execute("INSERT INTO tuning_candidates(tuning_id,run_id,is_baseline,candidate_params,status)"
               " VALUES(?,?,1,?, 'queued')", (tid, base_run, json.dumps({}, ensure_ascii=False)))
    for combo in combos:
        cand = dict(zip(sorted(space), combo))
        db.execute("INSERT INTO tuning_candidates(tuning_id,run_id,is_baseline,candidate_params,status)"
                   " VALUES(?,?,0,?,'queued')", (tid, new_id(), json.dumps(cand, ensure_ascii=False)))
    unused = unused_param_check(asset["code"], sorted(space))
    db.execute("UPDATE tuning_tasks SET unused_params=? WHERE id=?",
               (json.dumps(unused, ensure_ascii=False), tid))
    threading.Thread(target=_worker, args=(tid,), daemon=True).start()
    return {"tuning_id": tid}


def _candidate_runs(tid: str) -> list[dict]:
    return db.query("SELECT * FROM tuning_candidates WHERE tuning_id=? ORDER BY is_baseline DESC, rowid", (tid,))


def _worker(tid: str):
    t = db.one("SELECT * FROM tuning_tasks WHERE id=?", (tid,))
    if not t:
        return
    db.execute("UPDATE tuning_tasks SET status='running' WHERE id=?", (tid,))
    backtest_defaults = dict(DEFAULT_BACKTEST_PARAMS)
    best_run_id, best_value = None, None
    from .runs import submit_run, request_cancel
    for cand in _candidate_runs(tid):
        t = db.one("SELECT * FROM tuning_tasks WHERE id=?", (tid,))
        if t["cancel_requested"]:
            for c in _candidate_runs(tid):
                if c["status"] == "running":
                    db.execute("UPDATE tuning_candidates SET status='cancelled' WHERE tuning_id=? AND run_id=?",
                               (tid, c["run_id"]))
            db.execute("UPDATE tuning_tasks SET status='cancelled', finished_at=? WHERE id=?", (now_iso(), tid))
            return
        db.execute("UPDATE tuning_tasks SET finished=finished WHERE id=?", (tid,))
        cand_params = json.loads(cand["candidate_params"])
        source_params = json.loads(t["source_params"])
        effective = {**source_params, **cand_params}
        code = t["source_code"]
        if cand_params:
            try:
                code = replace_strategy_params(t["source_code"], effective)
            except ApiError:
                code = t["source_code"]
        # 直接落一条运行记录并执行（复用 runs 服务路径，但替换代码快照）
        asset = db.one("SELECT * FROM strategies WHERE id=?", (t["strategy_id"],))
        v = validator.validate_strategy_code(code, asset["market"])
        if not v["ok"]:
            db.execute("UPDATE tuning_candidates SET status='failed', error='候选代码校验失败' WHERE tuning_id=? AND run_id=?",
                       (tid, cand["run_id"]))
            continue
        params = {**backtest_defaults, "period_start": backtest_defaults["period_start"],
                  "period_end": backtest_defaults["period_end"]}
        # 与来源策略当前回测默认参数保持一致
        asset_params = json.loads(asset["parameters"] or "{}").get("backtest") or {}
        params.update(asset_params)
        params["symbols"] = effective.get("symbols") or (source_params.get("symbols") or None) or \
            (["600000.SH", "600036.SH", "600519.SH"])
        run = submit_run(t["user_id"], "backtest", "strategy", t["strategy_id"], params, None,
                         {"tuning": tid}, charge=False)
        # 覆盖代码快照为候选代码
        db.execute("UPDATE runs SET code=?, kind='backtest', id=? WHERE id=?", (code, run["id"], run["id"]))
        db.execute("UPDATE tuning_candidates SET run_id=?, status='running' WHERE tuning_id=? AND run_id=?",
                   (run["id"], tid, cand["run_id"]))
        # 等待终态
        deadline = time.time() + 120
        status = "running"
        while time.time() < deadline:
            row = db.one("SELECT * FROM runs WHERE id=?", (run["id"],))
            if row["status"] in ("succeeded", "failed", "cancelled"):
                status = row["status"]
                break
            time.sleep(0.1)
        if status == "succeeded":
            row = db.one("SELECT * FROM runs WHERE id=?", (run["id"],))
            metrics = json.loads(row["metrics"])
            value = metrics.get(t["objective"])
            thumb = None
            result = json.loads(row["result"] or "{}")
            eq = result.get("equity") or []
            if eq:
                n = len(eq)
                thumb = [{"ts": eq[i]["ts"], "equity": eq[i]["equity"]} for i in range(0, n, max(1, n // 20))][:20]
            db.execute("UPDATE tuning_candidates SET status='succeeded', objective_value=?, metrics=?, equity_thumbnail=?"
                       " WHERE tuning_id=? AND run_id=?", (value, row["metrics"],
                                                           json.dumps(thumb, ensure_ascii=False) if thumb else None,
                                                           tid, run["id"]))
            if value is not None and (best_value is None or value > best_value):
                best_value, best_run_id = value, run["id"]
        else:
            db.execute("UPDATE tuning_candidates SET status=?, error=? WHERE tuning_id=? AND run_id=?",
                       (status, row["error"] if status != "succeeded" else None, tid, run["id"]))
        db.execute("UPDATE tuning_tasks SET finished=finished+1 WHERE id=?", (tid,))
    db.execute("UPDATE tuning_tasks SET status='succeeded', best_run_id=?, finished_at=? WHERE id=?",
               (best_run_id, now_iso(), tid))
    from . import notify
    notify.push(t["user_id"], "调优任务完成", f"策略 {t['strategy_id'][:8]}… 的调优任务已结束，共 {t['total']} 组")


def tuning_detail(t: dict) -> dict:
    cands = []
    for c in db.query("SELECT * FROM tuning_candidates WHERE tuning_id=? ORDER BY is_baseline DESC, rowid", (t["id"],)):
        cands.append({"run_id": c["run_id"], "is_baseline": bool(c["is_baseline"]),
                      "candidate_params": json.loads(c["candidate_params"]), "status": c["status"],
                      "objective_value": c["objective_value"],
                      "metrics": json.loads(c["metrics"]) if c["metrics"] else None,
                      "equity_thumbnail": json.loads(c["equity_thumbnail"]) if c["equity_thumbnail"] else None,
                      "error": c["error"], "applied_at": c["applied_at"]})
    # 目标排序：成功的非基准候选按 objective 降序
    ranked = sorted([c for c in cands if not c["is_baseline"] and c["status"] == "succeeded"
                     and c["objective_value"] is not None],
                    key=lambda c: c["objective_value"], reverse=True)
    return {"id": t["id"], "strategy_id": t["strategy_id"], "objective": t["objective"],
            "status": t["status"], "cancel_requested": bool(t["cancel_requested"]),
            "baseline_run_id": _baseline_run_id(t["id"]),
            "best_run_id": t["best_run_id"], "source_code_hash": t["source_code_hash"],
            "source_params": json.loads(t["source_params"]), "total": t["total"],
            "finished": t["finished"], "unused_params": json.loads(t["unused_params"]),
            "candidates": cands, "ranking": [c["run_id"] for c in ranked]}


def _baseline_run_id(tid: str):
    row = db.one("SELECT run_id FROM tuning_candidates WHERE tuning_id=? AND is_baseline=1", (tid,))
    return row["run_id"] if row else None


def cancel_tuning(tid: str, user_id: str) -> dict:
    t = get_tuning(tid, user_id)
    if t["status"] in ("succeeded", "cancelled", "failed"):
        raise ApiError(40902, f"任务已处于终态 {t['status']}")
    db.execute("UPDATE tuning_tasks SET cancel_requested=1 WHERE id=?", (tid,))
    # 取消仍在运行中的候选运行
    for c in _candidate_runs(tid):
        if c["status"] == "running":
            try:
                from .runs import request_cancel
                request_cancel(c["run_id"], user_id)
            except ApiError:
                pass
    return {"tuning_id": tid, "cancel_requested": True}


def apply_candidate(tid: str, run_id: str, user_id: str) -> dict:
    t = get_tuning(tid, user_id)
    cand = db.one("SELECT * FROM tuning_candidates WHERE tuning_id=? AND run_id=?", (tid, run_id))
    if cand is None:
        raise ApiError(40401, "候选不属于该调优任务")
    if cand["status"] != "succeeded":
        raise ApiError(40902, "仅成功的候选可应用")
    asset = require_asset("strategy", t["strategy_id"], user_id)
    if code_hash(asset["code"]) != t["source_code_hash"]:
        raise ApiError(40901, "策略源码已变化，不能应用候选参数（source_code_hash 冲突）")
    cand_params = json.loads(cand["candidate_params"])
    if not cand_params:
        new_params = json.loads(t["source_params"])
    else:
        new_params = {**json.loads(t["source_params"]), **cand_params}
    new_code = replace_strategy_params(asset["code"], new_params)
    db.execute("UPDATE strategies SET code=?, revision=revision+1, updated_at=? WHERE id=?",
               (new_code, now_iso(), t["strategy_id"]))
    db.execute("UPDATE tuning_candidates SET applied_at=? WHERE tuning_id=? AND run_id=?",
               (now_iso(), tid, run_id))
    return {"strategy_id": t["strategy_id"], "applied_params": cand_params or json.loads(t["source_params"]),
            "note": "应用参数会覆盖代码中的 STRATEGY_PARAMS；应用参数≠保存版本，请另行保存版本。",
            "revision": asset["revision"] + 1}
