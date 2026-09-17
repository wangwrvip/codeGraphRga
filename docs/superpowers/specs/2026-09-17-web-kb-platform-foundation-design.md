---
comet_change: web-kb-platform-foundation
role: technical-design
canonical_spec: openspec
archived-with: 2026-09-17-web-kb-platform-foundation
status: final
---

# Design Doc：Web 平台基座与管理端（web-kb-platform-foundation）

> 上游事实源：`openspec/changes/web-kb-platform-foundation/`。平台蓝图：`.comet/batches/product-code-kb-platform.json`（含 engine_decision）。
> 底座事实（change 1 已归档）：products/ 目录规范、根/项目索引边界、FGV100 工作副本 r4160（svn 匿名+自签证书参数 `--trust-server-cert-failures unknown-ca`）。

## 1. 环境基线（实测）

- node v22.23.2（满足 codegraph npm 库 ≥22.5 的 node:sqlite 要求）；docker daemon 可用；**pnpm 未装**——用 `corepack enable` 启用（免全局安装，版本由 `packageManager` 字段锁定）。
- 外网（npm registry）走代理 `192.168.50.32:7890`。

## 2. Monorepo 与运行拓扑

```
apps/api        NestJS HTTP :3000（鉴权/管理端 REST/状态查询）
apps/worker     NestJS BullMQ 消费者（svn-sync/index 队列）
apps/web        Vue3 + Vite + Element Plus（构建产物交 Nginx 容器）
packages/shared         DTO/类型/常量（零运行时依赖，防循环依赖）
packages/svn-client     svn 命令封装：info/list/checkout/update/log/diff
packages/codegraph-client  @colbymchenry/codegraph：init/indexAll/status
ops/            docker-compose.yml、nginx.conf、.env.example
```

- **dev**：`docker compose up -d postgres redis`（数据面），api/worker 本地 node 进程（`pnpm dev` 并行、热重载）。
- **deploy**：compose 全栈（postgres/redis/api/worker/web-nginx），web 反代 `/api`。
- 依赖方向：apps → packages，单向；shared 不依赖任何包。

## 3. 数据模型（TypeORM，7 表）

| 表 | 关键字段 | 说明 |
|---|---|---|
| users | username UNIQUE, password_hash(bcrypt 12), role ∈ {admin,user} | 首个 admin 由 `KB_ADMIN_USER/KB_ADMIN_PASSWORD` seed（仅空表时，幂等） |
| products | slug UNIQUE（kebab-case 正则校验）, name, status | 四产品位数据化 |
| projects | product_id FK, slug UNIQUE, svn_url, **cred_enc/cred_iv/cred_tag**, has_cert+cert_enc, last_synced_rev, status ∈ {creating,syncing,ready,error}, index_status ∈ {pending,building,ready,error}, error_msg | 凭据 AES-256-GCM 密文三元组；匿名项目三字段为空 |
| sync_events | project_id FK, kind ∈ {svn,index,cred}, status, detail jsonb | 全程审计单一事实源 |
| commits | (project_id,revision) UNIQUE, author, commit_date, message, changed_files jsonb, impact jsonb NULL | impact 由 change 4 填充 |
| sessions | sid, user_id, expires_at | PG 存 session（内网小并发，redis 专职 BullMQ） |

- 迁移：`typeorm migration:run` 正式化；`synchronize` 仅 dev 首启，生产配置强制 false。
- 主密钥 `KB_MASTER_KEY`（32B base64，env 注入）：api 启动时若缺失**且库中存在加密数据**则拒绝启动；worker 同。`KB_SESSION_SECRET` 签名 cookie。

## 4. 鉴权与凭据

- 登录：`POST /auth/login` → bcrypt 校验 → httpOnly Signed Cookie（PG session，滑动过期 7d）。
- 守卫：全局 SessionsGuard + `@Roles('admin')`；管理接口（products/projects/users/同步触发）仅 admin；非 admin 403、未登录 401。
- **凭据流（api 加密 / worker 解密）**：
  1. 创建/编辑项目表单提交 svn_url + 可选用户名/密码/证书（PEM，≤100KB，格式校验）→ api AES-256-GCM 加密落库，**api 不留存明文、查询只回 `has_credentials:true` + 掩码**；
  2. worker 执行 svn 前按项目解密 → 组装 `--username/--password` 与证书临时文件（tmpfs/writable-tmp，用完即删）→ 写 `sync_events(kind=cred)` 审计；
  3. 匿名项目（FGV100）无凭据字段，走 `--trust-server-cert-failures unknown-ca --non-interactive`。

## 5. 同步管道（BullMQ）

```
POST /admin/projects/:id/import|sync
  → queue.add('svn-sync', {projectId}, {jobId: `project:${id}:sync`,
      attempts: 3, backoff: {type:'exponential', delay: 5000}})
  → 202 {jobId}（接口不等任务完成）
worker：
  ① 解密凭据(如有)+cred 审计
  ② svn checkout（无工作副本）| svn update（有）——timeout 600s，错误四分类（网络/证书/凭据/其他）
  ③ codegraph indexAll（已有健康 .codegraph 则跳过，标 index_status=ready——FGV100 接管路径）
  ④ svn log last_synced_rev+1:HEAD → commits upsert → last_synced_rev 推进
  ⑤ projects.status/index_status 回写；每步写 sync_events
失败语义：② 败 → status=error+error_msg（重试 3 次后）；③ 败 → index_status=error，数据不回滚；重建索引进口单独提供。
jobId 幂等：同项目任务进行中再次触发自动合并，无双 svn 进程。
```

## 6. 管理端前端（三页）

1. **登录页**；2. **项目列表**（按产品分组、status/index_status 徽标、导入/同步按钮、5s 轮询刷新）；3. **项目详情**（svn 信息、索引统计、sync_events 时间线、重建索引）+ **产品管理页**（CRUD + 创建项目同表单采集 svn_url/凭据/证书，slug 正则校验）。

## 7. 测试策略

- **单测（vitest）**：凭据加解密往返；主密钥缺失拒启；svn-client 命令组装（含证书/匿名/凭据三态）+ 错误分类；jobId 幂等（mock BullMQ）；slug 正则；Roles 守卫 401/403 矩阵；掩码断言。
- **集成（testcontainers 或 compose 测试实例：真实 PG+Redis）**：建项目→`svnadmin create` 临时仓库做真实 checkout/update→sync_events 断言→凭据掩码断言→并发触发去重断言。
- **E2E（手动脚本）**：compose 全栈 → 管理端注册 FGV100 真实 URL → 接管提示（已有工作副本）→ 状态 ready → 索引统计可见。

## 8. 风险与边界

- [codegraph npm 库与 CLI daemon 写冲突] → worker 不启用 watch；已有健康索引跳过重建（FGV100 接管即此路径）。
- [checkout 长任务] → 触发即返 jobId；进度/失败走 sync_events 与状态字段。
- [代理环境 npm 安装] → .npmrc 配 proxy；Dockerfile 构建期 ARG 代理。
- [synchronize 误用] → 生产 false + 迁移文件入库。
- [回滚]：删 apps/packages/ops + PG 容器卷即可；products/ 不受影响（只读原则未破坏）。
