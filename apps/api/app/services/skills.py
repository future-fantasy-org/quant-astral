# QuantSkill 目录与执行（受 rlimit 限制的子进程 + 独立工作目录 + 产物清单 + 防越权下载）
import json
import shutil
from pathlib import Path

from ..core.errors import ApiError
from ..engine import sandbox
from ..models.db import db, new_id, now_iso

SKILLS_DIR = Path(__file__).resolve().parent.parent / "skills"
WORKSPACE_ROOT = Path(__file__).resolve().parent.parent.parent / ".skill_workspaces"

CATALOG = [
    {"id": "market_risk_radar", "name": "市场风险雷达", "description":
        "扫描全市场标的的近期波动与回撤，输出风险等级排序报告", "category": "risk",
     "inputs": [{"key": "lookback_days", "label": "回看天数", "type": "number"},
                {"key": "top_n", "label": "风险榜数量", "type": "number"}]},
    {"id": "ma_cross_scan", "name": "均线交叉扫描", "description":
        "扫描股票池内快慢均线金叉/死叉信号", "category": "signal",
     "inputs": [{"key": "fast", "label": "快线周期", "type": "number"},
                {"key": "slow", "label": "慢线周期", "type": "number"}]},
    {"id": "rolling_beta", "name": "滚动 Beta", "description":
        "计算标的相对基准指数的滚动 Beta 序列", "category": "stats",
     "inputs": [{"key": "symbol", "label": "标的代码", "type": "string"},
                {"key": "window", "label": "窗口（交易日）", "type": "number"}]},
    {"id": "pair_correlation", "name": "配对相关性", "description":
        "计算两只标的收益率的相关性与价差比", "category": "stats",
     "inputs": [{"key": "symbol_a", "label": "标的 A", "type": "string"},
                {"key": "symbol_b", "label": "标的 B", "type": "string"}]},
    {"id": "crowding_monitor", "name": "资金拥挤监控", "description":
        "按合成成交额与波动监控标的拥挤度标签", "category": "flows",
     "inputs": [{"key": "threshold", "label": "拥挤阈值", "type": "number",
                 "options": [0.5, 0.8, 1.0]}]},
]


def list_skills(q: str | None, offset: int, limit: int) -> list[dict]:
    items = CATALOG
    if q:
        ql = q.lower()
        items = [s for s in items if ql in s["id"] or ql in s["name"] or ql in s["description"]]
    return items[offset:offset + limit], len(items)


def get_skill(skill_id: str) -> dict:
    s = next((x for x in CATALOG if x["id"] == skill_id), None)
    if not s:
        raise ApiError(40401, f"技能 {skill_id} 不存在")
    return s


MEDIA_TYPES = {".md": "text/markdown", ".json": "application/json", ".csv": "text/csv",
               ".txt": "text/plain", ".png": "image/png", ".html": "text/html"}


def _scan_artifacts(workspace: Path) -> list[dict]:
    out = []
    for p in sorted(workspace.rglob("*")):
        if p.is_file():
            rel = p.relative_to(workspace).as_posix()
            out.append({"path": rel, "size_bytes": p.stat().st_size,
                        "media_type": MEDIA_TYPES.get(p.suffix, "application/octet-stream"),
                        "kind": "generated" if rel != "input.json" else "source",
                        "download_url": None})
    return out


def execute_skill(user_id: str, skill_id: str, args: dict,
                  conversation_id: str | None = None, chat_run_id: str | None = None) -> dict:
    """执行技能：独立工作目录 + rlimit 子进程；记录命令/退出码/输出/产物。"""
    skill = get_skill(skill_id)
    script = SKILLS_DIR / f"{skill_id}.py"
    if not script.exists():
        raise ApiError(50302, f"技能脚本缺失: {skill_id}.py")
    record_id = new_id()
    run_id = new_id()
    workspace = WORKSPACE_ROOT / run_id
    workspace.mkdir(parents=True, exist_ok=True)
    (workspace / "input.json").write_text(json.dumps({"skill_id": skill_id, "args": args},
                                                     ensure_ascii=False, indent=2), encoding="utf-8")
    command = f"python app/skills/{skill_id}.py {run_id}"
    db.execute("INSERT INTO skill_runs(id,user_id,run_id,skill_id,conversation_id,chat_run_id,task_id,sandbox_id,"
               "status,command,workspace,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
               (record_id, user_id, run_id, skill_id, conversation_id, chat_run_id, new_id(), new_id(),
                "running", command, str(workspace), now_iso()))
    import subprocess
    import sys
    proc = subprocess.run([sys.executable, str(script), run_id], capture_output=True, text=True,
                          timeout=60, cwd=str(WORKSPACE_ROOT.parent),
                          preexec_fn=sandbox._set_rlimits)
    artifacts = _scan_artifacts(workspace)
    status = "completed" if proc.returncode == 0 else "failed"
    validation = "unknown"
    report = workspace / "report.md"
    if proc.returncode == 0 and report.exists():
        validation = "passed" if report.stat().st_size > 50 else "failed"
    for a in artifacts:
        a["download_url"] = f"/quant-skill-runs/{skill_id}/{run_id}/files/{a['path']}"
    db.execute("UPDATE skill_runs SET status=?, exit_code=?, validation_status=?, stdout=?, stderr=?,"
               " artifacts=?, finished_at=? WHERE id=?",
               (status, proc.returncode, validation, proc.stdout[-20000:], proc.stderr[-20000:],
                json.dumps(artifacts, ensure_ascii=False), now_iso(), record_id))
    return get_record(record_id, user_id)


def get_record(record_id: str, user_id: str) -> dict:
    r = db.one("SELECT * FROM skill_runs WHERE id=?", (record_id,))
    if r is None:
        raise ApiError(40401, "技能运行不存在")
    if r["user_id"] != user_id:
        raise ApiError(40301, "无权限访问该技能运行")
    return record_view(r)


def record_view(r: dict) -> dict:
    return {"id": r["id"], "run_id": r["run_id"], "skill_id": r["skill_id"],
            "conversation_id": r["conversation_id"], "chat_run_id": r["chat_run_id"],
            "task_id": r["task_id"], "sandbox_id": r["sandbox_id"],
            "status": r["status"], "exit_code": r["exit_code"],
            "validation_status": r["validation_status"], "command": r["command"],
            "stdout": r["stdout"], "stderr": r["stderr"],
            "artifacts": json.loads(r["artifacts"] or "[]")}


def page_records(user_id: str, conversation_id: str | None, offset: int, limit: int) -> list[dict]:
    if conversation_id:
        rows = db.query("SELECT * FROM skill_runs WHERE user_id=? AND conversation_id=? ORDER BY created_at DESC",
                        (user_id, conversation_id))
    else:
        rows = db.query("SELECT * FROM skill_runs WHERE user_id=? ORDER BY created_at DESC", (user_id,))
    return [record_view(r) for r in rows[offset:offset + limit]]


def read_file(user_id: str, skill_id: str, run_id: str, rel_path: str) -> tuple[bytes, str]:
    """路径规范化防越权：解析后的绝对路径必须位于该运行的工作目录内。"""
    r = db.one("SELECT * FROM skill_runs WHERE run_id=? AND skill_id=?", (run_id, skill_id))
    if r is None:
        raise ApiError(40401, "技能运行不存在")
    if r["user_id"] != user_id:
        raise ApiError(40301, "无权限访问该技能运行")
    workspace = Path(r["workspace"]).resolve()
    target = (workspace / rel_path).resolve()
    if not str(target).startswith(str(workspace) + "/") and target != workspace:
        raise ApiError(40301, "非法路径：禁止越权访问工作目录之外的文件")
    if not target.is_file():
        raise ApiError(40401, f"文件不存在: {rel_path}")
    return target.read_bytes(), MEDIA_TYPES.get(target.suffix, "application/octet-stream")
