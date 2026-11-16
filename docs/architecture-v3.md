# QuantAstral 后端架构 v3：服务拆分 + akshare 真实数据

版本：3.0｜2026-11-16
目标：把 `apps/api` 单体 FastAPI 拆分为**可独立进程运行的服务**，并接入 **akshare 真实行情**；对前端 API 契约（`docs/version2-api-contract.md`）**保持不变**（零前端改动）。

## 1. 架构总览

```
浏览器 (apps/web :5173)
   │  /pandaApi/**（契约不变）
   ▼
gateway :8000 ──按路径前缀代理──┬─ market      :8101   行情数据服务
                               ├─ research    :8102   用户/资产/运行/调优/通知/钱包
                               ├─ execution   :8103   回测/因子分析执行引擎（无状态）
                               ├─ agent       :8104   会话/LLM 编排/审批/QuantSkill
                               └─ simulation  :8105   仿真盘/交易数据
内部通信：HTTP + JSON（qa_lib 内部客户端，服务间 X-Internal-Token）
```

### 服务与数据归属（每服务独占自己的 SQLite，禁止跨服务直连他库）

| 服务 | 端口 | 数据库 | 职责 | 对外路径（经网关） |
| --- | --- | --- | --- | --- |
| gateway | 8000 | 无 | 路由代理（含 SSE 透传）、CORS、JWT 校验、健康聚合 | /pandaApi/**、/healthz |
| market | 8101 | market.sqlite3 | 标的清单、日/分钟 K、快照、盘口、上下文、交易日历；akshare 适配 + 合成兜底 + 行情缓存 | /pandaApi/agent_quant/api/market/** |
| research | 8102 | quant-astral.sqlite3 | 用户/注册登录(JWT)、策略、因子、版本、运行记录与历史、调优任务、通知、钱包、幂等、审计 | /auth/**、/strategy/**、/factor/**、/strategy-runs/**、/factor-runs/**、/strategy-parameter-tunings/**、/run-history/**、systemMessage、userWallet |
| execution | 8103 | 无（无状态） | 沙箱子进程执行回测/因子分析；行情从 market 拉；进度/结果回调 research | 无（纯内部 /int/execute、/int/execute/factor） |
| agent | 8104 | chat.sqlite3 | 会话、消息、AgentRun、SSE 事件、审批、模板、转写、QuantSkill 执行 | /chat/**、/quant-skills/**、/quant-skill-runs/** |
| simulation | 8105 | sim.sqlite3 | 仿真账户、状态机、加速撮合、交易数据、绩效、日报 | /simulation-accounts/**、/pandaApi/poc/trade/** |

### 关键决策（ADR 摘要）

1. **网关代理而非 BFF 聚合**：路径前缀 → 服务的透明反向代理（httpx stream，SSE 原样透传）。前端零改动、零风险。
2. **认证改为 JWT（HS256）**：登录签发 `sub=user_id, username`；gateway 校验后注入 `X-User-Id/X-Username` 头给内部服务（服务仅在受信内网收请求，同时二次校验内部 token）。兼容：保留旧 `qa_` token 一次性换取 JWT（迁移期）。
3. **运行编排**：research 提交回测 → 落 runs 表（queued）→ `POST execution /int/execute {run_spec}`；execution 拉行情（market）→ 沙箱执行 → 阶段性 `POST research /int/runs/{id}/progress|result` 回调；research 面向前端提供 SSE（轮询自己的 runs 表）。取消：research 置 cancel_requested，execution 每 bar 检查回调 `GET /int/runs/{id}/cancel-requested`。
4. **行情数据源策略**：`QA_DATA_SOURCE=auto|akshare|synthetic`（默认 auto）。market 服务统一返回 `data_source: "akshare"|"synthetic"` 与 `data_version: "AKSHARE-v1"|"SYNTHETIC-v2"`；akshare 拉取失败/超时（15s）自动回落合成并标记。回测运行记录真实数据来源，前端报告面板已展示 data_version。
5. **akshare 缓存**：日 K 按标的缓存于 market.sqlite3（交易日 + 前复权），当日已拉取不再重复请求；分钟线/快照短 TTL 缓存（60s）。
6. **服务启动**：`apps/api/scripts/dev.py` 一键拉起全部服务（子进程 + 日志前缀 + 端口健康等待）；`scripts/stop.sh` 停止。单服务可独立 `python -m services.<name>.main` 运行。
7. **共享库 `qalib`**：config、envelope（沿用）、JWT、内部 HTTP client、分页、SSE helper。服务间契约（/int/**）在本文件 §4 固化。

## 2. akshare 数据映射

| 数据 | akshare 接口（1.20.x 名称） | 说明 |
| --- | --- | --- |
| A 股日 K（前复权） | `stock_zh_a_hist_em(symbol, period='daily', start_date, end_date, adjust='qfq')` | 列映射 日期→ts、开盘/收盘/最高/最低、成交量(手→股×100)、成交额 |
| ETF 日 K | `fund_etf_hist_em` | 同上 |
| 指数日 K（基准 SH000001） | `index_zh_daily_em(symbol='sh000001')` | close 序列做基准 |
| 期货主连日 K | `futures_main_sina(symbol='RB0')` 或 `futures_zh_daily_sina`（ teammate 按可用性择一） | 主连代码 RB0/CU0/IF0/AU0；乘数/名称沿用内置表 |
| 标的清单 | `stock_info_a_code_name` + 内置 ETF/期货清单 | A 股全量股票进入清单（分页/搜索） |
| 交易日历 | `tool_trade_date_hist_sina` | 替代合成周末+假日近似 |

兜底：任一接口异常/超时 → 对应标的回落合成序列（原有 `SYNTHETIC-v2` 生成器迁入 market 服务），响应标记 `data_source:"synthetic"`。指标预热与数据不足错误码（42001）语义不变。

## 3. 目录结构

```
apps/api/
  qalib/                    # 共享库：config.py, envelope.py, jwt_auth.py, rpc.py(内部client), page.py, sse.py
  services/
    gateway/main.py         # httpx 反代 + SSE 透传 + /healthz 聚合
    market/                 # main.py, akshare_adapter.py, synthetic.py, cache.py, models.py
    research/               # main.py, auth.py, strategies.py, factors.py, versions.py, runs.py(编排+回调), tuning.py, history.py, system.py
    execution/              # main.py, backtest.py, factor.py  (复用原 app/engine 的引擎代码迁入)
    agent/                  # main.py, chat.py, skills.py, llm/(client, orchestrator, offline, templates)
    simulation/             # main.py, service.py, trade_api.py
  scripts/dev.py, stop.sh
  tests/                    # 契约测试照旧（指向 gateway:8000）+ 各服务单测
```
原 `app/` 目录迁移完成后删除（git 历史保留）。

## 4. 内部契约（/int/**，服务间）

- `POST market /int/daily-range {symbols[], start, end, warmup_days}` → `{data:{sym:[bars]}, data_source, data_version}`
- `POST market /int/minute {symbol}` / `GET /int/instruments`（复用对外实现，内部另挂）
- `POST execution /int/execute {run_id, kind: backtest|factor, code, params, market, symbols, dates, data_source...}` → 202；执行完成回调
- `POST research /int/runs/{id}/progress {stage,percent,message}` / `/result {status,metrics,result,error,data_version}`
- `GET research /int/runs/{id}/cancel-requested` → bool
- `GET research /int/strategies/{id}` / `/int/strategy-versions/{vid}`（execution/simulation 取代码快照）
- `POST agent` 由编排器自行调用 market/research/execution 的 int 接口（工具执行真实落库走 research 对外接口即可）
- `POST simulation` 启动时 `GET research /int/strategy-versions/{vid}` 取冻结代码 + market 分钟线

鉴权：内部请求带 `X-Internal-Token: $QA_INTERNAL_TOKEN`（dev 默认 dev-internal）；gateway→服务转发带用户身份头。

## 5. 迁移与验收

1. 阶段一：qalib + gateway + 服务骨架（我）——gateway 上线即可用旧单体并行跑？不做双跑，直接切换，git 有快照。
2. 阶段二：并行拆分（market / research+simulation / execution / agent 四路）。
3. 阶段三：集成验收：`pytest tests/`（经 gateway）、e2e（真实 akshare 数据回测一条 + 合成兜底一条 + 仿真 + chat LLM）、`pnpm build` 不变。
4. 验收标准：前端零改动；每个服务独立进程可启停；断开 market 后回测自动回落合成数据并正确标注。
