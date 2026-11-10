"""因子分析用户代码子进程入口：stdin 读 JSON 任务，stdout 输出最后一行 JSON 结果。

生产 thread 模式下因子分析经由本入口子进程隔离执行，避免 API 进程内 import 用户代码；
inline（测试）模式保留进程内直执行路径。
"""
import json
import sys

from app.engine.factor_analysis import execute_factor_safe


def main() -> None:
    payload = json.loads(sys.stdin.read())
    result = execute_factor_safe(
        payload["code"], payload["code_type"], payload["params"], payload["market"]
    )
    print(json.dumps(result, ensure_ascii=False, default=str))


if __name__ == "__main__":
    main()
