# ADR-0001：技术栈选型 React+TS 前端 + Python FastAPI 后端

日期：2026-11-10　状态：已接受

## 背景

quant-astral 需要实现 Qube 对话式量化研究平台的全部模块：对话工作台与 Agent 编排、策略/因子资产与版本、回测与因子分析执行、参数调优、仿真盘、行情、QuantSkill、通知与偏好。回测和因子分析涉及大量数值计算与指标口径。

## 决策

- Monorepo：`apps/web`（React + TypeScript + Vite），`apps/api`（Python FastAPI）。
- 后端提供 REST（`/pandaApi/agent_quant/api` 统一入口）与 SSE 事件流（`text/event-stream`）。
- 回测与因子分析引擎用 Python 实现（pandas/numpy 生态），与用户生成代码同一语言。
- LLM 接入真实 API，provider 可配置，密钥仅经环境变量注入。

## 后果

- 前后端语言分离，需明确的 OpenAPI 契约与类型生成。
- 数值与指标计算可直接复用 Python 生态，指标口径在引擎内统一实现。
- 事件流、幂等键、状态机等跨端约定以系统设计文档第 6、7 章为准。
