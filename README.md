# QuantAstral · 对话式量化研究平台

按 `docs/` 产品文档（Qube 功能/UI-UX/系统设计规格）全量实现的对话式量化研究平台，
交互与布局遵循 `prototype/astra` 原型，前端采用 TailwindCSS + shadcn 风格组件。

## 结构

- `apps/api`：Python FastAPI 后端。`/pandaApi/agent_quant/api` 前缀 REST + SSE；
  SQLite 存储；确定性合成行情（`SYNTHETIC-v2`，股票/ETF/期货）；真实 LLM 经
  OpenAI 兼容接口（Agnes）接入，未配置 key 或 LLM 失败时自动回退确定性离线编排器。
- `apps/web`：React 18 + TypeScript + Vite 前端。TailwindCSS v4 + shadcn 风格组件库
  （Radix 原语 + cva），亮/暗主题、三档字号。
- `docs/`：产品功能、系统设计、UI-UX 规格与 API 契约（`version2-api-contract.md` 为前后端唯一契约事实来源）。
- `prototype/astra`：交互原型（设计基准）。
- `version1/`、`version2/`、`version-fable-design/`：历史归档，不参与构建。

## 功能模块（全量）

- **对话工作台**：模板分组、QuantSkill `/` 检索、策略转写、SSE 实时执行流（part/tool_call/审批卡/结果卡）、
  消息编辑重发、赞踩互斥、产物面板（关联策略/因子并排展示）。
- **策略域**：策略库（筛选/搜索/排序/净值缩略图）、详情（代码编辑器+校验、回测参数、SSE 进度、
  9 项指标卡、净值基准曲线、标的归因、交易时间线/日志搜索分页、CSV/PDF 导出、版本管理、快照来源 P0 横幅）。
- **因子域**：公式/Python 双模式、IC·Rank IC·ICIR·单调性、分组累计收益、多空曲线、IC 序列/分布/衰减/自相关、
  最新因子值、版本、因子转策略。
- **运行历史 / 参数调优**：四向历史分页与指标排序；调优任务（候选净值对比、应用参数覆盖 `STRATEGY_PARAMS`、
  unused_params 提示）。
- **仿真盘**：版本绑定、启停/重启、加速模拟时钟（0.5s/分钟 bar）、股票/期货两套资金口径、
  持仓（T+1）/委托/成交/日志/策略源码、分钟权益、绩效分析（区间切换、月度热力、归因）、xlsx 日报。
- **行情**：标的检索、分时、1m~1M K 线、MA/EMA/BOLL + MACD/RSI/KDJ、五档盘口、风险/事件/资金/持仓上下文。
- **全局**：通知未读、算力钱包扣减、主题/字号偏好、审计日志。

## 开发

```bash
# 后端（首次：.venv/bin/pip install -r apps/api/requirements.txt）
cd apps/api && ../../.venv/bin/python -m uvicorn app.main:app --reload --port 8000
../../.venv/bin/python -m pytest tests -q          # 19 passed（LLM 用例默认 skip）

# 真实 LLM 冒烟（已配置 .env 时）
../../.venv/bin/python -m pytest tests/test_chat_llm.py -q --run-llm

# 前端
cd apps/web && pnpm install
pnpm dev           # http://localhost:5173 ，/pandaApi 代理到 :8000
pnpm typecheck && pnpm build
```

演示账号：`demo / demo123`（启动时自动建库并写入种子：用户、标的清单、QuantSkill 目录）。

## LLM 配置（真实 API）

`apps/api/.env`（不提交）：

```
LLM_BASE_URL=https://apihub.agnes-ai.com/v1
LLM_API_KEY=sk-...
LLM_MODEL=agnes-3.0-flash
```

Agent 编排：LLM 工具循环（生成策略/因子、校验、回测、行情查询、转写、技能执行），
副作用工具在 `approval_mode=ask` 时产生审批事件等待用户批准；`auto` 直接执行。
LLM 输出非法 JSON 时自动降级离线编排器（回复带 `provider` 标记）。

## 数据说明

行情为确定性合成数据（`SYNTHETIC-v2`，同参数输出一致，保证回测可复现），结果页标注
“合成数据（研究演示用）”；回测与仿真均为虚拟资金，不构成投资建议。
