"""Subprocess entry for sandboxed user-code execution. Reads JSON job from stdin, writes JSON to stdout."""
from __future__ import annotations

import json
import sys
import traceback


def main() -> None:
    try:
        job = json.loads(sys.stdin.read())
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"任务解析失败: {e}"}))
        return
    kind = job.get("kind")
    try:
        if kind == "backtest":
            from .backtest import run_backtest
            result = run_backtest(
                code=job["code"], params=job["params"], data=job["data"],
                benchmark=job["benchmark"], market=job["market"],
                symbols=job["symbols"], dates=job["dates"],
            )
        elif kind == "factor":
            from .factor_analysis import run_factor_analysis
            result = run_factor_analysis(
                code=job["code"], code_type=job["code_type"], params=job["params"],
                bars_by_symbol=job["bars_by_symbol"], instrument_names=job["instrument_names"],
            )
        else:
            raise ValueError(f"未知任务类型: {kind}")
        print(json.dumps({"ok": True, "result": result}, ensure_ascii=False, default=str))
    except Exception as e:
        print(json.dumps({
            "ok": False,
            "error": f"{type(e).__name__}: {e}",
            "traceback": traceback.format_exc(limit=6),
        }, ensure_ascii=False))


if __name__ == "__main__":
    main()
