# quant astral (version2)

按 `docs/` 产品文档从零重建的对话式量化研究平台。契约基线见 `docs/version2-api-contract.md`。

## 结构

- `version2/api`：Python FastAPI 后端（`/pandaApi` 前缀 REST + SSE），SQLite 存储，合成确定性行情，真实 LLM 经 OpenAI 兼容接口接入。
- `version2/web`：React + TypeScript + Vite 前端（品牌 QuantAstral，Tailwind CSS v4 + shadcn 风格组件库，视觉规格见 `version2/web/DESIGN.md`）。
- `docs/`：产品功能、系统设计、UI/UX 规格与 version2 API 契约。
- `version1/`：上一期归档实现，仅作参考，不参与构建。

## 开发

```bash
# 后端
python3 -m venv .venv && .venv/bin/pip install -r version2/api/requirements.txt
cd version2/api && ../../../.venv/bin/python -m pytest tests -q
cd version2/api && ../../../.venv/bin/python -m uvicorn app.main:app --reload --port 8001

# 前端
cd version2/web && pnpm install
pnpm dev         # Vite，/pandaApi 代理到 :8001
pnpm typecheck && pnpm test
```

## LLM 配置（真实 API）

`version2/api/.env`（不提交）：

```
LLM_BASE_URL=https://api.deepseek.com/v1   # 任意 OpenAI 兼容服务
LLM_API_KEY=sk-...
LLM_MODEL=deepseek-chat
```

未配置 key 时后端自动回退到确定性离线编排器（`provider=offline`），保证测试与演示可用。

## 数据说明

行情为确定性合成数据（`SYNTHETIC-v2`，见契约 §1），仅用于研究演示；回测与仿真均为虚拟资金。
