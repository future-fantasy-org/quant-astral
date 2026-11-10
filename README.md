# quant astral（Qube 对话式量化研究平台）

按 docs/ 产品文档实现的全栈量化研究平台。

## 结构

- `apps/api`：Python FastAPI 后端（REST `/pandaApi/agent_quant/api` + SSE 事件流）
- `apps/web`：React + TypeScript + Vite 前端
- `docs/`：产品与系统设计文档、ADR、issue tracker
- `.scratch/quant-astral/`：spec、决策记录、任务单

## 开发

```bash
# 后端
python3 -m venv .venv && .venv/bin/pip install -r apps/api/requirements.txt
cd apps/api && ../../.venv/bin/python -m pytest tests -q
cd apps/api && ../../.venv/bin/python -m uvicorn app.main:app --reload --port 8000

# 前端
cd apps/web && pnpm install
pnpm dev      # http://localhost:5173（/pandaApi 代理到 :8000）
pnpm test     # Vitest
pnpm typecheck
```

## LLM 配置

`apps/api/.env`（不提交）：

```
LLM_BASE_URL=https://api.deepseek.com/v1   # 任意 OpenAI 兼容服务
LLM_API_KEY=sk-...
LLM_MODEL=deepseek-chat
```

## 任务进度

见 `.scratch/quant-astral/issues/`（01-08）。
