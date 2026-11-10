"""回测用户代码子进程入口：stdin 读 JSON 任务，stdout 输出最后一行 JSON 结果。"""
import json
import sys

from app.engine.backtest import execute_backtest_safe


def main() -> None:
    payload = json.loads(sys.stdin.read())
    result = execute_backtest_safe(payload["code"], payload["params"], payload["market"])
    print(json.dumps(result, ensure_ascii=False, default=str))


if __name__ == "__main__":
    main()
