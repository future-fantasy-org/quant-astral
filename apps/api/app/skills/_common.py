# 技能脚本模板约定：argv[1]=run_id；读取 .skill_workspaces/<run>/input.json；产物写工作目录
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from app.core import synthetic_market as sm  # noqa: E402


def load_input():
    run_id = sys.argv[1]
    ws = Path(__file__).resolve().parent.parent.parent / ".skill_workspaces" / run_id
    data = json.loads((ws / "input.json").read_text(encoding="utf-8"))
    return ws, data.get("args", {})


def write_report(ws: Path, lines: list[str]):
    (ws / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
