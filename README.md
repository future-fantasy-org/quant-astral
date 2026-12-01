# QuantAstral · 对话式 AI 量化投研与仿真交易平台

**简体中文** | **[English](./README.en.md)**

QuantAstral 是一个全栈对话式 AI 量化研究与虚拟仿真交易平台。平台围绕「自然语言投研编排 → 代码静态校验与沙箱回测 → 因子 IC/IR 分析 → 参数网格调优 → 仿真盘实时演练」构建完整闭环，覆盖 A 股股票、ETF、指数与国内商品/股指期货主连品种。

---

## 核心特性

- **AI 量化对话工作台（Agent Workbench）**
  - 支持多轮工具调用编排、流式 SSE 消息与事件断线续传、会话归档与产物绑定；
  - 内置人机协同审批门禁（`ask` 审批确认 / `auto` 自动执行），每次创建/修改策略或发起回测均可预览代码快照并一键批准；
  - 支持外部平台公式/代码转写（通达信、文华财经、VN.py、MT5 → 平台标准 Python 策略）；
  - 支持可插拔 **QuantSkill** 沙箱技能执行与 Markdown/CSV 投研报告产物下载；
  - 兼容任意 OpenAI 格式大模型接口，无 API Key 或上游异常时自动降级至确定性离线编排器。
- **AST 白名单校验与隔离沙箱引擎**
  - 策略与因子代码在入库和执行前均经过 AST 语法与模块白名单校验；
  - 回测与因子分析运行于受 `rlimit`（CPU 时间、内存地址空间、文件句柄）严格限制的独立无状态子进程沙箱中；
  - 支持股票 `T+1` 交收、整手取整、期货合约乘数与保证金、双向多空开平、滑点与手续费建模，以及截面因子分层回测与 IC / RankIC 分析。
- **真实行情接入与确定性降级兜底**
  - 接入 `akshare` 真实市场数据（覆盖沪深 A 股、ETF、基准指数与国内期货主力合约的日 K / 分钟 K / 快照 / 交易日历 / 沪深 300 成分池）；
  - 内置东方财富限流熔断器（Circuit Breaker）、全局节流锁及新浪/腾讯多源自动切换；网络受限或离线环境下无缝回落确定性合成行情（`SYNTHETIC-v2`），每次运行均精确标注 `data_source` 与 `data_version`。
- **仿真盘加速演练与算力账本**
  - 支持冻结策略历史版本创建虚拟仿真账户，驱动分钟级状态机撮合，实时追踪资金曲线、持仓、委托、成交与每日结算单；
  - 内置算力钱包与原子化扣减/退款审计流水（回测、因子分析、参数调优、LLM 调用全链路可追溯）。
- **IAM 角色权限与多模型动态路由**
  - 独立 IAM 服务提供基于角色的菜单级访问控制（`admin` / `user`）、用户级可用大模型授权、后台模型目录与自定义密钥管理。
- **双主题高密度投研终端**
  - 前端采用 **React 18 + TypeScript (strict) + TailwindCSS v4 + Radix UI + Zustand + ECharts 6** 构建，支持 **Atelier（暖白）** 与 **Obsidian（深墨）** 双视觉主题切换及响应式工作台布局。

---

## 系统架构

```text
Browser (apps/web :5173)
   │  /quantApi/** (HTTP + SSE)
   ▼
gateway (:8000) ── JWT 鉴权 / CORS / SSE 流式反代 / 健康聚合
   ├─▶ iam        (:8106)  用户认证、RBAC 角色与菜单权限、模型授权、安全审计
   ├─▶ market     (:8101)  标的目录、日/分钟 K 线、盘口快照、交易日历（AKShare + 多源切换 + 合成兜底）
   ├─▶ research   (:8102)  策略/因子资产与版本、回测/因子编排、参数网格调优、通知与算力钱包账本
   ├─▶ execution  (:8103)  无状态沙箱执行器（AST 校验 + rlimit 子进程隔离回测与因子分析）
   ├─▶ agent      (:8104)  多轮对话、LLM 工具编排、审批状态机、外部转写、QuantSkill 沙箱运行器
   └─▶ simulation (:8105)  仿真交易账户状态机、分钟级虚拟撮合、持仓委托成交与绩效日报
```

### 微服务与数据隔离

每个有状态服务独占各自的数据库 Schema，服务间严禁跨库直连，统一通过携带 `X-Internal-Token` 的内部 HTTP RPC（`qalib.rpc`）通信：

- **本地开发（零配置开箱即用）**：默认自动初始化独立 SQLite 数据库文件（已加入 `.gitignore`，不进入版本控制）；
- **生产部署**：通过环境变量配置 `postgresql://` DSN，自动切换至 **PostgreSQL 16** 连接池多库隔离模式（`qa_iam`、`qa_research`、`qa_agent`、`qa_simulation`、`qa_market`）。

---

## 目录结构

```text
quant-astral/
├── apps/
│   ├── api/                        # Python 后端（7 个 FastAPI 微服务）
│   │   ├── qalib/                  # 共享基础库（配置、响应信封、JWT、内部 RPC、SQLite/PG 双引擎 DB、SSE）
│   │   ├── services/
│   │   │   ├── gateway/            # 统一 API 网关与 SSE 透传代理 (:8000)
│   │   │   ├── market/             # 行情网关、AKShare 多源适配、缓存与合成生成器 (:8101)
│   │   │   ├── research/           # 策略/因子资产、运行编排、调优、通知与算力账本 (:8102)
│   │   │   ├── execution/          # 无状态沙箱回测与因子分析引擎 (:8103)
│   │   │   ├── agent/              # 对话会话、LLM 编排器、审批流、模型管理与 QuantSkill (:8104)
│   │   │   ├── simulation/         # 仿真账户状态机与模拟撮合服务 (:8105)
│   │   │   └── iam/                # 身份认证、角色菜单权限与用户管理 (:8106)
│   │   ├── scripts/                # 本地一键启停全部微服务脚本 (dev.py / stop.sh)
│   │   ├── tests/                  # 跨服务集成冒烟测试与 CDP 浏览器端到端测试
│   │   └── .env.example            # 后端环境变量配置模板
│   └── web/                        # React 18 + TypeScript + Vite + TailwindCSS v4 + ECharts 6 前端
├── deploy/                         # Ansible + Docker Compose + Nginx + PostgreSQL 自动化云端部署
├── docs/                           # 产品功能规格、UI/UX 规范、API 契约与架构设计文档
│   └── agents/                     # AI 工程技能协作配置（Issue Tracker / Triage / Domain Docs）
├── AGENTS.md                       # 面向 AI 编码代理的仓库开发与安全指南
├── README.md                       # 简体中文说明文档
└── README.en.md                    # 英文说明文档
```

---

## 快速开始（本地开发）

### 环境要求

- **Python** `3.11+`
- **Node.js** `20+` 与 **pnpm**（或 Bun）

### 1. 启动后端 7 个微服务

```bash
# 1) 在仓库根目录创建 Python 虚拟环境并安装依赖
python3 -m venv .venv
.venv/bin/pip install -r apps/api/requirements.txt

# 2) 复制环境变量模板并按需填入 LLM API Key（不填也可使用离线编排模式运行）
cp apps/api/.env.example apps/api/.env

# 3) 一键拉起全部 7 个后端服务（网关监听 http://127.0.0.1:8000）
cd apps/api
../../.venv/bin/python scripts/dev.py
```

停止后台服务：

```bash
cd apps/api && bash scripts/stop.sh
```

### 2. 启动前端开发服务器

```bash
cd apps/web
pnpm install
pnpm dev
```

浏览器访问 `http://localhost:5173`（开发服务器已自动将 `/quantApi` 代理至 `http://127.0.0.1:8000`）。

### 本地开发默认种子账号

首次启动时 `iam` 服务会自动建表并写入本地演示账号（生产环境请务必在环境变量中覆盖初始密码）：

- **演示普通用户**：`demo` / `demo123`
- **系统管理员**：`admin` / `admin123`

---

## 测试与质量校验

```bash
# 各后端微服务与共享库单元测试（无需启动外部进程）
cd apps/api
../../.venv/bin/python -m pytest services/ qalib/ -q

# 跨服务网关集成冒烟测试（需先运行 scripts/dev.py 启动服务）
../../.venv/bin/python -m pytest tests/test_v3_smoke.py -q

# 可选：真实 AKShare 网络拉取与真实 LLM 连通性测试
../../.venv/bin/python -m pytest services/market -q --run-akshare
../../.venv/bin/python -m pytest services/agent -q --run-llm

# 前端 TypeScript 严格类型检查与生产打包校验
cd ../web
pnpm run typecheck
pnpm run build
```

---

## 生产环境部署

`deploy/` 目录提供基于 **Ansible + Docker Compose + PostgreSQL 16 + Nginx** 的完整自动化部署方案（针对低配 `2 vCPU / 2 GB RAM` 云主机内置了 Swap 与数据库内存参数调优）：

```bash
# 复制生产密钥模板并填入强随机密码与密钥（deploy/.secrets.env 已被 Git 忽略）
cp deploy/.secrets.env.example deploy/.secrets.env

# 编译前端产物并通过 Ansible 一键发布上线
./deploy/deploy.sh
```

详细网络拓扑、安全组端口规则与数据库备份运维说明见 [deploy/README.md](./deploy/README.md)。

---

## 安全与免责声明

1. **隐私与密钥保护**：切勿将 `.env`、`deploy/.secrets.env`、真实 API Key 或本地行情/业务数据库文件提交至代码仓库。
2. **风险提示**：平台接入的公开市场数据可能存在延迟、限流或复权差异，所有回测结果、因子评价与仿真交易均基于虚拟资金运行，仅供量化软件工程研究与教学演示使用，**不构成任何投资建议**。
