# QuantAstral version2 — API 契约与实现基线

版本：2.0｜本文件是前后端并行开发的**唯一契约事实来源**，与 docs/ 三份产品文档配套。字段命名沿用产品文档 §7。

## 0. 全局约定

- 统一入口：`/pandaApi/agent_quant/api`（下文路径均相对该前缀）；仿真交易数据接口前缀 `/pandaApi/poc/trade/simulation-accounts/{id}`；通知 `/pandaApi/systemMessage`；钱包 `/pandaApi/userWallet/myWallet`。
- 统一响应信封：`{"code": 0, "message": "ok", "data": <payload>, "request_id": "<uuid>", "timestamp": <epoch_ms>}`。`code=0` 成功；非 0 见错误码表。HTTP 状态码与业务 code 并存，前端必须检查业务 code。
- 分页：请求 `offset`、`limit`（默认 20，最大 100）；响应 `{"items": [...], "total": n, "has_more": bool, "next_offset": n|null}`。
- 认证：`Authorization: Bearer <token>`。`POST /auth/register` `{username,password}`、`POST /auth/login` 返回 `{token, user}`；注册即创建并返回 token。所有资源按 user_id 隔离。测试与开发种子用户 `demo/demo123`。
- 幂等：回测/因子分析/调优提交接受 `Idempotency-Key` 头；同 key 同指纹返回同一任务，同 key 不同内容返回 code=40901。
- SSE：`text/event-stream`，事件 `id: <seq>`、`event: <type>`、`data: <json>`；客户端带 `Last-Event-ID` 续传。事件 payload 统一 `{run_id, seq, type, ts, ...}`。
- 时间：ISO 字符串（`2025-01-15T09:30:00+08:00`）或 `YYYYMMDD`（快照参数内）；前端负责展示格式化。
- 任务状态机（Run/SkillRun/TuningTask）：`queued → running → (waiting_approval → running) → succeeded | failed | cancelled`，`running → cancelling → cancelled|succeeded|failed`。`cancel_requested` 与终态分开表达。
- 仿真账户控制状态：`stopped → starting → running → stopping → stopped`，`starting/stopping → failed`。
- 市场枚举：`market ∈ {stock, futures}`；`reference_market ∈ {stock, etf, futures}`。ETF 策略 `market=stock, reference_market=etf`。仿真仅支持 `market ∈ {stock,futures}` 的策略版本。
- 错误码：40001 参数错误；40101 未认证；40301 无权限；40401 不存在；40901 冲突（幂等/版本修订）；40902 状态冲突；41001 额度不足；42001 数据不足；43001 校验失败（业务）；50001 服务内部错误；50301 LLM 不可用；50302 校验服务不可用。

## 1. 数据源（合成行情基线）

无外部数据供应商，实现**确定性合成行情**（必须可复现，作为明确的数据版本标识）：

- 标的清单（内置种子数据，支持分页与搜索）：股票（`600000.SH` 浦发银行、`600519.SH` 贵州茅台、`000001.SZ` 平安银行、`600036.SH` 招商银行、`000858.SZ` 五粮液、`601318.SH` 中国平安）、ETF（`510300.SH` 沪深300ETF、`510050.SH` 上证50ETF、`159915.SZ` 创业板ETF）、期货主连（`RB` 螺纹钢、`CU` 沪铜、`IF` 沪深300股指、`AU` 沪金），期货带 `dominant_id`、`contract_multiplier`（RB=10、CU=5、IF=300、AU=1000）、`trading_hours`。
- 日行情：`random.Random(seed=sha256(symbol))` 驱动的几何布朗运动 + 温和趋势/波动簇，基准 `SH000001`（上证指数）单独生成；交易日历 2018-01-01 至“今天”（周末剔除，固定假日表可简化为周末+1/1~1/3、5/1~5/3、10/1~10/7）。
- 分钟线：由当日日线参数细分生成（9:30-11:30/13:00-15:00 共 240 根；期货 21:00-23:00 夜盘可省略，用 09:00-15:00 共 360 根近似）。
- 指标预热：MA 等指标需窗口期数据；数据不足返回 42001 及缺失区间说明。
- 数据版本标识：`SYNTHETIC-v2`，运行记录 `data_version` 字段固定该值，并在结果页展示“合成数据（研究演示用）”。

## 2. 会话与 Agent（对话域）

### 2.1 会话

- `GET /chat/conversations?offset&limit&archived` → 分页，item：`{id,title,last_message_at,pinned,archived,active,unread}`。
- `POST /chat/conversations` `{title?}` → `{id,title,...}`。
- `PATCH /chat/conversations/{id}` `{title?,pinned?,archived?}`；`DELETE /chat/conversations/{id}` 删除会话及消息（产物资产保留）。
- `GET /chat/conversations/{id}/messages?offset&limit` → `{conversation_id, messages:[...], active_runs:[{run_id,status}], has_more}`。消息：`{id, role: user|assistant, content, parts:[Part], status, error, created_at}`；Part：`{part_id, kind: text|activity|card|approval, type, status, content, data, seq_start, seq_end}`。
- `PUT /chat/messages/{id}/feedback` `{"feedback":"like"|"dislike"|null}`，互斥切换，item 上回显 `feedback` 字段。
- `POST /chat/messages/{id}/resend` `{input, model?, reasoning_effort?, approval_mode?}` → 202 信封，`{input_message_id, output_message_id, run_id, events_url, status}`；原消息之后的旧分支被替换。

### 2.2 运行与事件

- `POST /chat/runs` `{conversation_id?, input, model, reasoning_effort, approval_mode, active_strategy_id?, active_factor_id?, skill_ids?, template_id?}` → 202 `{conversation_id, input_message_id, output_message_id, run_id, events_url, status:"queued"}`。无 conversation_id 时自动创建会话（标题取输入前 20 字）。
- `POST /chat/runs/{run_id}/cancel` → 204 空信封（取消请求已受理）。
- `GET /chat/runs/{run_id}/events`（SSE）。事件类型：`run_started`、`part_created`、`part_appended`、`part_updated`、`tool_call`（data: `{tool, args, result_summary}`）、`approval_required`（data: `{approval_id, action, target, summary}`）、`run_finished`（data: `{status, error?}`）。每个事件带递增 `seq`。
- 审批：`GET /chat/runs/{run_id}/strategy-create-approvals/{approval_id}/draft` → 候选代码/参数；`POST .../resolve` `{"decision":"approve"|"reject"}`。批准后草稿入库为策略/因子。

### 2.3 Agent 编排与 LLM

- `approval_mode ∈ {"ask","auto"}`；`model`、`reasoning_effort ∈ {"low","medium","high"}` 由后端 `/chat/models` 返回可用列表（来自 LLM 配置）。
- LLM：OpenAI 兼容 Chat Completions。配置 `apps/api/.env`：`LLM_BASE_URL`（默认 `https://api.deepseek.com/v1`）、`LLM_API_KEY`、`LLM_MODEL`（默认 `deepseek-chat`）。无 key 时后端以**确定性离线编排器**运行（事件流照常，回复带 `provider:"offline"` 标记），保证测试与演示可用；有 key 时走真实 API（`provider:"openai-compat"`）。
- Agent 工具集（编排器可调用，工具调用以 `tool_call` 事件投影）：`create_strategy(draft)`、`edit_strategy(strategy_id, code/params)`、`validate_code(...)`、`run_backtest(strategy_id)`、`create_factor(draft)`、`run_factor_analysis(factor_id)`、`query_market(symbol)`、`translate_strategy(source)`、`skill_execute(skill_id)`。工具执行真实落库/提交任务；副作用工具在 `approval_mode=ask` 时产生 approval 事件等待用户。
- 意图路由：LLM system prompt 描述工具与量化语境；从用户输入解析出（生成策略/生成因子/修改/回测/分析/行情/转写/闲聊）意图。offline 模式用关键词路由 + 模板生成器产出合法策略/因子代码。

### 2.4 模板与转写

- `GET /chat/templates` → 分组模板：策略（股票/期货/ETF，含 `auto_backtest:true` 标记）、因子（A股/期货）、数据查询、QuantSkill、常用工具。每项 `{id, group, name, market?, description, prompt, auto_backtest?}`。
- `POST /chat/translate` `{source_platform: "auto"|"tbqy"|"vnpy"|"mt5", code}` → 创建新会话 + 转写 AgentRun；LLM 提取意图 `{symbols, lifecycle, signals, orders, risk, missing:[...]}`，缺失时对话追问；确认后生成策略（同审批流）。

## 3. 策略域

- `GET /strategy/page?market&reference_market&offset&limit&q&sort_by&sort_order` → 分页卡片：`{id,name,description,market,reference_market,updated_at,last_run_summary|null, equity_thumbnail:[{ts,equity}]|null}`。
- `POST /strategy` `{name, description, market, reference_market}` → `{id}`（无代码初始态）。
- `GET /strategy/{id}` → `{id,name,description,market,reference_market,code:"",parameters:{backtest:{...默认}, strategy:{...代码内 STRATEGY_PARAMS}}, revision, created_at, updated_at}`。
- `PATCH /strategy/{id}` `{name?, description?, code?, parameters?, revision}` → 修订号 +1；revision 不匹配返回 40901。
- `DELETE /strategy/{id}` 需 `?confirm_name=` 匹配名称。
- `POST /strategy/validate-code` `{code, market, reference_market, scope:"full"}` → `{ok, errors:[{category, message, line?, col?}], code_hash}`。校验：Python 语法（AST 解析）、必须定义 `initialize(ctx)` 与 `handle_bar(ctx, data)`（股票/ETF）或 `handle_tick`（期货可选）、`STRATEGY_PARAMS` 字典存在且为 dict、禁止 import 白名单外模块（白名单：`math`,`statistics`）、禁止 `open/exec/eval/__import__/os./sys.` 等。因子校验见 §4。
- `POST /strategy/run-backtest/{id}` （`Idempotency-Key`）→ 201 `{run_id, status:"queued", params:{...快照}}`。快照冻结代码+参数。校验未通过返回 40902 带结构化错误。
- `GET /strategy/runs/{id}` → 运行摘要分页；`GET /strategy-runs/{run_id}` → 详情；`POST /strategy-runs/{run_id}/cancel`；`GET /strategy-runs/{run_id}/stream`（SSE：`progress` 事件 `{stage:"loading_data|running|calculating|archiving", percent, message}`）。
- 运行摘要：`{id, strategy_id, market, status, event_seq, cancel_requested, params, progress:{stage,percent}, metrics|null, performance_preview|null, error|null, created_at, finished_at}`。
- 回测详情加：`code`、`parameters`、`equity:[{ts, equity, benchmark, return_pct}]`、`trades:[{ts,symbol,side:buy|sell,offset:open|close,price,qty,fee,reason}]`、`account_summary:{init_cash, final_equity, total_fee, total_pnl}`、`symbol_performance:[{symbol, direction, realized_pnl, unrealized_pnl, fee, net_pnl}]`、`log:[{ts, level, message}]`、`data_version:"SYNTHETIC-v2"`。
- 指标（口径统一，样本不足返回 null 而非 0）：`total_return`（小数）、`annual_return`、`max_drawdown`（负数）、`sharpe`、`sortino`、`calmar`、`trade_count`、`benchmark_return`、`win_rate`。年化 252 交易日；sharpe 无风险利率 0。
- 版本：`GET/POST /strategy/{id}/versions`（POST `{run_id?, name?}` → `{version_id, version_number}`）；`POST /strategy/{id}/versions/{vid}/restore`；`PATCH/DELETE /strategy/{id}/versions/{vid}`（重命名/删除）。版本摘要 `{id, asset_id, run_id|null, version_number, name, created_at}`。
- CSV：`GET /strategy-runs/{run_id}/trades.csv`（UTF-8，全量交易，逗号/引号/换行转义，BOM 头便于 Excel）。PDF：`GET /strategy-runs/{run_id}/report.pdf`（指标+净值图+标的收益+分页交易/日志，标注覆盖范围）。
- AI 修复/优化：`POST /strategy/{id}/ai-repair`、`POST /strategy/{id}/ai-optimize` → 创建关联会话并启动 AgentRun（携带错误/基线上下文），返回 `{conversation_id, run_id}`。

### 策略代码执行模型（沙箱）

- 代码在**独立子进程**（`multiprocessing` 或 `subprocess` + `resource.setrlimit`，CPU 10s、内存 256MB、无网络）中执行：AST 白名单校验后 `exec`，引擎逐日喂 `handle_bar(ctx, data)`；`ctx` 提供 `ctx.buy(symbol, qty, reason)`、`ctx.sell(symbol, qty, reason)`、`ctx.positions`、`ctx.params`、`ctx.log(msg)`；期货额外 `ctx.open_long/short(contract, lots)`、`ctx.close_*`。
- 撮合（日频）：次日开盘价 ± 滑点成交；股票 100 股整手、T+1（今仓不可卖）；手续费万 2.5×倍率、最低 5 元；期货保证金率 12%×保证金倍率、乘数按品种。
- 引擎与数据纯内存计算，单次回测 3 年日线 ≤ 5s。

## 4. 因子域

- `GET /factor/page?market&offset&limit&q` → 卡片（含 `code_type:formula|python`、最近分析摘要、收益曲线缩略图）。
- `POST /factor` `{name, description, market}`；`GET/PATCH/DELETE /factor/{id}`（同策略模式，PATCH 带修订号；`code_type` 切换保留 code 文本不转换）。
- `POST /factor/validate-code` `{code, code_type, market, scope}` → formula：表达式仅允许 `close/open/high/low/volume/amount/returns`、算子 `+ - * / ** ( )`、`rank/mean/std/ts_max/ts_min/ts_rank/delay/log/abs/sign` 与常量；python：必须**有且只有一个**继承 `Factor` 的类，类定义 `compute(self, data) -> pd-like 数组`（返回 list 即可），同样的 import 白名单。
- `POST /factor/run-analysis/{id}`（幂等键）→ 201 `{run_id, status:"queued", params:{快照}}`；`GET /factor/runs/{id}`、`GET /factor-runs/{run_id}`、`POST /factor-runs/{run_id}/cancel`、`GET /factor-runs/{run_id}/stream?after_seq=0`。
- 分析参数：`{period_start, period_end, adjustment_cycle(调仓天数,默认5), group_number(默认5), factor_direction(1|-1), stock_pool:"沪深300"|"中证500"|"全市场", market_type:null}`；期货用主力连续合约、品种范围。
- 结果 `factor_data`：`{ic_mean, ic_std, icir, rank_ic_mean, significance_p, monotonicity, long_short_annual, long_short_sharpe, long_short_max_dd}`（数值）+ 展示字符串版本；`group_return:[{group, cumulative:[{ts, value}]}]`；`last_date_top_factor:[{symbol, name, value}]`；`return_chart:{long:[{ts,value}], short:[...], long_short:[...]}`；`ic_charts:{series:[{ts, ic, rank_ic}], distribution:{ic_bins:[...], ic_counts:[...]}, decay:[{lag, ic}], autocorr:[{lag, value}]}`。样本不足（如区间 < 20 调仓期）返回 42001。
- 版本同策略：`/factor/{id}/versions` 族；`POST /factor/{id}/ai-optimize`、`POST /factor/{id}/to-strategy`（见 §5.3 表单 → 创建会话+AgentRun 生成策略，不自动回测）。

## 5. 调优与运行历史

### 5.1 调优

- `GET /strategy-parameter-tunings/page?offset&limit&market&q` → 策略分页 `{strategy_id, name, market, last_run_at, run_count}`。
- `GET /strategy/{id}/parameter-tunings` → 该策略任务列表；`POST /strategy/{id}/parameter-tunings` `{objective:"sharpe"|"total_return"|"calmar", param_space:{name: [v1,v2,...]}, max_candidates≤63}` → `{tuning_id}`（基准 1 组 + 候选 N 组）。
- `GET /strategy-parameter-tunings/{tid}` → `{id, strategy_id, objective, status, baseline_run_id, best_run_id, source_code_hash, source_params, total, finished, candidates:[{run_id, candidate_params, effective_params, status, objective_value|null, metrics|null, equity_thumbnail|null, error|null, applied_at|null}]}`。
- `POST .../{tid}/cancel`；`POST .../runs/{run_id}/apply` → 校验候选成功且源码未变（`source_code_hash` 冲突返回 40901），把候选参数写回 `STRATEGY_PARAMS` 字典字面量（AST 定位替换），返回新代码与修订号；提示“应用参数≠保存版本”。
- 调优有效性检查：应用前检测每个候选参数是否在代码（除 `STRATEGY_PARAMS` 字面量外）或引擎默认参数路径中出现字符串引用；未引用的参数在任务上标记 `unused_params:[...]` 并提示。

### 5.2 运行历史

- `GET /run-history/strategies/page?offset&limit&market&q`；`GET /run-history/strategy-runs/page?strategy_id&offset&limit&sort_by&sort_order`；因子同构 `/run-history/factors/page`、`/run-history/factor-runs/page`。排序键：`total_return|sharpe|max_drawdown|trade_count|created_at`。

## 6. 仿真盘

- `GET /strategy/versioned-page?market&offset&limit` → 有已保存版本的策略（含 `versions:[{id,version_number,name,updated_at}]`）。
- `POST /simulation-accounts` `{strategy_id, version_id, name?, init_cash>0}` → `{id, status:"stopped"}`；校验版本归属、市场能力（ETF 不可选）、额度（每用户 ≤5 个）。
- `GET /simulation-accounts?offset&limit` → 列表 `{id, name, market, strategy_name, version_number, status, updated_at}`；`GET/PATCH /simulation-accounts/{id}`（PATCH：name、version_id 切换需 stopped）；`DELETE /simulation-accounts/{id}?confirm_name=`。
- `POST .../start|stop|restart` → `{status, requested}`；状态机按 §0；启动后**加速模拟时钟**（每真实秒推进 60 个合成分钟 bar）驱动策略版本代码逐 bar 执行，模拟撮合产生订单/成交。
- 交易数据（前缀 `/pandaApi/poc/trade/simulation-accounts/{id}`，同样信封）：
  - `GET /funds` 股票：`{availableFunds, frozenCapital, marketValue, totalProfit, totalCommission, netValue, t1SellableMarketValue}`；期货：`{availableFunds, margin, marginRatio, contractLeverage, longMarketValue, shortMarketValue, netExposureRatio, holdingPnl}`。
  - `GET /positions` `{items:[{symbol, volume, sellable, tdPosition, ydPosition, frozenPosition, costPrice, lastPrice, marketValue, floatPnl}]}`（期货加 `direction, margin, holdPnl`）。
  - `GET /orders?scope&skip&count`、`GET /trades?scope&skip&count`（字段按产品文档 §7.7）。
  - `GET /curves/minute` `{bars:[{ts, equity, pnl}]}`；`GET /logs?level&count`；`GET /source` 冻结版本源码。
  - `GET /performance?range=today|month|year|all` → `{equity_curve, drawdown, risk_adjusted:{...成立以来口径}, trade_quality, execution_quality, monthly_returns, symbol_attribution, daily_performance, insufficient_reason?}`。
  - `GET /daily-report.xlsx` 日报导出（xlsx，无记录时空表+说明 sheet）；`GET /logs/download?start&end` 日志下载。
- 研究侧 `GET /simulation-accounts/{id}` 返回 `{id, strategy_id, version_id, run_id|null, market, name, init_cash, strategy_name, version_number, created_at}` + 交易侧状态 `trading_status:"running|stopped|starting|stopping|failed|unknown", error_message?`（交易侧不可用时 `unknown`）。

## 7. 行情与 QuantSkill

### 7.1 行情（相对统一入口）

- `GET /market/instruments?market&asset_type?&offset&limit&q`（见 §1 清单字段）。
- `GET /market/snapshot?market&symbol` → `{symbol,name,last,change,change_pct,open,high,low,prev_close,volume,amount,ts,market_status}`（期货加结算价/持仓量）。
- `GET /market/intraday?market&symbol` → `{trading_day, prev_close, bars:[{ts,o,h,l,c,v,a}]}`。
- `GET /market/klines?market&symbol&period=1m|5m|15m|60m|1d|1w|1M&limit&before?&end_date?` → `{bars:[{ts,o,h,l,c,v,a}], has_more, next_before}`；`GET /market/klines/updates?market&symbol&period&since&limit`。
- `GET /market/close-quote?market&symbol` → 五档 `{bids:[[p,v]...], asks:[[p,v]...], ts}`。
- `GET /market/context?market&symbol` → `{ts, partial:false, groups:[{topic:"risk|events|flows|positions", items:[{label, value}]}]}`（合成新闻/资金流标签）。

### 7.2 QuantSkill

- `GET /quant-skills?q&offset&limit` → 内置技能目录：`market_risk_radar`（市场风险雷达）、`ma_cross_scan`（均线交叉扫描）、`rolling_beta`（滚动 Beta）、`pair_correlation`（配对相关性）、`crowding_monitor`（资金拥挤监控）。item：`{id, name, description, category, inputs:[{key,label,type,options?}]}`。
- 对话运行携带 `skill_ids` 时，编排器创建 SkillRun 并执行：技能为受 rlimit 限制的子进程 python 脚本，工作目录 `apps/api/.skill_workspaces/<run>/`，产物写 `report.md` 等。
- `GET /quant-skill-runs/page?conversation_id&offset&limit`、`GET /quant-skill-runs/{id}` → `{id, run_id, skill_id, conversation_id, chat_run_id, task_id, sandbox_id, status, exit_code, validation_status:"passed|failed|unknown", command, stdout, stderr, artifacts:[{path, size_bytes, media_type, kind:"generated"|"source", download_url}]}`；`GET /quant-skill-runs/{skill_id}/{run_id}/files/{path}` 下载（路径规范化防越权）。

## 8. 全局能力

- 通知：`GET /pandaApi/systemMessage/summary` → `{unreadCount}`；`GET /getMessages?pageNo&pageSize` → `{items:[{id,title,content,type,status,createdAt}]}`；`POST /markRead` `{ids?|"all"}`。任务完成/取消产生通知。
- 钱包：`GET /pandaApi/userWallet/myWallet` → 信封 data：`{computingPower:10000, freeBalance, rechargeBalance, giftBalance, subscriptionBalance, debt:0, updated_at}`；每次运行扣减固定算力（回测 50、分析 30、调优 20/候选、LLM 5/次），不足返回 41001；运行结束重读钱包反映扣减。
- 偏好：前端本地存储（theme/fontSize），不调用后端。
- 审计：状态转移写 `audit_log` 表（内存查询接口可无）。

## 9. 前端基线（apps/web）

- Vite + React 18 + TypeScript + react-router-dom v6 + echarts；无组件库，自建 CSS 设计 token（`src/styles/tokens.css`）：亮/暗主题（`data-theme`），品牌深海军蓝 `#0E2A47`/青色 `#22D3EE`，字号 `data-fontsize=sm|md|lg`。
- 路由：`/login`、`/`（工作台）、`/strategies`、`/strategies/:id`、`/factors`、`/factors/:id`、`/history`、`/tuning`、`/simulation`、`/simulation/:id`、`/market`、`/settings`。侧栏按 UI 规范 §3.1 布局，品牌名 **QuantAstral**（logo：`src/assets/logo.svg` 星轨仪盘，可简化绘制）。
- 状态：React Query 可选；自建轻量 `fetchClient`（信封解包、401 跳登录、错误 toast）+ 各页自管状态。SSE 用 `EventSource` 封装带重连与 Last-Event-ID。
- 所有列表页支持 loading/empty/error 三态；运行结果区固定显示运行时间/区间/快照来源（P0 要求）。

## 10. 目录结构

```
apps/
  api/                    # FastAPI
    app/main.py           # 装配 + /healthz
    app/api/              # 路由: auth, chat, strategy, factor, runs, tuning, run_history, simulation, trade, market, skill, system
    app/core/             # envelope, errors, auth, pagination, idempotency, sse, synthetic_market, calendar
    app/engine/           # sandbox.py, backtest.py, factor_analysis.py, metrics.py, matching.py
    app/llm/              # client.py(openai-compat), orchestrator.py(工具循环), offline.py
    app/models/           # sqlite 访问层 + schema.sql
    app/services/         # 领域服务: assets, versions, runs, tuning, simulation, skills, chat, approvals, notify, wallet
    tests/                # pytest（按域拆分）
    requirements.txt      # fastapi uvicorn pydantic httpx pytest reportlab xlsxwriter
  web/                    # 见 §9
```

数据库：SQLite（`apps/api/quant-astral.sqlite3`），`schema.sql` 建表；启动时自动建表 + 种子（demo 用户、标的清单、技能目录）。测试用内存库/临时文件。

## 11. 验收（对应系统设计 §11）

- 契约测试：信封/分页/幂等/认证/SSE 逐项断言。
- 回测→快照不变量：改参数后旧运行详情不变。
- 修订冲突：并发 PATCH 后到者 40901。
- LLM：无 key 走 offline 冒烟；有 key 时手动验证真实生成（CI 不依赖）。
- 前端：Vitest 组件冒烟 + `pnpm typecheck` 通过。
