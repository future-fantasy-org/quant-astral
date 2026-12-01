# QuantAstral 云端部署指南（2C 2G CentOS 7 + PostgreSQL + Ansible）

本目录包含面向 **2 vCPU / 2 GB 内存 CentOS 7** 云服务器的完整自动化部署脚本与容器编排配置，通过本地 `ssh quant-astral` 即可一键完成环境初始化、PostgreSQL 多库部署、7 微服务上线及 Nginx 统一反代。

---

## 一、架构拓扑与数据库拆分

```text
Internet (TCP 80)
   │
   ▼
qa-nginx (:80)
   ├── /            ──▶ React 静态产物 (/opt/quant-astral/web_dist)
   └── /quantApi/   ──▶ qa-api (127.0.0.1:8000)
                          ├── Gateway  (:8000)
                          ├── IAM      (127.0.0.1:8106) ──▶ PostgreSQL / qa_iam
                          ├── Research (127.0.0.1:8102) ──▶ PostgreSQL / qa_research
                          ├── Agent    (127.0.0.1:8104) ──▶ PostgreSQL / qa_agent
                          ├── Sim      (127.0.0.1:8105) ──▶ PostgreSQL / qa_simulation
                          ├── Market   (127.0.0.1:8101) ──▶ PostgreSQL / qa_market
                          └── Exec     (127.0.0.1:8103)
```

- **微服务零耦合分库**：5 个有状态微服务在 `qa-postgres` (`postgres:16-alpine`) 中拥有各自独立的逻辑库（`qa_iam`、`qa_research`、`qa_agent`、`qa_simulation`、`qa_market`）。
- **2C 2G 稳定调优**：自动挂载 **4 GB `/swapfile`**（`vm.swappiness=10`），PostgreSQL 参数调优为 `shared_buffers=128MB`、`work_mem=4MB`、`max_connections=80`。

---

## 二、安全组端口规划

| 方向 | 端口 | 说明 |
| :--- | :--- | :--- |
| 入站 | `TCP 22` | SSH / Ansible 部署通道 |
| 入站 | `TCP 80` | Web 界面与 `/quantApi/` 统一网关入口（及 SSE） |
| 入站 | `TCP 443` | 预留 HTTPS 入口 |
| 入站 | `5432` / `8000` / `8101–8106` | **仅绑定 `127.0.0.1`，禁止暴露公网** |

---

## 三、目录结构

- `deploy/ansible.cfg`：Ansible 默认配置（指定 CentOS 7 兼容目标 Python）
- `deploy/inventory/hosts.yml`：目标主机清单（`ssh quant-astral`）
- `deploy/group_vars/all.yml`：部署变量与 5 库名配置
- `deploy/playbooks/site.yml`：主部署编排剧本
- `deploy/roles/system_init/`：系统包、4 GB Swap、内核参数与 firewalld 放行
- `deploy/roles/docker/`：腾讯云源 Docker CE + Compose 安装及镜像加速配置
- `deploy/roles/quant_astral/`：打包上传、PostgreSQL 建库、7 服务容器镜像构建与 Nginx 上线
- `deploy/.secrets.env`：本地生成的生产密钥与初始强密码（已加入 `.gitignore`，切勿提交）
- `deploy/deploy.sh`：一键前端编译与 Ansible 发布入口

---

## 四、常用运维命令

### 1. 一键重新部署更新
```bash
./deploy/deploy.sh
```

### 2. 查看线上容器与日志
```bash
ssh quant-astral "cd /opt/quant-astral && docker compose ps"
ssh quant-astral "cd /opt/quant-astral && docker compose logs -f --tail=100 qa-api"
```

### 3. 本地通过 SSH 隧道安全连接云端 PostgreSQL
```bash
ssh -N -L 15432:127.0.0.1:5432 quant-astral
# 随后本地 psql 连接：
psql "postgresql://quantastral:<POSTGRES_PASSWORD>@127.0.0.1:15432/qa_iam"
```

### 4. 数据库全量备份
```bash
ssh quant-astral "docker exec qa-postgres pg_dumpall -U quantastral" > quant-astral-pg-backup.sql
```
