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
