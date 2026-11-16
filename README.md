# QuantAstral · 对话式量化研究平台

按 `docs/` 产品文档（Qube 功能/UI-UX/系统设计规格）全量实现的对话式量化研究平台。
**v3 架构**：后端拆分为 6 个独立服务并接入 **akshare 真实行情**；前端契约零改动。
交互与布局遵循 `prototype/astra` 原型，前端采用 TailwindCSS + shadcn 风格组件。

## 架构（v3，详见 docs/architecture-v3.md）

```
浏览器 (apps/web :5173) → gateway :8000 ─┬─ market     :8101  行情数据（akshare + 合成兜底）
                                         ├─ research   :8102  用户/资产/运行编排/调优/通知/钱包
                                         ├─ execution  :8103  沙箱回测/因子分析（无状态）
                                         ├─ agent      :8104  会话/LLM 编排/审批/QuantSkill
                                         └─ simulation :8105  仿真盘/交易数据
```

- 每服务独立进程、独立 SQLite（数据归属见架构文档 §1），内部通信 HTTP + `X-Internal-Token`。
- 认证 JWT（HS256）；网关校验后注入用户身份头；对前端 API 契约与 v2 完全一致。
- 运行编排：research 落库 queued → execution 拉行情执行 → progress/result 回调 → SSE/详情查询。
- **真实数据**：`QA_DATA_SOURCE=auto|akshare|synthetic`（默认 auto）。A 股/ETF/指数/期货主连日 K
  走 akshare（东财/新浪），失败或被限流自动回落确定性合成数据；每个响应与每次运行都标注
  `data_source` / `data_version`（AKSHARE-v1 / SYNTHETIC-v2），前端报告面板展示数据来源。
- LLM：OpenAI 兼容接口（Agnes），无 key 或失败自动降级离线编排器。

## 目录

- `apps/api/qalib/`：共享库（config/envelope/JWT/内部 RPC/DB/SSE）
- `apps/api/services/{gateway,market,research,execution,agent,simulation}/`
- `apps/api/scripts/dev.py|stop.sh`：一键启停全部服务（日志在 `apps/api/.logs/`）
- `apps/web/`：React 18 + TS strict + TailwindCSS v4 + shadcn 风格组件 + ECharts，12 个路由页面
- `docs/`：产品文档、API 契约（version2-api-contract.md）、架构（architecture-v3.md）
- `prototype/astra/`：交互原型（设计基准）

## 开发

```bash
# 后端（首次：.venv/bin/pip install -r apps/api/requirements.txt，含 akshare）
cd apps/api
../../.venv/bin/python scripts/dev.py     # 拉起全部 6 个服务（gateway :8000）
bash scripts/stop.sh                      # 停止

# 测试
../../.venv/bin/python -m pytest services/ -q        # 各服务单测（market 21p / research+sim 5p / agent 4p）
../../.venv/bin/python -m pytest tests/test_v3_smoke.py -q   # 集成冒烟（需服务已启动）
../../.venv/bin/python -m pytest services/market -q --run-akshare  # 真实 akshare 用例
../../.venv/bin/python -m pytest services/agent -q --run-llm       # 真实 Agnes LLM 用例

# 前端（契约未变，无需改动）
cd apps/web && pnpm dev    # http://localhost:5173，/pandaApi 代理到 :8000
```

演示账号：`demo / demo123`。数据库：research=`quant-astral.sqlite3`、market=`market.sqlite3`、
agent=`chat.sqlite3`、simulation=`sim.sqlite3`（首次启动自动建库种子）。

## LLM 配置

`apps/api/.env`（不提交）：

```
LLM_BASE_URL=https://apihub.agnes-ai.com/v1
LLM_API_KEY=sk-...
LLM_MODEL=agnes-3.0-flash
QA_DATA_SOURCE=auto        # auto | akshare | synthetic
```

## 数据说明

akshare 数据来自公开接口（东方财富/新浪等），存在限流与延迟；任何标的拉取失败时自动回落
确定性合成数据并在响应与运行记录中明确标注（研究演示用途）。回测与仿真均为虚拟资金，
不构成投资建议。
