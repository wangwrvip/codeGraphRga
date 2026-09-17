# Comet Design Handoff

- Change: web-kb-platform-foundation
- Phase: design
- Mode: compact
- Context hash: 4ce0c88655f56bd0d9f19534a7e444c2a8fba4b8e5e166d423b546c0fd7911db

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/web-kb-platform-foundation/proposal.md

- Source: openspec/changes/web-kb-platform-foundation/proposal.md
- Lines: 1-31
- SHA256: 23e181df64d29a16ff3f3be70335f4cc8c22768dde27f486b9df3a35b7623a17

```md
## Why

底座 change（setup-product-kb-import-fgv100）验证了目录规范与索引价值，但导入靠手工命令、无状态可视、无权限控制。平台需要数据驱动的管理端：管理员在 Web 上创建产品/项目/SVN 地址并触发导入，同步状态可监控——这是检索、评审、通知等所有用户侧能力的前置。

## What Changes

- 建立 pnpm monorepo：`apps/{api,worker,web}`、`packages/{shared,svn-client,codegraph-client}`
- docker-compose 编排 api/worker/web/postgres/redis 一键部署
- NestJS REST API + BullMQ 任务队列骨架（svn-sync / index 任务）
- 两级鉴权：用户名密码 + bcrypt + httpOnly session；personal access token 预留
- 管理端页面：产品/项目/SVN 地址 CRUD、导入触发、同步状态监控（svn update 结果/索引进度/失败原因）
- 数据模型：products / projects / users / sync_events；SVN 凭据按项目独立（用户名/密码/可选自签 CA 或客户端证书，支持多项目多账号），创建项目录入 SVN 地址时同表单采集，AES-256-GCM 加密存储，主密钥环境变量注入
- codegraph 以 npm 库（@colbymchenry/codegraph）嵌入 worker：导入即建索引

## Capabilities

### New Capabilities
- `kb-admin-management`: 管理端能力——产品/项目/SVN 地址的 CRUD、导入触发、同步状态监控与失败告警
- `kb-auth-credentials`: 鉴权与凭据安全——两级角色（admin/user）、session 鉴权、SVN 凭据加密存储与掩码返回
- `kb-sync-pipeline`: 同步管道——svn checkout/update 任务化（BullMQ 加锁防并发）、codegraph 嵌入式索引、sync_events 全程审计

### Modified Capabilities

（无）

## Impact

- 新增 monorepo 代码结构（apps/、packages/、ops/）与 docker-compose
- 新增 PostgreSQL/Redis 运行依赖
- products/ 数据区由平台接管写入（svn checkout/update 为唯一来源，平台对产品代码只读原则确立）
- 依赖 change 1 的目录规范与索引策略；FGV100 作为首个被管理端注册的项目

```

## openspec/changes/web-kb-platform-foundation/design.md

- Source: openspec/changes/web-kb-platform-foundation/design.md
- Lines: 1-43
- SHA256: 5f783d102424da2e44b263d5d614afa5a3c0b39af41c080fa99989d7c614ba84

```md
## Context

平台级架构已在 brainstorming 定案（记录于 `.comet/batches/product-code-kb-platform.json`）：方案 B 前后端分离——NestJS + BullMQ + Vue 3 + PostgreSQL + Redis，docker-compose 部署；主引擎 colbymchenry/codegraph 以 npm 库嵌入。本 change 落地基座与管理端，复用 change 1 的目录规范与索引策略。内网团队工具（十人级）、通知渠道后续 change 接入。

## Goals / Non-Goals

**Goals:**
- monorepo 与服务编排骨架一次成型，后续 change 只加模块不改骨架
- 管理端闭环：建项目 → 触发导入 → 看到状态
- 凭据与权限的安全基线

**Non-Goals:**
- 检索/浏览/历史页面（change 3）
- 通知、评审、AI（change 4/5）
- 定时同步调度器（change 4 的轮询监听一并做；本 change 只提供手动触发）
- 多租户、SSO（预留接口，不实现）

## Decisions

1. **monorepo 用 pnpm workspaces**：apps/{api,worker,web} + packages/{shared,svn-client,codegraph-client}。共享 DTO/类型放 shared；svn 与 codegraph 的命令/库调用各自收敛为 package，单测可 mock 边界清晰。
2. **api 与 worker 分进程、同代码仓**：NestJS 两个入口（apps/api HTTP、apps/worker BullMQ 消费者），共享 modules。避免 API 进程被 svn 长任务阻塞，又不引入跨仓复杂度。
3. **BullMQ jobId 加锁**：同步任务 `jobId = project:{id}:sync`，天然去重防并发；队列 Redis 复用为缓存。
4. **codegraph 嵌入而非 CLI 子进程**：`CodeGraph.init(projectDir)` + `indexAll()`；worker 长驻 `watch()` 可选（底座阶段 svn update 后手动 sync 更可控，watch 留给 change 4 评估）。注意 npm 库要求 Node 22.5+（node:sqlite），Docker 镜像选 node:22+。
5. **凭据加密**：AES-256-GCM，主密钥 `KB_MASTER_KEY` 环境变量；密文+IV+authTag 存 projects 表；仅 worker 的 svn-client 解密；API 永不回明文。
6. **状态机**：project.status ∈ {creating, syncing, ready, error}，index_status ∈ {pending, building, ready, error}，两者解耦。
7. **前端**：Vue 3 + Vite + Element Plus，Nginx 托管静态资源并反代 /api。

## Risks / Trade-offs

- [svn checkout 大仓库耗时数分钟，HTTP 请求超时] → 触发接口只入队返回 jobId，状态走轮询/SSE；任务进度写 sync_events。
- [worker 内嵌 codegraph 与已装 CLI daemon 争写同一 .codegraph] → 约束：项目索引由平台 worker 独占管理；开发机 CLI 查询只读（WAL 模式读写不阻塞），如遇 writer 锁冲突以 `CODEGRAPH_NO_DAEMON` 控制。
- [Node 22.5+ 与企业基线镜像差异] → Docker 镜像固定 node:22-slim 以上并 CI 验证 node:sqlite 可用。
- [两进程共享 modules 的循环依赖] → packages/shared 只放类型与纯函数，业务模块单向依赖。

## Migration Plan

1. 脚手架：pnpm workspace + 三个 app 骨架 + docker-compose（pg/redis/api/worker/web）
2. 数据模型与迁移（products/projects/users/sync_events）+ 主密钥注入
3. 鉴权模块（登录/session/两级角色守卫）与首个 admin 引导账户
4. svn-client / codegraph-client packages（含单测）
5. 管理端 API + BullMQ 同步任务 + sync_events
6. 前端管理页（产品/项目 CRUD、导入触发、状态面板）
7. 以 FGV100 地址实测导入闭环（依赖 change 1 的 SVN 地址输入）

```

## openspec/changes/web-kb-platform-foundation/tasks.md

- Source: openspec/changes/web-kb-platform-foundation/tasks.md
- Lines: 1-32
- SHA256: ac195e3c0721e89f2ae2407ecdb2c97f176253f2236e304fc67fc286fe36e45b

```md
## 1. Monorepo 与编排

- [ ] 1.1 pnpm workspace 脚手架：apps/{api,worker,web}、packages/{shared,svn-client,codegraph-client}、tsconfig/eslint 基线
- [ ] 1.2 docker-compose：postgres/redis/api/worker/web（nginx），健康检查与环境变量注入（KB_MASTER_KEY）
- [ ] 1.3 CI 冒烟：compose up 后 api 健康检查通过、worker 连上队列

## 2. 数据模型与鉴权

- [ ] 2.1 TypeORM/Prisma 迁移：products / projects（含加密凭据字段与 status/index_status）/ users / sync_events
- [ ] 2.2 凭据加密模块（AES-256-GCM）+ 主密钥缺失时启动失败的保护测试
- [ ] 2.3 鉴权模块：登录、bcrypt、httpOnly session、admin/user 守卫、首个 admin 引导
- [ ] 2.4 权限与掩码测试：user 访问管理接口 403、凭据 API 只回掩码

## 3. 同步管道

- [ ] 3.1 packages/svn-client：info/checkout/update/log/diff 封装（自签证书与凭据参数、超时与错误分类）+ 单测（mock 命令输出）
- [ ] 3.2 packages/codegraph-client：CodeGraph.init/indexAll/status 封装 + 单测
- [ ] 3.3 BullMQ svn-sync 任务：jobId 加锁、退避重试 3 次、失败置 error、sync_events 审计（含凭据解密记录）
- [ ] 3.4 导入后自动建索引；索引失败与 svn 状态解耦，提供重建索引入口
- [ ] 3.5 集成测试：临时 svnadmin 仓库跑通 checkout→索引→update 全链路

## 4. 管理端 API 与前端

- [ ] 4.1 管理端 REST：产品/项目 CRUD（slug 校验）、导入/同步触发（返回 jobId）、状态与 sync_events 查询
- [ ] 4.2 前端：登录页、产品/项目管理页、项目详情（状态面板 + 触发导入 + 同步历史 + 重建索引）
- [ ] 4.3 状态轮询/SSE 展示任务进度

## 5. 验证与收尾

- [ ] 5.1 用 FGV100 SVN 地址（见 change 1 产物）走管理端完成注册-导入-索引闭环实测
- [ ] 5.2 E2E：管理员建项目→导入→error 注入→告警与重试→恢复
- [ ] 5.3 文档：部署手册（compose、主密钥、代理）、架构速览更新

```

## openspec/changes/web-kb-platform-foundation/specs/kb-admin-management/spec.md

- Source: openspec/changes/web-kb-platform-foundation/specs/kb-admin-management/spec.md
- Lines: 1-23
- SHA256: c2b619fff0838c4eacdd3541be7d2fac02581739fc524c1f128c866cded9bb5b

```md
## ADDED Requirements

### Requirement: 产品与项目管理
系统 SHALL 提供产品（product）与项目（project）的管理能力：创建/编辑/停用产品（含名称与 kebab-case slug）、在产品下创建/编辑项目（含名称、slug、SVN 地址、可选凭据）；项目创建后 SHALL 落位到 `products/<product-slug>/<project-slug>/` 目录规范。

#### Scenario: 管理员创建项目
- **WHEN** 管理员填写项目名称 fgv100、选择产品 surveillance、填入 SVN 地址并提交
- **THEN** 系统创建 project 记录，工作目录路径解析为 `products/surveillance/fgv100/`

#### Scenario: slug 规范校验
- **WHEN** 提交的产品或项目 slug 不匹配 `^[a-z0-9]+(-[a-z0-9]+)*$`
- **THEN** 请求被拒绝并返回明确校验错误

### Requirement: 导入触发与同步状态监控
系统 SHALL 允许管理员对项目触发导入（首次 svn checkout）与手动同步（svn update），并 SHALL 展示每个项目的同步状态：当前 revision、最近同步时间、svn/索引进度、失败原因（来自 sync_events）。

#### Scenario: 页面触发导入
- **WHEN** 管理员在项目页点击"导入"
- **THEN** 系统入队 svn-sync 任务，任务完成后工作副本与项目索引建成，页面状态更新

#### Scenario: 同步失败可见
- **WHEN** 某项目 svn update 失败（网络/凭据）
- **THEN** 项目状态置为 error，失败详情写入 sync_events 并在管理端可见，重试按钮可用

```

## openspec/changes/web-kb-platform-foundation/specs/kb-auth-credentials/spec.md

- Source: openspec/changes/web-kb-platform-foundation/specs/kb-auth-credentials/spec.md
- Lines: 1-45
- SHA256: 7e8c8eba5d96661370a22221e245d2eb259b6ba1b394cfb8afb7d4ea661b786a

```md
## ADDED Requirements

### Requirement: 用户与两级角色
系统 SHALL 支持用户名密码登录（bcrypt 存储、httpOnly session cookie），角色分为 admin 与 user 两级；管理端接口（产品/项目/用户/渠道配置）SHALL 仅对 admin 开放，用户侧接口（只读检索等）对登录用户开放。预留 LDAP 对接接口位。

#### Scenario: 管理接口权限
- **WHEN** user 角色调用项目管理接口
- **THEN** 返回 403，不产生任何副作用

#### Scenario: 未登录访问
- **WHEN** 未携带有效 session 访问任何业务接口
- **THEN** 返回 401 并引导登录

### Requirement: SVN 凭据安全存储
项目 SVN 凭据 SHALL 以 AES-256-GCM 加密存储于数据库，主密钥从环境变量注入（不进库、不进代码仓库）；解密仅发生在 worker 执行 svn 命令时；任何 API 响应 SHALL 以掩码（***）返回凭据，每次解密使用 SHALL 记入 sync_events 审计。

#### Scenario: 凭据写入与回读
- **WHEN** 管理员保存项目 SVN 用户名/密码
- **THEN** 数据库中密文存储；后续 API 查询该项目仅返回掩码与"已配置"状态

#### Scenario: 主密钥缺失
- **WHEN** 服务启动时未配置主密钥环境变量且存在加密凭据
- **THEN** 启动失败并给出明确配置指引，不得以空密钥降级运行

### Requirement: 多项目独立凭据与证书
SVN 凭据 SHALL 按项目独立配置（支持不同项目使用不同账号/密码/证书）；凭据组成 SHALL 包含用户名、密码与可选证书（自签 CA 证书或客户端证书），证书文件 SHALL 加密存储且不落明文磁盘；worker 执行 svn 命令时按项目解密组装参数（--username/--password/--config-option 或证书选项）。

#### Scenario: 不同项目不同账号
- **WHEN** 项目 A 与项目 B 分别配置了各自的 SVN 账号
- **THEN** 两项目同步互不串扰，各自使用自己的凭据

#### Scenario: 证书参与认证
- **WHEN** 某项目的 SVN 服务器需要客户端证书或自签 CA
- **THEN** 该项目配置证书后同步成功；未配置时同步失败并提示证书缺失

### Requirement: 创建项目时采集凭据
管理端创建项目流程（录入 SVN 地址的同一表单/向导）SHALL 提供可选的凭据与证书录入：用户名/密码/证书上传（或留空表示匿名只读）；已创建项目 SHALL 支持后续补填或更换凭据。

#### Scenario: 创建时录入
- **WHEN** 管理员创建项目并填写 SVN 地址的同时提交账号与证书
- **THEN** 项目创建成功且凭据立即加密生效，首次导入即使用

#### Scenario: 事后补填
- **WHEN** 匿名项目改为需要认证
- **THEN** 管理员在项目设置中补填凭据后，下一次同步使用新凭据

```

## openspec/changes/web-kb-platform-foundation/specs/kb-sync-pipeline/spec.md

- Source: openspec/changes/web-kb-platform-foundation/specs/kb-sync-pipeline/spec.md
- Lines: 1-30
- SHA256: 87bed71a97ee80326b653f3ce1873e84f0f2ca44419a3180459fb007fbf5941b

```md
## ADDED Requirements

### Requirement: SVN 同步任务化
svn checkout / svn update SHALL 作为 BullMQ 任务在 worker 中执行（与 API 进程隔离）；同一项目的同步任务 SHALL 以项目为粒度加锁（jobId = project id），防止并发执行；任务失败 SHALL 按退避策略重试至多 3 次，仍失败则项目状态置 error 并告警管理员。

#### Scenario: 并发触发去重
- **WHEN** 同一项目在同步进行中再次被触发同步
- **THEN** 新任务被合并/跳过，不出现两个 svn 进程同时操作同一工作副本

#### Scenario: 失败重试与告警
- **WHEN** svn update 连续失败超过重试上限
- **THEN** 项目状态置 error、失败记录入 sync_events、管理员收到告警通知

### Requirement: 嵌入式索引
worker SHALL 通过 @colbymchenry/codegraph npm 库（CodeGraph.init/indexAll/watch）在项目目录内建立与维护索引，索引完成状态回写项目记录；索引失败 SHALL 不阻断 svn 数据同步（数据与索引状态解耦，索引可单独重建）。

#### Scenario: 导入即索引
- **WHEN** 首次 svn checkout 任务成功完成
- **THEN** worker 随即建立该项目 .codegraph 索引，项目记录的 index_status 更新为 ready

#### Scenario: 索引失败不阻断数据
- **WHEN** 索引构建抛错
- **THEN** svn 工作副本保持完好，index_status 置 error，管理端提供"重建索引"操作

### Requirement: 同步审计
所有 svn 与索引操作（含凭据解密使用）SHALL 写入 sync_events（kind: svn-update / index / notify，status，detail，时间戳），作为运维排障与告警的单一事实源。

#### Scenario: 审计可查
- **WHEN** 管理员查看某项目同步历史
- **THEN** sync_events 按时间倒序展示每次操作的类型、结果与详情

```
