# 平台基座部署手册（web-kb-platform-foundation）

## 拓扑

- **dev**：`cp ops/.env.example .env`（填密钥，见下节）→ `corepack enable --install-directory ~/.local/bin`（pnpm 由 packageManager 锁 9.15.0）→ `pnpm install` → `pnpm dev:pg`（仅 postgres+redis，pg 端口默认 5432 可用 `KB_PG_PORT` 改 5433 避让宿主）→ `pnpm migrate` → `pnpm dev:api` + `pnpm dev:worker`（+ 可选 `pnpm dev:web`，dev 代理 `/api` → api 端口，默认 3100 可 `KB_API_PORT` 覆盖）
- **deploy 全栈**：`docker compose --env-file .env -f ops/docker-compose.yml --profile full up -d --build`（web :8080 反代 `/api`；容器内 api 恒 3000）
- **冒烟**：`API_URL=http://127.0.0.1:<api端口> pnpm smoke`（api /health + worker 连队列断言）
- 本机实况备注：宿主 3000 被外部服务占用（dev 用 3100）；compose 镜像用本地 postgres:15 / redis:latest（docker daemon 代理 192.168.9.98 已失效，无法拉取 alpine tag；修复 daemon 代理后可换回）

## 密钥与引导

- `KB_MASTER_KEY`：32 字节 base64——`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`。
  缺失且库中已有密文 → api/worker **拒启**（不得空密钥降级）；缺失且无密文 → 可启动（warn），但创建带凭据项目会 400。
- `KB_SESSION_SECRET`：cookie 签名（缺失拒启）。
- `KB_ADMIN_USER/KB_ADMIN_PASSWORD`：仅 users 空表时 seed 首个管理员（幂等）。
- 密钥轮换：旧密文不可逆——需先清除项目凭据（PATCH credentials:null）再换钥（换钥工具属后续 change）。

## 网络

- npm 安装走代理 `192.168.50.32:7890`（根 `.npmrc`）；Docker 构建期 `--build-arg HTTP_PROXY/HTTPS_PROXY` 注入。
- 运行时容器不设代理（SVN 内网直连）；svn 自签证书统一 `--trust-server-cert-failures unknown-ca --non-interactive`（仅放行 unknown-ca 一类）。

## 数据

- 迁移：`pnpm migrate`（生产禁用 `KB_DB_SYNCHRONIZE`——synchronize 仅 dev 首启逃生门，生产建表一律走迁移）。
- 备份：`docker compose --env-file .env -f ops/docker-compose.yml exec postgres pg_dump -U kb kb > backup.sql`。
- 回滚：`git revert` 或删 `apps/ packages/ ops/` + `docker compose -f ops/docker-compose.yml down -v`；`products/` 数据区不受影响（平台只读原则，工作副本由 svn 管理）。

## 运维语义速查

- 同步任务：BullMQ 队列 `svn-sync`，jobId=`project:{id}:sync`（同项目单飞行幂等），attempts 3、指数退避 5s 起；重试耗尽 → `projects.status='error'` + `error_msg` + `sync_events(phase=final)`。
- 审计：`sync_events`（kind ∈ svn/index/cred）为全程单一事实源；detail 不落明文密码/证书。
- 索引：健康 `.codegraph` 自动跳过（接管）；`POST /admin/projects/:id/reindex` 强制重建（force）；索引失败不阻断 svn 数据（index_status=error 可单独重建）。
