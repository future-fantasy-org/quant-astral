# 沙箱 runner：独立子进程入口，stdin 读 JSON 任务、stdout 逐行输出进度/结果
# 由 sandbox.run_job 启动；受 rlimit（CPU 10s / 内存 256MB / 无网络环境变量）约束。
import json
import sys
import traceback


def main():
    try:
        job = json.load(sys.stdin)
    except Exception as e:
        print(json.dumps({"error": f"任务输入解析失败: {e}"}))
        sys.exit(2)
    kind = job.get("kind")

    def on_progress(stage, percent, message):
        # 进度行：单行 JSON，parent 逐行读取
        sys.stdout.write(json.dumps({"progress": {"stage": stage, "percent": int(percent), "message": message}},
                                    ensure_ascii=False) + "\n")
        sys.stdout.flush()

    try:
        if kind == "backtest":
            from app.engine.backtest import run_backtest
            result = run_backtest(job, on_progress)
        elif kind == "factor_analysis":
            from app.engine.factor_analysis import run_factor_analysis, DataInsufficient
            try:
                result = run_factor_analysis(job, on_progress)
            except DataInsufficient as e:
                print(json.dumps({"data_insufficient": e.message}, ensure_ascii=False))
                sys.exit(0)
        else:
            result = {"error": f"未知任务类型 {kind}"}
        print(json.dumps({"result": result}, ensure_ascii=False, default=str))
    except Exception as e:
        sys.stdout.write(json.dumps({"error": f"{type(e).__name__}: {e}",
                                     "traceback": traceback.format_exc(limit=5)}, ensure_ascii=False) + "\n")
        sys.exit(1)


if __name__ == "__main__":
    main()
