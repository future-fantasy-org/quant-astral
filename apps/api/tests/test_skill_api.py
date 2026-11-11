# M7 QuantSkill 测试：目录、沙箱执行（子进程+rlimit+独立工作目录+产物清单+下载防越权）、对话集成
PREFIX = "/pandaApi/agent_quant/api"


def test_skill_catalog(client, demo_headers):
    r = client.get(f"{PREFIX}/quant-skills", headers=demo_headers)
    items = r.json()["data"]["items"]
    ids = {i["id"] for i in items}
    assert {"market_risk_radar", "ma_cross_scan", "rolling_beta", "pair_correlation",
            "crowding_monitor"} <= ids
    item = next(i for i in items if i["id"] == "market_risk_radar")
    assert {"id", "name", "description", "category", "inputs"} <= set(item)
    assert item["inputs"][0]["key"] == "lookback_days"
    # 搜索
    r = client.get(f"{PREFIX}/quant-skills?q=beta", headers=demo_headers)
    assert [i["id"] for i in r.json()["data"]["items"]] == ["rolling_beta"]


def test_skill_execute_and_artifacts(client, demo_headers):
    r = client.post(f"{PREFIX}/quant-skills/market_risk_radar/run", headers=demo_headers,
                    json={"args": {"lookback_days": 30, "top_n": 3}})
    assert r.json()["code"] == 0, r.text
    rec = r.json()["data"]
    assert rec["status"] == "completed"
    assert rec["exit_code"] == 0
    assert rec["validation_status"] == "passed"
    assert rec["command"].startswith("python app/skills/")
    # 产物清单：input.json（source） + report.md（generated）
    paths = {a["path"] for a in rec["artifacts"]}
    assert "report.md" in paths and "input.json" in paths
    report = next(a for a in rec["artifacts"] if a["path"] == "report.md")
    assert report["kind"] == "generated" and report["media_type"] == "text/markdown"
    assert report["size_bytes"] > 50
    assert report["download_url"]
    # 下载产物
    url = f"{PREFIX}{report['download_url']}"
    r2 = client.get(url, headers=demo_headers)
    assert r2.status_code == 200
    assert b"SYNTHETIC-v2" in r2.content
    # 详情/分页
    r3 = client.get(f"{PREFIX}/quant-skill-runs/{rec['id']}", headers=demo_headers)
    assert r3.json()["data"]["run_id"] == rec["run_id"]
    r4 = client.get(f"{PREFIX}/quant-skill-runs/page", headers=demo_headers)
    assert any(i["id"] == rec["id"] for i in r4.json()["data"]["items"])
    # 执行成功、退出码 0、验证通过与结果可信是不同判断（validation_status 独立字段）
    assert {"status", "exit_code", "validation_status"} <= set(rec)


def test_skill_download_path_traversal(client, demo_headers):
    r = client.post(f"{PREFIX}/quant-skills/ma_cross_scan/run", headers=demo_headers,
                    json={"args": {"fast": 3, "slow": 10}})
    rec = r.json()["data"]
    run_id = rec["run_id"]
    # 越权路径
    for bad in ("../../app/main.py", "../%2e%2e/schema.sql", "....//conftest.py"):
        r2 = client.get(f"{PREFIX}/quant-skill-runs/ma_cross_scan/{run_id}/files/{bad}",
                        headers=demo_headers)
        assert r2.status_code in (403, 404), bad
    # 不存在文件
    r2 = client.get(f"{PREFIX}/quant-skill-runs/ma_cross_scan/{run_id}/files/nope.md",
                    headers=demo_headers)
    assert r2.status_code == 404


def test_skill_unknown_and_isolation(client, demo_headers, other_headers):
    r = client.post(f"{PREFIX}/quant-skills/unknown_skill/run", headers=demo_headers, json={"args": {}})
    assert r.json()["code"] == 40401
    r = client.post(f"{PREFIX}/quant-skills/rolling_beta/run", headers=demo_headers,
                    json={"args": {"symbol": "600519.SH", "window": 30}})
    rec = r.json()["data"]
    assert client.get(f"{PREFIX}/quant-skill-runs/{rec['id']}", headers=other_headers).json()["code"] == 40301


def test_skill_in_chat_run(client, demo_headers):
    r = client.post(f"{PREFIX}/chat/runs", headers=demo_headers,
                    json={"input": "跑一下市场风险雷达", "approval_mode": "auto",
                          "skill_ids": ["market_risk_radar"]})
    run_id = r.json()["data"]["run_id"]
    import time
    deadline = time.time() + 30
    while time.time() < deadline:
        d = client.get(f"{PREFIX}/chat/runs/{run_id}", headers=demo_headers).json()["data"]
        if d["status"] in ("succeeded", "failed", "cancelled"):
            break
        time.sleep(0.1)
    assert d["status"] == "succeeded"
    conv = r.json()["data"]["conversation_id"]
    msgs = client.get(f"{PREFIX}/chat/conversations/{conv}/messages",
                      headers=demo_headers).json()["data"]
    ai = msgs["messages"][-1]
    assert "QuantSkill 执行完成" in ai["content"]
    assert any(p["kind"] == "card" and p["type"] == "skill_card" for p in ai["parts"])
    # 技能运行按会话过滤
    r = client.get(f"{PREFIX}/quant-skill-runs/page?conversation_id={conv}", headers=demo_headers)
    items = r.json()["data"]["items"]
    assert items and all(i["conversation_id"] == conv for i in items)
    assert all(i["chat_run_id"] == run_id for i in items)
