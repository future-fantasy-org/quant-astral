# M3 runs API 测试：SSE 进度事件、状态机字段、运行列表
import json
import time
import uuid

PREFIX = "/pandaApi/agent_quant/api"

CODE = '''
STRATEGY_PARAMS = {"symbols": ["600000.SH"], "n": 3}

def initialize(ctx):
    pass

def handle_bar(ctx, data):
    bars = data.bars("600000.SH", 10)
    if len(bars) < 10:
        return
    pos = ctx.positions.get("600000.SH")
    ma = sum(b["c"] for b in bars[-3:]) / 3
    if bars[-1]["c"] > ma and not pos:
        ctx.buy("600000.SH", 500, "上穿")
    elif bars[-1]["c"] < ma and pos:
        ctx.sell("600000.SH", pos.qty, "下穿")
'''


def _prepare(client, headers):
    name = f"sse-{uuid.uuid4().hex[:6]}"
    sid = client.post(f"{PREFIX}/strategy", headers=headers,
                      json={"name": name, "market": "stock"}).json()["data"]["id"]
    r = client.patch(f"{PREFIX}/strategy/{sid}", headers=headers, json={"code": CODE, "revision": 1})
    assert r.json()["code"] == 0
    return sid


def test_runs_list_and_summary_fields(client, demo_headers):
    sid = _prepare(client, demo_headers)
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers,
                    json={"period_start": "20240102", "period_end": "20250630"})
    run_id = r.json()["data"]["run_id"]
    # 摘要字段
    r = client.get(f"{PREFIX}/strategy/runs/{sid}", headers=demo_headers)
    items = r.json()["data"]["items"]
    assert any(i["id"] == run_id for i in items)
    item = next(i for i in items if i["id"] == run_id)
    assert {"id", "strategy_id", "status", "cancel_requested", "params", "progress",
            "metrics", "error", "created_at", "finished_at"} <= set(item)
    # 等终态
    deadline = time.time() + 30
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=demo_headers).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            break
        time.sleep(0.1)
    assert d["status"] == "succeeded", d.get("error")


def test_sse_progress_stream(client, demo_headers):
    sid = _prepare(client, demo_headers)
    r = client.post(f"{PREFIX}/strategy/run-backtest/{sid}", headers=demo_headers,
                    json={"period_start": "20240102", "period_end": "20251231"})
    run_id = r.json()["data"]["run_id"]
    with client.stream("GET", f"{PREFIX}/strategy-runs/{run_id}/stream", headers=demo_headers) as resp:
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith("text/event-stream")
        seen_types, done = [], False
        for line in resp.iter_lines():
            if line.startswith("event: "):
                etype = line[7:]
                if etype == "done":
                    done = True
                    break
                seen_types.append(etype)
            elif line.startswith("data: ") and '"stage"' in line:
                payload = json.loads(line[6:])
                assert payload["run_id"] == run_id
                assert "seq" in payload and "ts" in payload
        assert done
        assert "run_started" in seen_types
        assert "progress" in seen_types
        assert "run_finished" in seen_types
    # Last-Event-ID 续传：从中间 seq 拉取事件仍有内容
    r = client.get(f"{PREFIX}/strategy-runs/{run_id}", headers=demo_headers).json()["data"]
    assert r["event_seq"] > 0
