# QuantAstral Web (apps/web)

对话式量化研究平台前端。

## 技术栈
Vite + React 18 + TypeScript（strict）+ TailwindCSS v4（@theme token，明暗主题与三档字号）
+ shadcn 风格自建组件（Radix 原语 + cva + cn）+ react-router-dom v6 + zustand + ECharts。

## 开发
```bash
pnpm install
pnpm dev        # http://localhost:5173，/pandaApi 代理到 http://127.0.0.1:8000
pnpm typecheck  # tsc -b --noEmit
pnpm build      # typecheck + vite build
```

- 登录页预填种子账号 demo / demo123。
- 主题/字号存 localStorage（`qa.theme` / `qa.fontsize`），作用于 `html[data-theme]`、`html[data-fontsize]`。
- Token 存 localStorage（`qa.token`），401 自动登出回登录页。
