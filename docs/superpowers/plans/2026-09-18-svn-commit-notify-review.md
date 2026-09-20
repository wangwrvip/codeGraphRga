---
change: svn-commit-notify-review
design-doc: docs/superpowers/specs/2026-09-18-svn-commit-notify-review-design.md
base-ref: 632b932c2e35e934172bf435c6722012e5539482
archived-with: 2026-09-20-svn-commit-notify-review
---

# 提交监听 · 影响面通知 · 在线评审 · AI 初审（svn-commit-notify-review）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 在已归档的平台基座（change 1/2/3）之上交付"提交感知 → 影响面 → 通知 → 评审 → AI 初审 → 结果回流"的闭环：worker 侧新增 watch/impact/notify/review/ai-review 五类任务处理器与调度器，api 侧新增 hooks/impact/reviews/notifications/subscriptions/users 模块，web 侧新增评审两页、订阅设置页、通知中心，通知渠道支持企微自建应用/钉钉/邮件三实现 + 站内信永远兜底，AI 初审提供 llm-rag（默认）与 claude-headless（可选）双引擎且**永不改评审状态**。

**架构：** 游标（`projects.last_synced_rev`）是提交感知的唯一事实源——hook webhook 只写一个 Redis 唤醒键（幂等、无副作用），轮询定时任务读键后决定是否处理，漏由轮询兜底、重由游标去重。watch 任务复用 change 2 的 `SvnSyncProcessor`（svn update → 增量 codegraph index → commits upsert → 终态回写）跑完同步后，按游标区间从 commits 表取本批新增 revision，入队 impact；impact 以「变更后的 diff 行区间 → codegraph `nodes` 符号 → `codegraph impact` 调用方」三级降级算出影响面落 `commits.impact`，再分别入队 notify（聚合渲染 + 订阅过滤 + 静默判定 + 渠道投递，站内信永远写入）与 review（按 `review_routes` 优先级 glob 首个命中指派、建 delayed 超时 job、指派通知）；review 建完入队 ai-review，AI 只写 `review_comments(source='ai')`，状态机 `transition()` 是唯一出口且仅指派人/admin 可调用。渠道凭据与 hook token 沿用 AES-256-GCM 三元组，api 加密 / worker 解密，API 只回掩码。

**技术栈：** 沿用基座——pnpm 9.15 workspace、NestJS 10、TypeORM 0.3、BullMQ 5、Vue 3 + Element Plus + Vite、vitest 2（unplugin-swc）+ supertest、node `node:sqlite`（只读直读项目 `.codegraph/codegraph.db`）。**本 change 新增包仅 `packages/llm-client`（自研，无第三方依赖，用 node 22 内置 `fetch`）**；邮件渠道用 node 内置 `node:net` 手写最小 SMTP 客户端（不引入 nodemailer，避免新依赖与代理配置面）。

**Spec：**
- 设计文档（技术事实源，计划与它冲突时以它为准）：`docs/superpowers/specs/2026-09-18-svn-commit-notify-review-design.md`
- 任务边界：`openspec/changes/svn-commit-notify-review/tasks.md`（6 节 19 项）
- 上游方案：`openspec/changes/svn-commit-notify-review/proposal.md`、`design.md`
- Delta specs（验收来源）：`specs/commit-watch-notify/spec.md`、`specs/code-review-workflow/spec.md`、`specs/ai-reviewer/spec.md`
- 已归档基座：`openspec/changes/archive/2026-09-17-*`（change 1/2/3）

## 两处设计口径的裁决（已定，执行者不要摇摆）

1. **`codegraph affected` 不用**：设计文档 §2.1 写"命中的符号逐个取调用方（`getImpactRadius`/`affected`，经 `CodegraphQueryClient`）"。实测（见前置事实 7）`codegraph affected` 子命令的语义是「找受影响的**测试文件**」，不是影响半径；真正的"影响半径"是 `codegraph impact --json`，其 JSON 里的数组字段恰好叫 `affected`。本计划按**实测**执行：`CodegraphQueryClient` 新增 `impact(dir, symbol, { depth })` 映射 `codegraph impact --json -p <dir> -d <depth> -- <symbol>`，解析其 `affected[]`，丢弃与被查符号同名同文件同起始行的首项（那是符号自身），其余作为"调用方"落库。既有 `callers()/callees()` 原样保留不动。
2. **通知 ↔ 评审的编排顺序**：设计文档 §0 的流程图把"自动建评审"画在 notify 之后。本计划把 **impact 完成后并行入队 notify 与 review**（两者都晚于 impact、互不依赖、各占独立队列）。理由：设计 §7 明确"渠道失败不阻塞其他订阅者"，同一原则应延伸到"渠道故障不阻塞评审创建"；把 review 挂在 notify 之后会让一个 SMTP 故障连带拖垮评审闭环。语义上仍满足"新 revision 到达即建评审"（spec `code-review-workflow` 场景 1）。

## 全局约束（每个任务默认全部生效）

- **工作分支**：`main`。`.comet/current-change.json` selection = `classic` + `svn-commit-notify-review` + `main`；当前 Comet 阶段为 `build`（允许普通实现写入）。每个任务一次（或多次小）commit，逐任务可回滚。
- **提交信息**：conventional + 中文描述，末尾以 heredoc 追加 trailer：
  ```bash
  git commit -m "$(cat <<'EOF'
  feat(watch): xxx

  Co-Authored-By: Claude Code <noreply@anthropic.com>
  EOF
  )
  ```
  （下文每个 commit 步骤的 `-m` 均指含此 trailer 的完整消息。）
- **`products/` 只读铁律**：`products/<产品>/<项目>/` 是 GB 级 SVN 工作副本。平台对它的**唯一**写操作是 `svn update` / `svn cleanup`（由 `SvnClient.update` 发出）；watch 的"推进"只改数据库里的 `projects.last_synced_rev`，**不改工作副本内容**。评审与 AI 初审**不产生任何代码写操作**。测试夹具一律 `os.tmpdir()` + `KB_PRODUCTS_ROOT` 覆盖指向它；FGV100 只做真实运行与只读断言。
- **不改 change 1/2/3 既有资产（白名单，超出即违反回滚约束）**。允许的既有文件改动**只有**下面 12 处，且一律是"追加"，不得改既有函数体 / 签名 / 行为：
  1. `packages/shared/src/constants.ts` —— 追加队列名、默认值、枚举常量。
  2. `packages/shared/src/config.ts` —— `PlatformConfig` 追加新字段与 `loadPlatformConfig` 的读取行（既有字段不动）。
  3. `packages/shared/src/dto.ts` —— 追加新 job data 类型与 jobId 函数（既有 `SvnSyncJobData`/`syncJobId` 不动）。
  4. `packages/shared/src/index.ts` —— 追加 export 行。
  5. `packages/db/src/entities/index.ts` —— 追加新实体。
  6. `packages/db/src/data-source.ts` —— `migrations` 数组追加一条。
  7. `apps/worker/src/app.module.ts` —— `providers` 追加新服务。
  8. `apps/worker/src/sync/audit.ts` —— 仅把 `kind` 参数联合类型由 `'svn'|'index'|'cred'` 扩为再追加 `'watch'|'notify'|'review'|'ai'`，函数体一字不改。
  9. `apps/api/src/app.module.ts` —— `imports` 追加新模块。
  10. `apps/api/src/history/diff-parser.ts` —— 改为对 `@kb/shared` 的**纯 re-export**（理由见 T6：worker 与 api 必须共用同一个 diff 解析器，否则两份实现必然漂移；`apps/api/src/history/diff-parser.spec.ts` 8 个既有用例全绿即为"零行为变化"的证据）。
  11. `apps/api/src/projects/{dto.ts,projects.view.ts,projects.service.ts}` —— 追加项目新配置字段的入参校验 / 视图投影 / `update()` 的 SET 分支（既有分支不动）。
  12. `apps/web/src/{api.ts,routes.ts,App.vue}`、根 `vitest.config.ts`（追加 `@kb/llm-client` 别名）、`ops/docker-compose.yml`（api/worker 容器追加新 `KB_*` 环境透传）、`apps/{api,worker}/package.json`（追加 `@kb/llm-client` 依赖）。
  13. **`apps/worker/src/sync/svn-sync.processor.ts` 及其两处 spec 夹具（`svn-sync.processor.spec.ts`、`takeover.spec.ts`）（2026-09-18 追加白名单例外，经协调者裁定）** —— 仅在第④步 `svn log` 前加守卫（游标**已追平**则跳过；游标**越过**远端 youngest 则抛错，不得静默），不改其它任何逻辑；两处 spec 夹具仅补 `info` mock 的默认返回值（该文件新增了 `svn.info` 调用，不加则既有用例抛 TypeError），不得改弱或删除任何既有断言。理由：游标追平时 `fromRev = lastSyncedRev + 1` 会大于仓库全局 HEAD，`svn log -r N:HEAD` 报 `E160006: No such revision`（T5 实测），导致**轮询稳态每轮失败 → 项目被置 error 并每 tick 告警**，watch 功能整体不可用；该缺陷亦影响平台既有的「同步」按钮（项目路径即仓库 HEAD 时）。属既有缺陷、非本 change 引入，但本 change 的验收离不开它。

  **明确不改**：`apps/worker/src/sync/worker.service.ts`、`apps/api/src/queue/sync-queue.service.ts`、`apps/api/src/history/{history.service.ts,history.controller.ts,history.module.ts,lru-ttl-cache.ts,project-auth.ts,types.ts}`、`apps/api/src/{browse,search,auth,products}/*`、`packages/svn-client/*`、`packages/codegraph-client/src/{cli-client.ts,types.ts,index.ts}`。
- **不改既有迁移文件**：`packages/db/src/migrations/1760000000000-InitFoundation.ts`、`1760000000001-ProjectsSlugComposite.ts` 一字不动。本 change 只**新增** `packages/db/src/migrations/1760000000002-CommitNotifyReview.ts`（含完整 `down()`）。
- **凭据语义**：通知渠道配置与 hook token 都用 AES-256-GCM 三元组（复用 `createCredentialCipher`），**api 加密 / worker 解密**；API 响应只回 `{ kind, enabled, maskedHint, configured }`，绝不下发 `*_enc/*_iv/*_tag` 或明文。审计（`sync_events.detail`）一律不落明文。
- **静默与告警**：`level === 'alert'`（同步失败、引擎故障等）**不受静默时段限制**；`level === 'info'`（新提交批次）在静默期内只写站内信不推送。
- **站内信不是"渠道之一"**：它是**永远写入的落点**。用户未配地址 / 项目未配渠道 / 渠道投递失败，站内信都必须写入。
- **AI 无状态变更权**：AI 写入评论不调用 `transition()`；`reviews.ai_state` 与 `reviews.status` 相互独立。用集成用例断言"AI 初审完成后 `status` 仍为 `pending`"。
- **钳位与阈值（写死，勿自造）**：watch 间隔默认 60s（项目级可配，下限 10s）；单轮扫描项目上限默认 50；唤醒扫描 tick 默认 10s；聚合消息内 revision 上限默认 20（超出折叠为"…另有 N 个提交"）；评审超时默认 24h；渠道投递重试 3 次（500ms 指数退避）后降级站内信；hook token 缺失 → 404；AI context 预算 8k / diff 预算 4k；`maxTokens` 默认 ≥1024 且调用方输出预算按 **~4×** 放大。
- **LLM 实测约束（照抄设计 §5.1，不得改写）**：OpenAI 兼容根 = `{KB_LLM_BASE_URL}/v1`（裸 base 下 `/models` 是 404）；**每个请求必须带 `x-opencode-session: <UUID>` 头**，否则 400 `MissingSessionID`；`deepseek-v4.1-flash` 是推理模型，SSE 先发 `reasoning_content` 再发 `content`，适配层**只把 `content` 当答案**；`max_tokens=20` 时 reasoning 吃满、content 为空，`max_tokens=300` 时 reasoning 164 字 / content 44 字 → 默认 `maxTokens` 不低于 1024，调用方传入的输出预算按 ~4× 放大后再下发。端点必须是配置项（`KB_LLM_BASE_URL/API_KEY/MODEL` 经 `loadPlatformConfig` 读取）。
- **环境**：dev PG `127.0.0.1:5433`（库 `kb`，集成库 `kb_test`）、Redis `127.0.0.1:6379`、api `KB_API_PORT=3100`、web dev `:5173`、node v22.23.2、`svnadmin` 已装（`/usr/bin/svnadmin`）、`.npmrc` 已配代理 `http://192.168.50.32:7890`。集成测试串行：`KB_IT=1 pnpm test:int`（已含 `--no-file-parallelism`，共用 `kb_test`，勿改）。
- **测试分级**：单测 = `pnpm vitest run <文件>` 或全量 `pnpm test:unit`；集成 = `KB_IT=1 pnpm vitest run <file>.int.spec.ts --no-file-parallelism`；E2E = 手工脚本 + 记录到 `docs/kb-platform/`。
- **语言**：代码注释、文档、提交信息、测试名、错误消息全部中文。

## 前置事实（执行者必读——全部为本机实测，勿凭想象改写）

1. **仓库现状**：已在 `main`，HEAD = `632b932c2e35e934172bf435c6722012e5539482`；平台源码（`apps/{api,worker,web}/src`、`packages/*/src`）全部在库（`git ls-files` 已确认）。`products/surveillance/{fgv100,kb-broken}` 存在。
2. **迁移与表现状**：现有 2 个迁移文件；dev 库 `kb` 中 7 张表（`users/products/projects/sync_events/commits/sessions/migrations`）。本 change 需要的 `reviews`/`review_comments`/`review_routes`/`subscriptions`/`user_notify_prefs`/`notification_channels`/`notifications` **全部不存在**，必须新建。
3. **`projects.last_synced_rev` 已存在**（change 2 已建列，`ProjectEntity.lastSyncedRev`），本 change 只需新增其余列。
4. **`commits.impact jsonb` 已存在**（`commit.entity.ts` 第 13 行注释"change 4 填充"）——本 change 直接写它，**不加列、不改 commits 表**。
5. **`SvnSyncProcessor.process(job)` 的 Job 依赖面（源码实测）**：只读 `job.data.projectId`、`job.data.mode`、`String(job.id)`，其余全用 `ds`/`svn`/`codegraph` 实例字段。因此 watch 任务可以构造 `{ data: { projectId, mode: 'auto' }, id: 'watch:<pid>' } as unknown as Job<SvnSyncJobData>` **直接调用它**，无需改 change 2 代码。**这是本计划的硬性耦合点**：若将来有人扩展该 processor 对 Job 的依赖，T5 会静默失效——T5 里要写一条单测把这个契约钉住（断言只传这三个字段即可跑通）。
6. **svn 客户端能力（源码实测）**：`SvnClient.log(url, { fromRev }, auth)` 已是 `-r {from}:HEAD` 语义；`log(url, { limit: 1 })` 取**路径级**最新版本（history 用它、**不要**用 `info().revision`——那是仓库全局 HEAD，真实 FGV100 上会恒滞后）；`diff(url, from, to, auth)` 返回 stdout；`update(dir, auth)`。`SvnAuth = { username?, password?, certPem? }`。
7. **`codegraph impact --json` 实测可用**（2026-09-18 在 FGV100 上实跑，`codegraph impact --json -p products/surveillance/fgv100 -d 2 picStore_DISK`）：输出
   ```json
   { "symbol": "picStore_DISK", "depth": 2, "nodeCount": 10, "edgeCount": 9,
     "affected": [ { "name": "picStore_DISK", "kind": "function", "filePath": "libStore/StorePicMgr.c", "startLine": 513 }, … ] }
   ```
   `affected[0]` 就是被查询符号自身。`codegraph affected` 是"找受影响的测试文件"，**不用**（见"口径裁决 1"）。
8. **codegraph 项目库 schema 与行区间匹配实测**：`<workdir>/.codegraph/codegraph.db` 的 `nodes` 表列 = `(id TEXT PK, kind, name, qualified_name, file_path, language, start_line, end_line, start_column, end_column, docstring, signature, visibility, is_exported, is_async, is_static, is_abstract, decorators, type_parameters, return_type, updated_at)`。**实测**：`SELECT … WHERE file_path = 'libStore/StorePicMgr.c' AND start_line <= 520 AND end_line >= 515` 命中 **2** 条——`picStore_DISK(function, 513-577)` 与 `StorePicMgr.c(kind='file', 1-846)`。**结论：行区间匹配必须加 `AND kind <> 'file'`**，否则任何区间都会命中"整文件节点"，文件级降级永远不触发（本仓 `codegraph` 的索引器确实为每个文件建一个 `kind='file'` 节点）。FGV100 `nodes` 总数 62,483；`file_path` 是项目相对 POSIX 路径（`libStore/StorePicMgr.c`）。
9. **node:sqlite 实测可用**：node v22.23.2 下 `new (require('node:sqlite').DatabaseSync)(path, { readOnly: true })` 直接可用（仅 `ExperimentalWarning`，可忽略；**不加** `--experimental-sqlite`）。api 侧已有同款用法（change 3 的 FTS5）。
10. **集成测试模板（照抄骨架，勿重造）**：`apps/worker/test/sync-pipeline.int.spec.ts`（`svnadmin create` + `file://` 协议 + `svn import/checkout/commit` + `KB_PG_DB='kb_test'` + `KB_PRODUCTS_ROOT=tmpdir` + `runMigrations`）、`apps/api/test/history-commits.int.spec.ts`（`NestFactory.create(AppModule)` + `supertest` + cookie 登录 + `PgSessionStore` + 第二个仓库构造"全局 HEAD 前进但项目路径未变"场景）。所有集成文件都 `describe.skipIf(!RUN)`（`RUN = process.env.KB_IT === '1'`），文件名 `*.int.spec.ts`。
11. **全局守卫**：`SessionsGuard`（未登录 401）+ `RolesGuard`（`@Roles('admin')` 才校验 403）。**新控制器不加 `@Public()`/`@Roles()` 即"登录可读"**。hook 端点必须 `@Public()`（svn post-commit hook 无 cookie），且**自己**做 token 校验。
12. **dev 库业务现状**（2026-09-18 实测）：`products` 4 条（surveillance/router/industrial-pc/mcu）；`projects`：`id=3 slug=fgv100`（ready/ready）、`id=4 slug=kb-broken`；`commits` 两项目各 76 条、`max(revision)=4156`。
13. **LLM 环境已配**：根 `.env` 有 `KB_LLM_BASE_URL=https://opencode.ai/zen/go`、`KB_LLM_API_KEY=sk-…`、`KB_LLM_MODEL=deepseek-v4.1-flash`（端点当前是公网服务，设计 §10 记为已知并已获用户知情同意；实现上必须完全可配置）。`.env` 不入库（`.gitignore` 已含）。
14. **`ops/docker-compose.yml` 显式列举 api/worker 的 `KB_*` 环境**（第 39-51 行）——新增的 `KB_*` 必须同步追加，否则 full profile 下容器内读不到。
15. **既有项目配置入口**：`PATCH /admin/projects/:id`（`UpdateProjectDto` 目前只有 `name`/`svnUrl`/`credentials`），`toProjectView` 是"凭据不出 API"的收口——新增项目配置字段必须同时改 dto/view/service 三处（白名单 11）。

---

## 执行顺序总览（22 个计划任务 ↔ tasks.md 19 项）

```
T1  环境基线确认 + shared 配置/常量/队列契约（config·constants·dto）
T2  迁移 1760000000002 + 全部新实体（projects 扩列 + 7 张新表）        (4.1 主体)
T3  游标推进纯函数 + watch 调度器（repeatable / 重建 / 上限 / 重入守卫） (1.1)
T4  hook webhook 端点（唤醒键 + token 定时安全比较 + 幂等）             (1.2)
T5  watch 链路串联（复用 SvnSyncProcessor + 批次发现 + 终态告警）        (1.3)
T6  impact 任务：行区间→符号→调用方 + 三级降级 + 落 commits.impact       (2.1)
T7  impact 查询 API + ImpactPanel.vue                                 (2.2)
T8  渠道抽象 + 企微/钉钉/邮件三实现 + 凭据加密 + 站内信写入面             (3.1)
T9  聚合渲染 renderBatch + glob 匹配器 + 静默 isQuietAt + 订阅过滤       (3.2 前半)
T10 notify 任务编排 + 订阅/偏好 API                                    (3.2 后半)
T11 packages/llm-client LLM 适配层 + LLM commit 摘要（失败降级）         (3.3)
T12 评审状态机 transition + 权限矩阵                                   (4.2 前半)
T13 自动建评审 + 路由规则引擎 + 超时提醒 delayed job + 结果回流          (4.4)
T14 行级评论 API（含 source=ai 共用写入面）                             (4.3 前半)
T15 web 评审列表页 + 评审详情页（DiffViewer + 行级评论 + 权限显隐）       (4.2 后半, 4.3 后半, 4.5)
T16 web 订阅设置页 + 通知中心（含站内信读取/已读 API）                    (4.5 后半)
T17 AIReviewer 抽象 + llm-rag 实现（预算裁剪 + JSON 解析重试降级）        (5.1)
T18 claude-headless 实现 + 健康检查 + 自动回退告警                       (5.2)
T19 AI 意见落库 + ai-review 任务编排 + AI 无状态变更权断言                (5.3)
T20 集成测试：svnadmin 临时仓库全闭环（hook+轮询两路 → 一条通知 → 评审闭环）(6.1)
T21 FGV100 真实提交全闭环实测（两引擎各一次）                            (6.2)
T22 项目级配置 API（范围扩展，经用户确认追加）                              (7.1)
T23 文档收尾（评审指南 / 通知配置手册 / AI 引擎与边界）+ tasks.md 全量勾选 (6.3)
```

| tasks.md | 计划任务 | 勾选时点 |
|---|---|---|
| 1.1 | T3、T5 | T5 |
| 1.2 | T4 | T4 |
| 1.3 | T5 | T5 |
| 2.1 | T6 | T6 |
| 2.2 | T7 | T7 |
| 3.1 | T8 | T8 |
| 3.2 | T9、T10 | T10 |
| 3.3 | T11 | T11 |
| 4.1 | T2 | T2 |
| 4.2 | T12、T13、T14、T15 | T15 |
| 4.3 | T14、T15 | T15 |
| 4.4 | T13 | T13 |
| 4.5 | T15、T16 | T16 |
| 5.1 | T17 | T17 |
| 5.2 | T18 | T18 |
| 5.3 | T19 | T19 |
| 6.1 | T20 | T20 |
| 6.2 | T21 | T21 |
| 6.3 | T23 | T23 |
| 7.1 | T22 | T22 |

> 约定：每个任务的**最后一步**都是「勾选 tasks.md 中本任务完成的条目，并与本任务的代码一起提交」。tools/hook 处于 `build` 阶段，普通写入被允许。

---

### Task 1: 环境基线确认 + shared 配置/常量/队列契约

**Files:**
- Modify: `packages/shared/src/constants.ts`、`packages/shared/src/config.ts`、`packages/shared/src/dto.ts`
- Test: `packages/shared/src/config.spec.ts`（新建）

**Interfaces:**
- Consumes: 无（本任务是全 change 的词汇表起点）
- Produces:
  ```ts
  // constants.ts 追加
  export const QUEUE_WATCH = 'svn-watch';
  export const QUEUE_IMPACT = 'commit-impact';
  export const QUEUE_NOTIFY = 'commit-notify';
  export const QUEUE_REVIEW = 'commit-review';
  export const QUEUE_AI_REVIEW = 'ai-review';
  export const QUEUE_REVIEW_TIMEOUT = 'review-timeout';

  export const WATCH_DEFAULT_INTERVAL_SEC = 60;
  export const WATCH_MIN_INTERVAL_SEC = 10;
  export const WATCH_MAX_PROJECTS_PER_TICK = 50;
  export const WATCH_WAKE_TICK_SEC = 10;
  export const HOOK_WAKE_KEY_PREFIX = 'kb:hook:wake:';
  export const HOOK_WAKE_TTL_SEC = 3600;
  export const NOTIFY_MAX_REVS_PER_MESSAGE = 20;
  export const NOTIFY_CHANNEL_RETRY = 3;
  export const NOTIFY_RETRY_BACKOFF_MS = 500;
  export const REVIEW_DEFAULT_TIMEOUT_HOURS = 24;
  export const REVIEW_JOB_ATTEMPTS = 3;
  export const AI_CONTEXT_DEFAULT_BUDGET = 8192;
  export const AI_DIFF_DEFAULT_BUDGET = 4096;
  export const LLM_DEFAULT_MAX_TOKENS = 1024;
  export const LLM_BUDGET_MULTIPLIER = 4;
  export const LLM_REQUEST_TIMEOUT_MS = 120_000;

  export const IMPACT_LEVELS = ['symbol', 'file', 'unavailable'] as const;
  export type ImpactLevel = (typeof IMPACT_LEVELS)[number];
  export const REVIEW_STATUS = ['pending', 'reviewing', 'approved', 'rejected'] as const;
  export type ReviewStatus = (typeof REVIEW_STATUS)[number];
  export const AI_STATES = ['pending', 'done', 'unavailable'] as const;
  export type AiState = (typeof AI_STATES)[number];
  export const COMMENT_SOURCES = ['human', 'ai'] as const;
  export type CommentSource = (typeof COMMENT_SOURCES)[number];
  export const CHANNEL_KINDS = ['wecom', 'dingtalk', 'email'] as const;
  export type ChannelKind = (typeof CHANNEL_KINDS)[number];
  export const NOTIFY_LEVELS = ['info', 'alert'] as const;
  export type NotifyLevel = (typeof NOTIFY_LEVELS)[number];
  export const AI_ENGINES = ['llm-rag', 'claude-headless'] as const;
  export type AiEngine = (typeof AI_ENGINES)[number];
  export const FINDING_SEVERITIES = ['info', 'warn', 'error'] as const;
  export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

  // config.ts：PlatformConfig 追加
  //   watch:   { defaultIntervalSec: number; maxProjectsPerTick: number; wakeTickSec: number }
  //   notify:  { maxRevsPerMessage: number }
  //   review:  { defaultTimeoutHours: number }
  //   ai:      { contextBudget: number; diffBudget: number }
  //   llm:     { baseUrl?: string; apiKey?: string; model?: string; maxTokens: number }
  //   claude:  { proxy?: string; binary: string }
  //   webBaseUrl?: string            // 通知里的绝对链接前缀；未配置 → 用相对链接
  // 环境变量：KB_WATCH_INTERVAL_SEC / KB_WATCH_MAX_PROJECTS_PER_TICK / KB_WATCH_WAKE_TICK_SEC /
  //   KB_NOTIFY_MAX_REVS_PER_MESSAGE / KB_REVIEW_TIMEOUT_HOURS /
  //   KB_AI_CONTEXT_BUDGET / KB_AI_DIFF_BUDGET / KB_LLM_MAX_TOKENS /
  //   KB_CLAUDE_HEADLESS_PROXY / KB_CLAUDE_BINARY / KB_WEB_BASE_URL

  // dto.ts 追加
  export interface WatchJobData { projectId: number }
  export interface WatchScanJobData { }   // 空对象：唤醒扫描无参数
  export interface ImpactJobData { projectId: number; revisions: number[]; batchId: string }
  export interface NotifyJobData { projectId: number; revisions: number[]; batchId: string }
  export interface ReviewJobData { projectId: number; revisions: number[]; batchId: string }
  export interface AiReviewJobData { reviewId: number }
  export interface ReviewTimeoutJobData { reviewId: number; escalate: boolean }
  export function watchJobId(projectId: number): string            // `watch:{projectId}`
  export function watchNowJobId(projectId: number): string         // `watch-now:{projectId}`
  export function watchScanJobId(): string                         // `watch-scan`
  export function impactJobId(projectId: number, batchId: string): string   // `impact:{projectId}:{batchId}`
  export function notifyJobId(projectId: number, batchId: string): string   // `notify:{projectId}:{batchId}`
  export function reviewJobId(projectId: number, batchId: string): string   // `review:{projectId}:{batchId}`
  export function aiReviewJobId(reviewId: number): string          // `ai-review:{reviewId}`
  export function reviewTimeoutJobId(reviewId: number): string     // `review-timeout:{reviewId}`
  ```

- [x] **Step 1: 确认环境基线（本仓第一个动作，先跑基线再动代码）**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
git status --porcelain          # 预期：只有 openspec/.comet 下的 change 状态文件（Comet 维护）
docker compose --env-file .env -f ops/docker-compose.yml up -d postgres redis
PGPASSWORD=kb_dev_password psql -h 127.0.0.1 -p 5433 -U kb -d kb -c '\dt'      # 预期 7 张表
PGPASSWORD=kb_dev_password psql -h 127.0.0.1 -p 5433 -U kb -d kb -c 'CREATE DATABASE kb_test'  # 已存在会报错，可忽略
pnpm install && pnpm -r build
pnpm test:unit                 # 预期：基座单测全绿（记录条数作为本 change 的回归基线）
```

预期：`pnpm -r build` 无错误；`pnpm test:unit` 全绿。把单测通过数记进 T22 的收尾报告。

- [x] **Step 2: 写失败单测（`packages/shared/src/config.spec.ts`）**

用例清单（每条都要真实断言，不要 `expect(true)`）：

1. `默认值：未设任何 KB_* 时 watch 间隔 60s、单轮上限 50、唤醒 tick 10s、聚合上限 20、评审超时 24h、AI 预算 8192/4096、LLM maxTokens 1024`
   —— 断言 `loadPlatformConfig(tmp)` 返回的 `watch.defaultIntervalSec === 60` 等全部默认值。
   注意 `loadPlatformConfig` 会调 `loadRepoEnv(cwd)` 读 `.env`——用例里先 `delete process.env.KB_WATCH_INTERVAL_SEC` 等目标变量（并保存/恢复原值），并把 cwd 指到 `os.tmpdir()` 下的空目录，避免读到仓库根 `.env`。
2. `环境变量覆盖：KB_WATCH_INTERVAL_SEC=5 时读到 5（不在此处钳位，钳位在调度器 T3）`
3. `LLM 三元组：KB_LLM_BASE_URL/API_KEY/MODEL 读入 llm.*；未配时为 undefined`
4. `KB_WEB_BASE_URL 未配时 webBaseUrl 为 undefined；配了则去掉尾部斜杠`
5. `jobId 契约：watchJobId(7)==='watch:7'、watchNowJobId(7)==='watch-now:7'、impactJobId(7,'b1')==='impact:7:b1'、reviewTimeoutJobId(9)==='review-timeout:9'、aiReviewJobId(9)==='ai-review:9'、watchScanJobId()==='watch-scan'`

- [x] **Step 3: 跑单测确认失败**

Run: `pnpm vitest run packages/shared/src/config.spec.ts`
Expected: FAIL——`config.watch` 为 `undefined`（TypeError）或 jobId 函数未定义。

- [x] **Step 4: 实现**

按上面 `Produces` 的逐项清单，往 `constants.ts`、`config.ts`、`dto.ts` 追加。`config.ts` 的读取行加在既有字段之后；`webBaseUrl` 读取时 `process.env.KB_WEB_BASE_URL?.replace(/\/+$/, '')`。不新建文件、不动既有字段与 `defaultProductsRoot`。

- [x] **Step 5: 跑单测确认通过**

Run: `pnpm vitest run packages/shared/src/config.spec.ts && pnpm test:unit`
Expected: 新用例全绿，且既有单测数量与 Step 1 基线一致（无回归）。

- [x] **Step 6: 同步容器环境透传与仓库根 `.env`**

`ops/docker-compose.yml` 的 api 与 worker 两个服务的 `environment:` 段追加（照抄既有写法，`${VAR:-默认}`）：
`KB_WATCH_INTERVAL_SEC`、`KB_WATCH_MAX_PROJECTS_PER_TICK`、`KB_WATCH_WAKE_TICK_SEC`、`KB_NOTIFY_MAX_REVS_PER_MESSAGE`、`KB_REVIEW_TIMEOUT_HOURS`、`KB_AI_CONTEXT_BUDGET`、`KB_AI_DIFF_BUDGET`、`KB_LLM_MAX_TOKENS`、`KB_CLAUDE_HEADLESS_PROXY`、`KB_CLAUDE_BINARY`、`KB_WEB_BASE_URL`、`KB_LLM_BASE_URL`、`KB_LLM_API_KEY`、`KB_LLM_MODEL`。
另在**本地 `.env`**（不入库）追加同名变量注释块，`KB_WEB_BASE_URL=http://127.0.0.1:5173` 供 dev 手测。

- [x] **Step 7: 提交**（Task 1：由协调者验收后勾选并提交）

```bash
git add packages/shared/src/constants.ts packages/shared/src/config.ts packages/shared/src/dto.ts \
        packages/shared/src/config.spec.ts ops/docker-compose.yml
git commit -m "$(cat <<'EOF'
feat(shared): 追加 watch/notify/review/ai 的配置项、常量与队列 job 契约

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: 迁移 1760000000002 + 全部新实体

**Files:**
- Create: `packages/db/src/migrations/1760000000002-CommitNotifyReview.ts`
- Create: `packages/db/src/entities/{notification-channel.entity.ts,notification.entity.ts,subscription.entity.ts,user-notify-pref.entity.ts,review.entity.ts,review-comment.entity.ts,review-route.entity.ts}`
- Modify: `packages/db/src/entities/project.entity.ts`（追加新列映射）、`packages/db/src/entities/index.ts`、`packages/db/src/data-source.ts`
- Test: `packages/db/test/migrate-commit-notify.int.spec.ts`（新建；集成，需 `KB_IT=1`）

**Interfaces:**
- Consumes: T1 的枚举常量与类型
- Produces:
  ```ts
  // ProjectEntity 追加列（snake_case 列名 / camelCase 属性）
  watchIntervalSec: number | null;            // watch_interval_sec INTEGER
  hookTokenEnc/hookTokenIv/hookTokenTag: string | null;  // hook_token_enc/_iv/_tag
  hookTokenMasked: string | null;             // hook_token_masked VARCHAR(80)
  quietHours: { from: string; to: string; tz: string } | null;   // quiet_hours JSONB
  autoReview: boolean;                        // auto_review BOOLEAN NOT NULL DEFAULT false
  defaultReviewerIds: number[] | null;        // default_reviewer_ids INTEGER[]
  reviewTimeoutHours: number | null;          // review_timeout_hours INTEGER
  reviewEscalateHours: number | null;         // review_escalate_hours INTEGER
  aiReviewEnabled: boolean;                   // ai_review_enabled BOOLEAN NOT NULL DEFAULT false
  aiEngine: AiEngine;                         // ai_engine VARCHAR(32) NOT NULL DEFAULT 'llm-rag'
  llmSummaryEnabled: boolean;                 // llm_summary_enabled BOOLEAN NOT NULL DEFAULT false

  export class NotificationChannelEntity { id; projectId; kind; configEnc; configIv; configTag; maskedHint; enabled; createdAt; updatedAt }
  export class NotificationEntity { id; userId; projectId: number | null; title; body; link: string | null; level; readAt: Date | null; createdAt }
  export class SubscriptionEntity { id; userId; projectId; pathPattern: string; createdAt }   // pathPattern '' = 整个项目
  export class UserNotifyPrefEntity { id; userId; kind; address; createdAt; updatedAt }
  export class ReviewEntity { id; projectId; revision; status; assigneeIds: number[]; defaultReviewerIds: number[] | null; createdAt; decidedAt: Date | null; decidedBy: number | null; aiState; aiEngine: string | null; aiError: string | null }
  export class ReviewCommentEntity { id; reviewId; path: string | null; line: number | null; body; authorId: number | null; source; engine: string | null; createdAt }
  export class ReviewRouteEntity { id; projectId; pattern; reviewerIds: number[]; priority: number; createdAt }
  ```
  DDL（迁移 `up()` 的完整内容，`down()` 为精确逆序）：
  ```sql
  ALTER TABLE projects
    ADD COLUMN watch_interval_sec INTEGER,
    ADD COLUMN hook_token_enc TEXT, ADD COLUMN hook_token_iv VARCHAR(24), ADD COLUMN hook_token_tag VARCHAR(32),
    ADD COLUMN hook_token_masked VARCHAR(80),
    ADD COLUMN quiet_hours JSONB,
    ADD COLUMN auto_review BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN default_reviewer_ids INTEGER[],
    ADD COLUMN review_timeout_hours INTEGER,
    ADD COLUMN review_escalate_hours INTEGER,
    ADD COLUMN ai_review_enabled BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN ai_engine VARCHAR(32) NOT NULL DEFAULT 'llm-rag',
    ADD COLUMN llm_summary_enabled BOOLEAN NOT NULL DEFAULT false;

  CREATE TABLE notification_channels (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind VARCHAR(16) NOT NULL,
    config_enc TEXT NOT NULL, config_iv VARCHAR(24) NOT NULL, config_tag VARCHAR(32) NOT NULL,
    masked_hint VARCHAR(200) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ux_notification_channels_project_kind UNIQUE (project_id, kind)
  );

  CREATE TABLE subscriptions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    path_pattern VARCHAR(512) NOT NULL DEFAULT '',   -- '' = 订阅整个项目（PG 中 NULL 不参与唯一约束，故用空串）
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ux_subscriptions_user_project_pattern UNIQUE (user_id, project_id, path_pattern)
  );

  CREATE TABLE user_notify_prefs (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind VARCHAR(16) NOT NULL,
    address VARCHAR(256) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ux_user_notify_prefs_user_kind UNIQUE (user_id, kind)
  );

  CREATE TABLE notifications (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    title VARCHAR(200) NOT NULL, body TEXT NOT NULL, link VARCHAR(512),
    level VARCHAR(16) NOT NULL DEFAULT 'info',
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX ix_notifications_user_created ON notifications (user_id, id DESC);

  CREATE TABLE reviews (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    assignee_ids INTEGER[] NOT NULL DEFAULT '{}',
    default_reviewer_ids INTEGER[],
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    decided_at TIMESTAMPTZ, decided_by INTEGER,
    ai_state VARCHAR(16) NOT NULL DEFAULT 'pending',
    ai_engine VARCHAR(32), ai_error TEXT,
    CONSTRAINT ux_reviews_project_revision UNIQUE (project_id, revision)
  );
  CREATE INDEX ix_reviews_status ON reviews (status, id DESC);

  CREATE TABLE review_comments (
    id SERIAL PRIMARY KEY,
    review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
    path VARCHAR(512), line INTEGER, body TEXT NOT NULL,
    author_id INTEGER, source VARCHAR(16) NOT NULL DEFAULT 'human', engine VARCHAR(32),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ck_review_comments_anchor CHECK ((path IS NULL) = (line IS NULL)),
    CONSTRAINT ck_review_comments_source CHECK ((source = 'ai') = (author_id IS NULL))
  );
  CREATE INDEX ix_review_comments_review ON review_comments (review_id, id);

  CREATE TABLE review_routes (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    pattern VARCHAR(512) NOT NULL, reviewer_ids INTEGER[] NOT NULL DEFAULT '{}',
    priority INTEGER NOT NULL DEFAULT 100,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX ix_review_routes_project_priority ON review_routes (project_id, priority, id);
  ```

- [x] **Step 1: 写失败测试（`packages/db/test/migrate-commit-notify.int.spec.ts`）**

照抄 `packages/db/test/migrate.int.spec.ts` 的骨架（`describe.skipIf(!RUN)`、`createDataSource(cfg.pg, { database: 'kb_test' })`）。用例：
1. `up() 后 7 张新表与 projects 的 12 个新列都存在`——查 `information_schema.tables` / `information_schema.columns` 断言集合。
2. `reviews 唯一约束 (project_id, revision) 生效`——插两条同 (project,rev) → 第二条抛 duplicate key。
3. `review_comments 的两条 CHECK 生效`——① 只给 path 不给 line → 抛；② `source='ai'` 且 `author_id` 非空 → 抛；③ `source='human'` 且 `author_id` 为空 → 抛；④ 合法 AI 评论（path/line 都空 + author_id 空 + source='ai'）→ 成功。
4. `subscriptions 唯一约束容忍 path_pattern=''`——同 (user,project,'') 插两次 → 第二次抛。
5. `projects 新列默认值正确`——新插一行项目，`auto_review=false`、`ai_review_enabled=false`、`ai_engine='llm-rag'`、`llm_summary_enabled=false`。
6. `down() 可完整回滚`——`down()` 后新表与 projects 新列全部消失（在**同一测试库**里最后跑，且用 `up()` 恢复，避免影响其它集成套件）。
7. `up() 幂等可重跑`——`migrations` 表记录的迁移名与实际文件一致（`runMigrations` 第二次是 no-op）。

- [x] **Step 2: 跑测试确认失败**

Run: `KB_IT=1 pnpm vitest run packages/db/test/migrate-commit-notify.int.spec.ts --no-file-parallelism`
Expected: FAIL——`relation "reviews" does not exist`。

- [x] **Step 3: 实现迁移与实体**

- 新建 `1760000000002-CommitNotifyReview.ts`：`export class CommitNotifyReview1760000000002 implements MigrationInterface`，`up()`/`down()` 按上面 SQL；`down()` 顺序：先 `ALTER TABLE projects DROP COLUMN` 12 列，再倒序 `DROP TABLE`（review_routes → review_comments → reviews → notifications → user_notify_prefs → subscriptions → notification_channels）。
- 新建 7 个实体文件（TypeORM 装饰器，`@Entity('<表名>')`，列名 `name:` 显式写 snake_case，与既有实体风格一致）。`reviews.assigneeIds` 用 `@Column({ name: 'assignee_ids', type: 'int', array: true })`。
- `ProjectEntity` 追加 `Produces` 里列出的 12 个属性与装饰器（放在既有 `errorMsg` 之后、`createdAt` 之前）。
- `entities/index.ts`：`entities` 数组与具名导出各追加 7 项。
- `data-source.ts`：`import` 新迁移类，`migrations = [既有两项, CommitNotifyReview1760000000002]`（**追加在末尾**，顺序不可前插）。

- [x] **Step 4: 跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run packages/db/test/migrate-commit-notify.int.spec.ts --no-file-parallelism && KB_IT=1 pnpm vitest run packages/db/test/migrate.int.spec.ts --no-file-parallelism`
Expected: 两个文件全绿（后者证明既有迁移未被破坏）。

- [x] **Step 5: 对 dev 库执行迁移**

```bash
pnpm migrate
PGPASSWORD=kb_dev_password psql -h 127.0.0.1 -p 5433 -U kb -d kb -c '\dt'   # 预期 14 张表
```

- [x] **Step 6: 勾选并提交**（Task 2：由协调者验收后勾选并提交）

```bash
# 勾选 tasks.md 4.1 中"数据模型"部分（该条在本任务完成前半，T14 补齐评论 API 后整条才算完；
# 本步先在 tasks.md 4.1 行尾追加 `（数据模型部分已完成，API 见 4.3）`，不整条勾选）
git add packages/db/src packages/db/test ops/docker-compose.yml
git commit -m "$(cat <<'EOF'
feat(db): 新增迁移 1760000000002 与评审/通知/订阅七张表及项目配置列

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: 游标推进纯函数 + watch 调度器

**Files:**
- Create: `apps/worker/src/watch/cursor.ts`（纯函数）、`apps/worker/src/watch/watch-scheduler.service.ts`
- Test: `apps/worker/src/watch/cursor.spec.ts`、`apps/worker/src/watch/watch-scheduler.spec.ts`（单测，mock `Queue`，照抄 `apps/api/src/queue/jobid.spec.ts` 的 `vi.mock('bullmq', …)` 模式）

**Interfaces:**
- Consumes: T1 的常量/配置；T2 的 `ProjectEntity`
- Produces:
  ```ts
  // cursor.ts（纯函数，无 IO）
  export interface LogEntryLike { revision: number }
  /** 游标推进：返回新的 last_synced_rev；无新记录时原样返回（幂等核心） */
  export function advanceCursor(lastSyncedRev: number | null, entries: LogEntryLike[]): number
  /** 单轮应扫描的项目数上限（按 id 稳定排序后截断，避免每次扫到不同子集） */
  export function limitProjects<T extends { id: number }>(projects: T[], max: number): T[]
  /** 有效轮询间隔：项目级优先，钳位到 [WATCH_MIN_INTERVAL_SEC, 86400] */
  export function effectiveIntervalSec(projectSec: number | null | undefined): number

  // watch-scheduler.service.ts
  export class WatchSchedulerService implements OnModuleInit, OnModuleDestroy {
    constructor(ds: DataSource, queue: Queue<WatchJobData | WatchScanJobData>, cfg: PlatformConfig)
    onModuleInit(): Promise<void>
    /** 全量对账：为每个项目建/更新 repeatable job，删除多余项；间隔变更即 remove 后重建 */
    syncSchedules(): Promise<void>
    /** 单项目重建（管理端改间隔后由 T? 的 admin 端点调用；本任务先提供并在 syncSchedules 内复用） */
    syncProjectSchedule(projectId: number): Promise<void>
    onModuleDestroy(): Promise<void>
  }
  ```

- [x] **Step 1: 写失败单测**

`cursor.spec.ts` 用例：
1. `advanceCursor(null, []) === 0`（空仓库空跑不推进）
2. `advanceCursor(4156, [{revision:4157},{revision:4159}]) === 4159`（取最大值，不假设连续）
3. `advanceCursor(4156, [{revision:4156}]) === 4156`（hook+bull 重复投递同一条 → 幂等不前进）
4. `advanceCursor(4156, [{revision:4155}]) === 4156`（**不回退**：乱序/旧记录不得把游标拉回）
5. `limitProjects：按 id 升序取前 N，超限截断且顺序稳定`
6. `effectiveIntervalSec(null) === 60`；`(5) === 10`（下限钳位）；`(999999) === 86400`（上限钳位）

`watch-scheduler.spec.ts` 用例（mock bullmq Queue，捕获 `add`/`removeRepeatableByKey`/`getRepeatableJobs` 调用）：
1. `首次对账：3 个项目 → 3 个 repeatable job，jobId 分别是 watch:1/watch:2/watch:3，every = 间隔*1000，并建一个 watch-scan job（every=10000）`
2. `项目级间隔优先：项目 1 配 watch_interval_sec=30 → every=30000；项目 2 未配 → 60000`
3. `间隔变更 → 移除旧 repeatable 再按新间隔重建`（断言出现 remove 调用，且重新 add 的 every 为新值）
4. `项目删除 → 其 repeatable job 被移除`（对账时以 DB 为准）
5. `watch-scan 全局只有一个、不随项目数增长`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/worker/src/watch`
Expected: FAIL——模块不存在。

- [x] **Step 3: 实现**

- `cursor.ts`：三个纯函数，无 import IO。
- `watch-scheduler.service.ts`：`onModuleInit` 建 `Queue(QUEUE_WATCH, { connection: cfg.redis })` 后调 `syncSchedules()`。`syncSchedules()`：`SELECT id, watch_interval_sec FROM projects ORDER BY id` → 计算期望 jobId→every 映射 → `queue.getRepeatableJobs()` 取现状 → 差集删除（`removeRepeatableByKey`）→ 差异重建（`queue.add('project-watch', { projectId }, { jobId: watchJobId(id), repeat: { every: sec*1000 }, removeOnComplete: true, removeOnFail: 100 })`）；最后确保 `queue.add('wake-scan', {}, { jobId: watchScanJobId(), repeat: { every: WATCH_WAKE_TICK_SEC*1000 }, removeOnComplete: true, removeOnFail: 100 })` 存在。重复调用必须幂等（第二次对账不产生任何 add/remove）。
  - **不要**在这里读 `limitProjects`（单轮上限用在 T5 的扫描/对账，不在调度器）。

- [x] **Step 4: 跑单测确认通过**

Run: `pnpm vitest run apps/worker/src/watch && pnpm test:unit`
Expected: 全绿、无回归。

- [x] **Step 5: 勾选并提交**（Task 3：由协调者验收后勾选并提交）

勾选 tasks.md `1.1` 的"watch 调度器（BullMQ repeatable）+ 游标推进单测"部分（整条要等 T5 才能勾）。

```bash
git add apps/worker/src/watch
git commit -m "$(cat <<'EOF'
feat(watch): 游标推进纯函数与 watch 调度器（repeatable job 对账/重建）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: hook webhook 端点（唤醒信号 + 幂等）

**Files:**
- Create: `apps/api/src/hooks/hooks.module.ts`、`apps/api/src/hooks/hooks.controller.ts`、`apps/api/src/hooks/hook-token.ts`
- Modify: `apps/api/src/app.module.ts`（`imports` 追加 `HooksModule`）
- Test: `apps/api/src/hooks/hook-token.spec.ts`（单测）、`apps/api/test/hooks.int.spec.ts`（集成）

**Interfaces:**
- Consumes: `getProjectRow`（`apps/api/src/common/project-row.ts`）、`createCredentialCipher`、`loadPlatformConfig`、T1 的 `HOOK_WAKE_KEY_PREFIX`/`HOOK_WAKE_TTL_SEC`
- Produces:
  ```ts
  // hook-token.ts
  /** 定时安全比较：长度不等直接 false（避免 timingSafeEqual 抛错），相等走 crypto.timingSafeEqual */
  export function safeTokenEqual(provided: string | undefined, expected: string): boolean
  /** 项目 hook token 明文 → 掩码（前 2 后 2 保留） */
  export function maskHookToken(token: string): string

  // hooks.controller.ts
  @Controller('hooks') export class HooksController {
    @Post('svn/:projectId') @Public() @HttpCode(202)
    svnHook(@Param('projectId', ParseIntPipe) projectId: number,
            @Headers('x-kb-hook-token') token: string | undefined): Promise<{ ok: true }>
  }
  ```
  REST 契约：`POST /api/hooks/svn/:projectId` + 头 `X-KB-Hook-Token: <明文>`
  - 项目不存在 / `hook_token_enc` 为 NULL / token 不匹配 → **一律 404**（`{"message":"Not Found","statusCode":404}`，不泄露项目存在性，也不区分"未配置"与"不匹配"）。
  - 命中 → `SET kb:hook:wake:{projectId} "1" EX 3600` → 202 `{ "ok": true }`。
  - **不触发业务、不碰游标**；重复调用只覆盖同一个键。

- [x] **Step 1: 写失败单测 `hook-token.spec.ts`**

1. `safeTokenEqual('abc','abc') === true`
2. `safeTokenEqual('abc','abd') === false`
3. `safeTokenEqual('abc','abcd') === false`（长度不等不抛错）
4. `safeTokenEqual(undefined,'abc') === false`
5. `safeTokenEqual('','') === true`（空串相等；控制器侧另有"未配置 → 404"的守卫，此函数不做语义判断）
6. `maskHookToken('supersecrettoken') === 'su***en'`（前 2 后 2）

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/api/src/hooks/hook-token.spec.ts`
Expected: FAIL——模块不存在。

- [x] **Step 3: 写失败集成测试 `apps/api/test/hooks.int.spec.ts`**

照抄 `apps/api/test/history-commits.int.spec.ts` 的骨架（`NestFactory.create(AppModule)` + `ValidationPipe` + `session` 中间件 + `PgSessionStore` + `supertest` + `KB_PG_DB='kb_test'`）。beforeAll 里：建产品/项目（`svn_url` 指向 `file://` 假地址即可，本任务不碰 svn），用 `createCredentialCipher(process.env.KB_MASTER_KEY!)` 加密 `'it-hook-token'` 写入 `hook_token_enc/iv/tag`，另一个项目**不配** token。用 `ioredis` 连 dev Redis，afterAll `DEL kb:hook:wake:*`。

用例：
1. `正确 token → 202 {ok:true}，且 Redis 键 kb:hook:wake:{pid} 存在、TTL ∈ (0,3600]`
2. `重复调用 5 次 → 每次都 202，键仍是同一个，TTL 被刷新，Redis 中只有 1 个匹配键`（幂等 + 无副作用）
3. `错误 token → 404`
4. `不传头 → 404`
5. `项目未配置 hook token → 404（即使传了任何值）`
6. `项目不存在（id=999999）→ 404`
7. `未登录也能调（@Public）：不带 cookie 时上面的 202 用例已覆盖；另断言带 cookie 与不带 cookie 行为一致`
8. `端点不产生 sync_events 记录、不改 last_synced_rev`（调用前后各查一次，断言相等）

- [x] **Step 4: 跑集成测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/hooks.int.spec.ts --no-file-parallelism`
Expected: FAIL——`Cannot POST /api/hooks/svn/3`（404 由 Nest 路由缺失产生，与"应返回 202"的用例断言不同）。

- [x] **Step 5: 实现**

- `hook-token.ts`：`crypto.timingSafeEqual`（先比 `Buffer.byteLength`）。
- `hooks.controller.ts`：`@Public()` + `@HttpCode(HttpStatus.ACCEPTED)`。构造 `ioredis` 客户端（从 `loadPlatformConfig(process.cwd()).redis`）；`onModuleDestroy` 里 `quit()`。逻辑顺序：读项目行（走 `getProjectRow`，它抛 404）→ `hook_token_enc` 为空 → 抛 404 → 解密 → `safeTokenEqual` 失败 → 抛 404 → `redis.set(key, '1', 'EX', 3600)` → 返回 `{ ok: true }`。所有失败路径抛出 `HttpException('Not Found', 404)`，**消息统一为 `'Not Found'`**。
- `hooks.module.ts`：`imports: [DbModule]`，`controllers: [HooksController]`。
- `app.module.ts`：`imports` 数组追加 `HooksModule`（白名单 9）。

- [x] **Step 6: 跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/api/test/hooks.int.spec.ts --no-file-parallelism && pnpm vitest run apps/api/src/hooks && pnpm test:unit`
Expected: 全绿。

- [x] **Step 7: 勾选并提交**（Task 4：由协调者验收后勾选并提交）

```bash
# 勾选 tasks.md 1.2「hook webhook 端点（唤醒信号 + 幂等验证）」
git add apps/api/src/hooks apps/api/test/hooks.int.spec.ts apps/api/src/app.module.ts openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(hooks): 新增 svn post-commit webhook 端点（唤醒键 + 定时安全比较 + 幂等）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: watch 链路串联（复用 SvnSyncProcessor + 批次发现 + 终态告警）

**Files:**
- Create: `apps/worker/src/watch/watch.processor.ts`、`apps/worker/src/watch/watch-worker.service.ts`
- Modify: `apps/worker/src/app.module.ts`、`apps/worker/src/sync/audit.ts`（仅扩联合类型）
- Test: `apps/worker/src/watch/watch.processor.spec.ts`（单测，mock DataSource/SvnSyncProcessor/SvnClient/Queue）、`apps/worker/test/watch.int.spec.ts`（集成）

**Interfaces:**
- Consumes: T3 的 `advanceCursor`/`limitProjects`/`effectiveIntervalSec`、T4 的唤醒键、change 2 的 `SvnSyncProcessor`（**不改它**）、`writeAudit`、`ProjectEntity`
- Produces:
  ```ts
  // audit.ts 唯一改动：kind 联合类型追加 'watch' | 'notify' | 'review' | 'ai'
  export async function writeAudit(ds, projectId, kind:
    'svn'|'index'|'cred'|'watch'|'notify'|'review'|'ai', status, detail): Promise<void>

  // watch.processor.ts
  export interface WatchDeps {
    ds: DataSource;
    svn: SvnClient;                       // 取 svnUrl/auth
    sync: { process(job: Job<SvnSyncJobData>): Promise<void> };   // 生产传 SvnSyncProcessor 实例
    queue: Queue<ImpactJobData>;
    lockKey?: number;                     // pg_advisory_lock 第一参数，默认 4711
  }
  export class WatchProcessor {
    constructor(deps: WatchDeps)
    /** 单项目一轮：返回本批新增 revision 列表（升序），未推进则返回 [] */
    runProjectWatch(projectId: number): Promise<{ revisions: number[]; batchId: string | null }>
    /** 唤醒扫描一轮：读 kb:hook:wake:* → 逐个项目入队 watch-now */
    runWakeScan(): Promise<number>   // 返回唤醒的项目数
  }
  ```
  批次契约：`batchId = \`${projectId}-${after}\``（项目内单调，天然去重；不要用时间戳，避免同一 after 被处理两次时产出两个 batch）。
  编排：① 读 `projects.status`，为 `'syncing'` → 写审计 `watch/info{skip:'already-syncing'}` 后返回；② `pg_try_advisory_lock(4711, projectId)` 拿不到 → 同样跳过；③ `before = project.lastSyncedRev ?? 0`；④ `await sync.process({ data: { projectId, mode: 'auto' }, id: \`watch:${projectId}\` } as unknown as Job<SvnSyncJobData>)`；⑤ 重新读 `lastSyncedRev` 得 `after`；⑥ `after <= before` → 返回 `{revisions:[],batchId:null}`；⑦ `SELECT revision FROM commits WHERE project_id=$1 AND revision>$2 AND revision<=$3 ORDER BY revision`；⑧ `queue.add('impact', { projectId, revisions, batchId }, { jobId: impactJobId(projectId,batchId), attempts: 3, backoff:{type:'exponential',delay:5000}, removeOnComplete:{age:86400,count:200}, removeOnFail:{age:86400} })`；⑨ `finally` 里 `pg_advisory_unlock`。
  **终态告警**：`WatchProcessor` 抛错 → BullMQ 重试；`watch-worker.service.ts` 的 `worker.on('failed')` 在重试耗尽时 `UPDATE projects SET status='error', error_msg=…` + `writeAudit(ds, pid, 'watch', 'error', {phase:'final', message})` + **投递一条 `level='alert'` 的站内信给所有 admin**（`INSERT INTO notifications (user_id, project_id, title, body, link, level) SELECT id, $1, …, 'alert' FROM users WHERE role='admin'`；不读静默、不走渠道——渠道路径 T8/T10 才就绪，本任务先把站内信写进去）。

- [x] **Step 1: 写失败单测 `watch.processor.spec.ts`**

mock：`ds`（记录 `query` 调用并返回脚本化结果）、`sync.process`（一个 `vi.fn()`）、`queue.add`（记录入参）。用例：
1. **契约钉子**：`sync.process 只被传入 { data:{projectId,mode:'auto'}, id:'watch:<pid>' } 三个字段`——断言 `Object.keys(job.data)` 恰为 `['projectId','mode']`、`job.data.mode==='auto'`、`job.id==='watch:7'`。这是前置事实 5 的回归防线。
2. `before=4156、after=4159 → 取 commits 区间 (4156,4159] 的 3 条 revision，入队 1 个 impact job，jobId='impact:7:7-4159'`
3. `after === before（sync 空转）→ 不入队任何 job，返回 {revisions:[],batchId:null}`
4. `project.status==='syncing' → 直接返回且不调用 sync.process、不写 issue`
5. `拿不到 advisory lock → 跳过，不调用 sync.process`
6. `sync.process 抛错 → 异常向上抛（交给 BullMQ 重试），且 advisory lock 被释放`（断言 unlock 被调用，用 spy 包住 `ds.query`）
7. `runWakeScan：Redis 有 2 个 kb:hook:wake: 键 → 入队 2 个 watch-now job 并删除这 2 个键；无键 → 入队 0 个`
8. `runWakeScan：单轮项目上限生效`——注入 60 个唤醒键、`KB_WATCH_MAX_PROJECTS_PER_TICK=50` → 只入队 50 个，**且不删除未处理的键**（留给下一轮）

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/worker/src/watch/watch.processor.spec.ts`
Expected: FAIL——模块不存在。

- [x] **Step 3: 写失败集成测试 `apps/worker/test/watch.int.spec.ts`**

照抄 `apps/worker/test/sync-pipeline.int.spec.ts` 骨架（`svnadmin create` 临时仓库 + `file://` + kb_test + `KB_PRODUCTS_ROOT=tmpdir`）。用例：
1. `首轮：空 workdir → checkout + index + commits 入库，游标 0→HEAD`
2. `第二轮无新提交 → 游标不变、不入队 impact job`（幂等空转）
3. `第三轮有新提交 → 游标推进到新 revision，且只把新 revision 交给 impact（旧的不重复）`
4. `hook 唤醒：写 kb:hook:wake:{pid} → runWakeScan 入队 watch-now，且该 job 跑完后游标已追平、键被删除`
5. `hook 与轮询并存：先写唤醒键并跑一轮，随后再跑一轮普通 watch → 不重复入库任何 commit（ON CONFLICT 幂等）且游标不回退`
6. `svn 不可达（svn_url 指向不存在的 file:// 路径）→ sync.process 抛错被向上传播，项目 status 最终为 'error'，sync_events 有 kind='watch' status='error' 的记录，admin 收到 level='alert' 的站内信`

- [x] **Step 4: 跑集成测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/worker/test/watch.int.spec.ts --no-file-parallelism`
Expected: FAIL——模块不存在。

- [x] **Step 5: 实现**

- `apps/worker/src/sync/audit.ts`：只改 `kind` 联合类型（白名单 8）。
- `watch.processor.ts`：按上面编排实现。`pg_advisory_lock`/`unlock` 用 `ds.query('SELECT pg_try_advisory_lock($1,$2) AS ok', [4711, projectId])` / `SELECT pg_advisory_unlock($1,$2)`。Redis 客户端用 `ioredis`（worker 已是依赖）。
- `watch-worker.service.ts`：`onModuleInit` 里按 `SyncWorkerService` 同款方式装配依赖（`loadPlatformConfig`、`assertMasterKeyUsable`、`createCredentialCipher`、`new SvnClient()`、`createCodegraphClient()`）→ 构造 `SvnSyncProcessor` 传给 `WatchProcessor` → 建 `Worker(QUEUE_WATCH, async (job) => job.name === 'wake-scan' ? processor.runWakeScan() : processor.runProjectWatch(job.data.projectId), { connection, concurrency: 1, lockDuration: SVN_TIMEOUT_MS + 60_000 })` → 挂 `failed`/`error` 处理 → **同时实例化 `WatchSchedulerService`（T3）并调用 `syncSchedules()`**（调度器由本服务持有，避免改 `app.module.ts` 两次）。
- `app.module.ts`：`providers: [dataSourceProvider, SyncWorkerService, WatchProcessor, WatchSchedulerService, WatchWorkerService]`。

- [x] **Step 6: 跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/worker/test/watch.int.spec.ts --no-file-parallelism && pnpm vitest run apps/worker/src/watch && KB_IT=1 pnpm vitest run apps/worker/test/sync-pipeline.int.spec.ts --no-file-parallelism && pnpm test:unit`
Expected: 全绿（最后一条证明 change 2 同步管道未被破坏）。

- [x] **Step 7: 勾选并提交**（Task 5：由协调者验收后勾选并提交）

勾选 tasks.md `1.1`、`1.3`（整条）。

```bash
git add apps/worker/src apps/worker/test/watch.int.spec.ts openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(watch): watch 链路串联（复用同步管道 + 批次发现 + 游标幂等 + 终态告警）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: impact 任务（diff 搬迁 + 行区间→符号→调用方 + 三级降级）

**Files:**
- Create: `packages/shared/src/diff.ts`（搬 `parseUnifiedDiff` + `DiffLine/DiffHunk/DiffFile`）、`packages/shared/src/svn-path.ts`、`packages/shared/src/impact.ts`
- Create: `apps/worker/src/impact/{node-lookup.ts,compute.ts,impact.processor.ts,impact-worker.service.ts}`
- Modify: `packages/shared/src/index.ts`、`apps/api/src/history/diff-parser.ts`（改 re-export）、`packages/codegraph-client/src/query-client.ts`（追加 `impact()`）、`apps/worker/src/app.module.ts`
- Test: `packages/shared/src/{diff.spec.ts,svn-path.spec.ts}`、`apps/worker/src/impact/{compute.spec.ts,node-lookup.spec.ts}`、`apps/worker/test/impact.int.spec.ts`

**Interfaces:**
- Consumes: T2 的 `CommitEntity`/`ReviewEntity`（本任务只写 `commits.impact`）、change 3 的 `SvnClient.diff`、`CodegraphQueryClient`
- Produces:
  ```ts
  // packages/shared/src/diff.ts（自 apps/api/src/history/diff-parser.ts 原样搬迁，零改动）
  export interface DiffLine { t: '+' | '-' | ' '; s: string }
  export interface DiffHunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLine[] }
  export interface DiffFile { path: string; additions: number; deletions: number; hunks: DiffHunk[] }
  export function parseUnifiedDiff(stdout: string): DiffFile[]
  /** 变更后的行区间集合：跳过 newLines===0 的纯删除 hunk；返回 [from,to] 闭区间（to = newStart+newLines-1） */
  export function changedRanges(f: DiffFile): Array<{ from: number; to: number }>

  // packages/shared/src/svn-path.ts
  /** svn URL diff 的 Index 路径 → 项目相对路径：先剥仓库根（svn_url 去掉最后一段），再剥项目段 */
  export function toProjectRelativePath(svnUrl: string, rawPath: string): string

  // packages/shared/src/impact.ts（类型：worker 写、api 读、web 渲染共用）
  export interface ImpactSymbol { name: string; path: string; line: number; kind: string; url: string }
  export interface ImpactFile { path: string; level: 'symbol' | 'file'; symbols: ImpactSymbol[]; callers: ImpactSymbol[] }
  export interface CommitImpact {
    level: 'symbol' | 'file' | 'unavailable';
    computed_at: string;              // ISO
    reason?: string;                  // level='unavailable' 或降级原因
    files: ImpactFile[];
  }

  // packages/codegraph-client/src/query-client.ts 追加（既有方法不动）
  export interface ImpactRef { name: string; kind: string; path: string; line: number }
  export function parseImpactJson(stdout: string): ImpactRef[]   // 读 obj.affected[]，映射 name/kind/filePath→path/startLine→line
  export class CodegraphQueryClient {
    impact(dir: string, symbol: string, opts?: { depth?: number }): Promise<ImpactRef[]>
  }

  // apps/worker/src/impact/node-lookup.ts
  export interface NodeRow { name: string; kind: string; qualified_name: string; file_path: string; start_line: number; end_line: number }
  export interface NodeLookup {
    inRange(path: string, from: number, to: number): Promise<NodeRow[]>;
    allInFile(path: string): Promise<NodeRow[]>;
  }
  export class SqliteNodeLookup implements NodeLookup, { close(): void }   // 只读打开 <workdir>/.codegraph/codegraph.db

  // apps/worker/src/impact/compute.ts（纯函数，无 IO）
  export interface ImpactDeps {
    lookup: NodeLookup;
    callers: (symbol: string) => Promise<ImpactRef[]>;      // 生产 = queryClient.impact(workdir, symbol, {depth:2})
    url: (loc: { path: string; line: number }) => string;    // 生产 = buildBrowseUrl
  }
  export function computeImpact(
    files: DiffFile[],
    deps: ImpactDeps,
  ): Promise<CommitImpact>

  // apps/worker/src/impact/impact.processor.ts
  export interface ImpactDeps2 { ds; svn; lookupFactory: (workdir: string) => NodeLookup; callersFactory: (workdir: string) => (s: string) => Promise<ImpactRef[]>; queue: Queue<NotifyJobData | ReviewJobData> }
  export class ImpactProcessor {
    /** 返回本批里 level !== 'unavailable' 的 revision 数 */
    runBatch(projectId: number, revisions: number[], batchId: string): Promise<number>
  }
  ```
  **降级矩阵（照抄设计 §2.2，不得改写）**：
  | 情况 | 行为 |
  |---|---|
  | 行区间命中不到任何符号 | 整文件降级：取该文件全部符号，`level:'file'` |
  | 文件级也取不到符号 | 该文件记 `level:'file'`, `symbols:[]`，附文件路径，不报错 |
  | codegraph 查询失败（索引缺失 / CLI 失败 / svn diff 失败） | 整个 impact 标 `level:'unavailable'` + `reason`，**不阻塞通知**，通知里省略影响面段落 |
  **落库**：`UPDATE commits SET impact=$1 WHERE project_id=$2 AND revision=$3`（每 revision 一次）。
  **编排**：`runBatch` 末尾无论成功失败都入队 `notify` 与 `review` 两个 job（data 同为 `{projectId, revisions, batchId}`）——理由见"口径裁决 2"；两个 `queue.add` 各自 try/catch 并写审计，互不阻塞。
  **符号清单口径**：`inRange`/`allInFile` 都必须带 `AND kind <> 'file'`（前置事实 8）；`allInFile` 额外限制 `LIMIT 200` 防单文件过大；`callers` 去重键 = `(name, path, line)`，单符号取前 20 条。

- [x] **Step 1: 写失败单测**

`packages/shared/src/diff.spec.ts`：把 `apps/api/src/history/diff-parser.spec.ts` 的 3 个用例**原样复制**（真实 svn 样本多文件解析 / 空输出 → `[]` / `\ No newline` 不误计），外加：
4. `changedRanges：+1,7 的 hunk → [{from:1,to:7}]`
5. `changedRanges：纯删除 hunk（newLines=0）→ 不产区间；同文件多 hunk → 多区间且顺序保持`

`packages/shared/src/svn-path.spec.ts`：
1. `toProjectRelativePath('https://h/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple', 'trunk/NVR_APP/branches/projectMixmultiple/libStore/StorePicMgr.c') === 'libStore/StorePicMgr.c'`
2. `仓库根前缀不被误剥：路径不含项目段时原样返回`
3. `非 URL 形态的 svn_url（file:///tmp/x/repo/trunk）不抛错`（`new URL` 对 file:// 也成立，断言按同一规则剥）
4. `反斜杠与重复斜杠归一`

`apps/worker/src/impact/node-lookup.spec.ts`（用 `mkdtemp` 建一个真实的小 SQLite 库——用 `node:sqlite` 的 `DatabaseSync` 建表插数据，不需要 codegraph CLI）：断言
1. `inRange 排除 kind='file'`——插入 `StorePicMgr.c(1-846, kind='file')` 与 `picStore_DISK(513-577, kind='function')`，查 515–520 → 只返回函数
2. `区间完全不命中 → []`
3. `allInFile 只回符号、不回 kind='file'，且 LIMIT 200`
4. `库文件不存在 → 抛错（由 compute 捕获转 unavailable），不静默返回空数组`

`apps/worker/src/impact/compute.spec.ts`（全部用 fake lookup / fake callers，**不碰真实 codegraph**）：
1. `行区间命中符号 → level='symbol'，symbols 含 name/path/line/kind/url，callers 去重`
2. `行区间不命中 → 该文件 level='file' 且带回整文件符号`
3. `文件级也取不到 → 该文件 level='file' + symbols:[]（不抛错）`
4. `lookup 抛错（索引缺失）→ 整个 CommitImpact level='unavailable' + reason，且 files 为空数组`
5. `callers 抛错 → 该符号的调用方省略、文件仍是 level='symbol'（局部降级不影响整份 impact）`
6. `整体 level：任一文件 level='symbol' → 'symbol'；全部文件 'file' → 'file'；异常 → 'unavailable'`
7. `url 由注入的 buildBrowseUrl 生成——断言产物形如 /browse/<产品>/<项目>/<path>#L<line>`
8. `空 diff（纯属性提交）→ level='symbol' 且 files=[]，不报错`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run packages/shared/src/diff.spec.ts packages/shared/src/svn-path.spec.ts apps/worker/src/impact`
Expected: FAIL——模块不存在。

- [x] **Step 3: 写失败集成测试 `apps/worker/test/impact.int.spec.ts`**

骨架同 T5，但**跳过** svn 真跑：直接往 `commits` 插一行（`changed_files` 与 `impact=NULL`），把 `KB_PRODUCTS_ROOT` 指到 `tmpdir` 里一个"假的 workdir"，在其中建 `.codegraph/codegraph.db`（用 `node:sqlite` 建 `nodes` 表并插入与本次 diff 行号对齐的符号）。用 fake `SvnClient.diff`（注入 stub 返回固定 unified diff 文本）与 fake `callers`。用例：
1. `行区间命中 → commits.impact 落库为 level='symbol'，symbols/callers 有内容`
2. `区间不命中 → level='file'`
3. `节点库缺失（删掉 .codegraph/codegraph.db）→ level='unavailable' + reason，且 commits.impact 仍然写入（不抛错）`
4. `同一批 3 个 revision → 三次 UPDATE 且互不覆盖`
5. `runBatch 末尾：入队 1 个 notify job 与 1 个 review job，jobId 分别为 notify:{pid}:{batch} 与 review:{pid}:{batch}`
6. `queue.add 抛错时：impact 落库已完成、异常被吞、写审计（不阻塞）`

- [x] **Step 4: 跑集成测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/worker/test/impact.int.spec.ts --no-file-parallelism`
Expected: FAIL。

- [x] **Step 5: 实现**

- `packages/shared/src/diff.ts`：从 `apps/api/src/history/diff-parser.ts` **逐字搬迁**（含注释），再加 `changedRanges`。
- `apps/api/src/history/diff-parser.ts` 改为：
  ```ts
  export { parseUnifiedDiff, type DiffFile, type DiffHunk, type DiffLine } from '@kb/shared';
  ```
  （白名单 10；理由与证据见全局约束）
- `packages/shared/src/svn-path.ts`：实现规则与 `history.service.ts` 的 `svnDiffParsed` 内联逻辑一致（用 `new URL`，剥 `repoRoot` 再剥 `projectSub`）。**不去改 `history.service.ts`**——其内联实现保持原样，两处逻辑的一致性由本任务与 T20 的用例各自守护（已知的少量重复，接受）。
- `packages/shared/src/impact.ts`：仅类型。
- `packages/shared/src/index.ts`：追加 `export * from './diff'; export * from './svn-path'; export * from './impact';`
- `packages/codegraph-client/src/query-client.ts`：追加 `parseImpactJson` 与 `impact()`（`args = ['impact','--json','-p',dir,'-d',String(depth??2),'--',symbol]`；解析后**丢弃首项若其 `name===symbol`**）。
- `apps/worker/src/impact/*`：`SqliteNodeLookup` 用 `new DatabaseSync(dbPath, { readOnly: true })`，`inRange`/`allInFile` 的 SQL 见 `Produces`；`computeImpact` 纯函数；`ImpactProcessor.runBatch` 编排 + 落库 + 末尾入队；`impact-worker.service.ts` 装配依赖（`lookupFactory` 用 `projectWorkdir` + `productSlug` 拼路径）+ `Worker(QUEUE_IMPACT, …)` + `failed` 终态审计/告警。
- `app.module.ts` 追加 `ImpactProcessor`/`ImpactWorkerService`。

- [x] **Step 6: 跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/worker/test/impact.int.spec.ts --no-file-parallelism && pnpm vitest run apps/worker/src/impact packages/shared && pnpm vitest run apps/api/src/history && pnpm test:unit && pnpm -r build`
Expected: 全绿。**特别确认 `apps/api/src/history/diff-parser.spec.ts` 的 3 个既有用例仍然 PASS**（re-export 零行为变化的证据）。

- [x] **Step 7: 勾选并提交**（Task 6：由协调者验收后勾选并提交）

```bash
# 勾选 tasks.md 2.1
git add packages/shared/src packages/codegraph-client/src/query-client.ts apps/worker/src apps/worker/test/impact.int.spec.ts apps/api/src/history/diff-parser.ts openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(impact): 影响面计算任务（行区间→符号→调用方 + 三级降级 + 落 commits.impact）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: impact 查询 API + ImpactPanel.vue

**Files:**
- Create: `apps/api/src/impact/{impact.service.ts,impact.controller.ts,impact.module.ts}`、`apps/web/src/components/ImpactPanel.vue`
- Modify: `apps/api/src/app.module.ts`、`apps/web/src/api.ts`
- Test: `apps/api/test/impact.int.spec.ts`、`apps/web/src/components/ImpactPanel.spec.ts`（可选，见 Step 5）

**Interfaces:**
- Consumes: T6 的 `CommitImpact` 类型；`getProjectRow`
- Produces:
  ```ts
  // impact.service.ts
  @Injectable() export class ImpactService {
    constructor(@Inject(DATA_SOURCE) ds: DataSource)
    /** 登录可读；commits 行不存在 → 404；impact 为 NULL（尚未计算）→ 返回 { level:'unavailable', computed_at: 空串, reason:'尚未计算', files: [] } 而不是 404 */
    getCommitImpact(projectId: number, rev: number): Promise<CommitImpact>
  }
  // REST：GET /projects/:id/commits/:rev/impact → CommitImpact（不套外壳，直接回 jsonb；与设计 §2.3 一致）
  ```
  `ImpactPanel.vue` props：`{ impact: CommitImpact | null }`；展示"变更符号 → 调用方"两层结构，每项用 `impact.files[*].symbols[*].url` / `callers[*].url` 做 `router-link`；`level==='unavailable'` → 显示 `el-alert` 提示"影响面不可用（原因）"；文件名旁标注 `level==='file'` 的"文件级"tag；每项带一个"标记不准"按钮（本期只 `console.info` + 注释说明"本期仅落审计，见 T22 文档"，对应设计 §10 的已知限制）。

- [x] **Step 1: 写失败集成测试 `apps/api/test/impact.int.spec.ts`**

骨架同 T4。beforeAll 直插 `commits` 行（三种 impact：完整 jsonb / 只有 `level:'file'` / `impact=NULL`）。用例：
1. `已计算 → 200 且响应体与 DB 里的 jsonb 逐字段相同`
2. `impact IS NULL → 200 + level:'unavailable' + reason:'尚未计算'`（**不要** 404——评审页要能显示"尚未计算"）
3. `commits 行不存在 → 404`
4. `项目不存在 → 404`
5. `未登录 → 401`
6. `普通 user 角色可读`（不加 `@Roles`，即"登录可读"）

- [x] **Step 2: 跑集成测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/impact.int.spec.ts --no-file-parallelism`
Expected: FAIL。

- [x] **Step 3: 实现 API**

`impact.service.ts`（`SELECT impact FROM commits WHERE project_id=$1 AND revision=$2`；行不存在 404）；`impact.controller.ts`（`@Controller('projects')` + `@Get(':id/commits/:rev/impact')`，`ParseIntPipe`）；`impact.module.ts`（`imports:[DbModule]`）；`app.module.ts` 追加 `ImpactModule`。

- [x] **Step 4: 跑集成测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/api/test/impact.int.spec.ts --no-file-parallelism && pnpm test:unit`
Expected: 全绿。

- [x] **Step 5: 实现 `ImpactPanel.vue` 与 web 类型**

- `apps/web/src/api.ts` 追加 `ImpactSymbol`/`ImpactFile`/`CommitImpact` 类型与 `fetchCommitImpact(projectId, rev)` 请求函数（沿用既有 `api` axios 实例）。
- `ImpactPanel.vue`：`<script setup lang="ts">` + `defineProps<{ impact: CommitImpact | null }>()`；`<template>` 用 `v-if="!impact"` → 空态、`impact.level==='unavailable'` → `el-alert`、否则 `v-for` 两级列表。所有跳转走 `router-link :to="url"`。
- 验收（本任务不引入组件级测试框架，避免新增依赖）：
  ```bash
  pnpm --filter @kb/web build      # vue-tsc + vite build 通过即为类型与模板正确性的证据
  ```
  在 T15 的评审详情页里挂载后，手工 dev 冒烟（T21 记录）。

- [x] **Step 6: 勾选并提交**（Task 7：由协调者验收后勾选并提交）

```bash
# 勾选 tasks.md 2.2
git add apps/api/src/impact apps/api/src/app.module.ts apps/api/test/impact.int.spec.ts apps/web/src/components/ImpactPanel.vue apps/web/src/api.ts openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(impact): 影响面查询 API 与 ImpactPanel 组件

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

**⚠️ 协调者裁决（2026-09-18，T8 执行中提出）：三渠道实现落点改为 `@kb/shared`**
原 Files 把 wecom/dingtalk/email/smtp 放在 `apps/worker/src/notify/channels/`，但简报第 48 行的契约要求
`POST /admin/projects/:id/channels/:kind/test` **真发一条** `RenderedMessage`，而 **api 不能 import worker 的实现**
（两个 app 的 dependencies 里都没有对方，全仓也从未有过 api→worker 的 import 先例）。
故裁决：三渠道实现（含 smtp）落 `packages/shared/src/notify/channels/`，api 与 worker **共用同一份实现**——
与 T6 把 diff 解析器搬进 shared 的先例同构，且不存在两份 `verifyConfig` 漂移。
Files 相应改为：Create `packages/shared/src/notify/channels/{wecom,dingtalk,email,smtp,index}.ts`；
Test 改为 `packages/shared/src/notify/channels/*.spec.ts`；worker 侧不再新增渠道实现文件。

### Task 8: 渠道抽象 + 企微/钉钉/邮件三实现 + 凭据加密 + 站内信写入面

**Files:**
- Create: `packages/shared/src/notify.ts`（渠道契约 + `RenderedMessage` + `ChannelTarget` + `maskChannelConfig`）、`packages/shared/src/notify.spec.ts`
- Create: `apps/api/src/notifications/{channels.controller.ts,channels.service.ts,notifications.module.ts,notifications.service.ts}`
- Create: `apps/worker/src/notify/channels/{wecom.channel.ts,dingtalk.channel.ts,email.channel.ts,index.ts,smtp.ts}`
- Modify: `packages/shared/src/index.ts`、`apps/api/src/app.module.ts`、`apps/worker/src/app.module.ts`、`apps/api/src/app.module.ts`
- Test: `apps/worker/src/notify/channels/*.spec.ts`、`apps/api/test/channels.int.spec.ts`

**Interfaces:**
- Consumes: T1 常量、T2 的 `NotificationChannelEntity`/`NotificationEntity`、`createCredentialCipher`
- Produces:
  ```ts
  // packages/shared/src/notify.ts
  export interface RenderedMessage { title: string; markdown: string; url?: string; level: 'info' | 'alert' }
  /** 投递目标：渠道无关的"收件人标识"（企微 userid / 钉钉手机号 / 邮箱地址） */
  export interface ChannelTarget { address: string }
  export interface ChannelConfigView { kind: ChannelKind; enabled: boolean; maskedHint: string; configured: boolean }
  export interface NotifierChannel {
    readonly kind: 'wecom' | 'dingtalk' | 'email';
    /** 轻校验配置（管理端「测试发送」与 worker 装配时调用）；返回 null 表示合法，否则返回中文错误原因 */
    verifyConfig(): string | null;
    send(target: ChannelTarget, msg: RenderedMessage): Promise<void>;   // 失败抛错，由上层记审计
  }
  /** 明文配置 JSON → 展示用掩码（如 'corpid=ww1***, agentid=100***'）；不泄露 secret */
  export function maskChannelConfig(kind: 'wecom' | 'dingtalk' | 'email', cfg: Record<string, unknown>): string

  // apps/api/src/notifications/channels.service.ts
  @Injectable() export class ChannelsService {
    list(projectId: number): Promise<ChannelConfigView[]>
    /** config 为明文对象；enabled 省略时保持原值；返回掩码视图 */
    upsert(projectId: number, kind: ChannelKind, config: Record<string, unknown>, enabled?: boolean): Promise<ChannelConfigView>
    remove(projectId: number, kind: ChannelKind): Promise<void>
  }
  // apps/api/src/notifications/notifications.service.ts（本任务只做写入面；读取面在 T16）
  @Injectable() export class NotificationsService {
    /** 站内信永远写入的落点：level 默认 'info'，link 为站内相对路径 */
    write(userId: number, projectId: number | null, title: string, body: string, link: string | null, level: NotifyLevel): Promise<number>
    writeToAdmins(projectId: number | null, title: string, body: string, link: string | null, level: NotifyLevel): Promise<number>
  }
  // 渠道工厂（worker 侧）：kid → NotifierChannel；未配/解密失败 → 该渠道不可用（不抛给调用方）
  export function createChannels(cipher: CredentialCipher | null, rows: NotificationChannelEntity[]): Map<ChannelKind, NotifierChannel>
  ```
  REST（全部 `@Roles('admin')`，挂在 `@Controller('admin/projects')`）：
  - `GET /admin/projects/:id/channels` → `ChannelConfigView[]`（三种 kind 都在，未配置的 `configured:false, maskedHint:''`）
  - `PUT /admin/projects/:id/channels/:kind` body `{ config: object, enabled?: boolean }` → `ChannelConfigView`
  - `DELETE /admin/projects/:id/channels/:kind` → 204
  - `POST /admin/projects/:id/channels/:kind/test` body `{ address: string }` → `{ ok: boolean; error?: string }`（调 `verifyConfig()` + 真发一条 `RenderedMessage{ title:'知识库通知渠道测试', level:'info' }`）
  **三种渠道的配置字段（写死，勿改）**：
  - `wecom`：`{ corpid, corpsecret, agentid }`（`agentid` 允许 string 或 number，落库前统一转 string）；流程 = `GET https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=&corpsecret=` 取 `access_token` → `POST /cgi-bin/message/send?access_token=` body `{ touser, msgtype:'markdown', agentid, markdown:{content} }`；`errcode!==0` 抛错。access_token 进程内缓存（`Map<string,{token,expiresAt}>`，提前 60s 过期）。
  - `dingtalk`：`{ webhook, secret? }`（有 `secret` 时加签：`timestamp=Date.now()`、`sign=base64(hmacSHA256(secret, \`${timestamp}\n${secret}\`))`，URL 追加 `&timestamp=&sign=`）→ `POST { webhook }` body `{ msgtype:'markdown', markdown:{ title, text } }`；`errcode!==0` 抛错。**加签用 node `crypto` 手写，不引入 SDK**。
  - `email`：`{ host, port, secure, user, pass, from }` → 用 `node:net`/`node:tls` 手写最小 SMTP（`EHLO` → `AUTH LOGIN`（base64 用户名/密码）→ `MAIL FROM` → `RCPT TO` → `DATA`（`Subject:` 用 RFC2047 base64 编码中文、`Content-Type: text/plain; charset=utf-8`、`Content-Transfer-Encoding: base64`）→ `.` → `QUIT`）；超时 20s。**不引入 nodemailer**。
  - **凭据纪律**：`config_enc/iv/tag` 只存 api 加密结果，worker 侧才能解密；API 响应与日志一律不含 secret；`sync_events.detail` 只记 `{ kind, op, configured }`。

- [x] **Step 1: 写失败单测**

`packages/shared/src/notify.spec.ts` 用例：
1. `maskChannelConfig('wecom', {corpid:'ww1234567890', corpsecret:'S', agentid:'100001'}) === 'corpid=ww1***, agentid=100***'`（secret 完全不出现在输出里）
2. `maskChannelConfig('dingtalk', {webhook:'https://oapi.dingtalk.com/robot/send?access_token=abc123def456', secret:'S'})` 只露 token 前后各 3 位，secret 不出现
3. `maskChannelConfig('email', {host:'smtp.a.com', port:465, secure:true, user:'kb@a.com', pass:'P', from:'kb@a.com'}) === 'user=k***, host=smtp.a.com:465'`
4. `RenderedMessage`/`NotifierChannel` 的类型用例：一个 fake channel 实现 `verifyConfig` 返回 `'缺少 corpid'` 时被正确当作"不可用"

`apps/worker/src/notify/channels/wecom.channel.spec.ts`（注入 fake `fetch`，记录 URL 与 body）：
1. `先取 token 再发消息：两次 fetch，第二次带 access_token，msgtype='markdown'，agentid 与 touser 正确`
2. `access_token 进程内复用：连续两次 send 只取一次 token`
3. `errcode!==0 → 抛错，错误信息含 errcode 与 errmsg（但不含 corpsecret）`
4. `verifyConfig：缺 corpid → 返回中文原因；齐全 → null`

`dingtalk.channel.spec.ts`：
1. `无 secret：URL 原样，body 为 msgtype='markdown' + markdown.title/text`
2. `有 secret：URL 追加 timestamp 与 sign，且 sign = base64(hmacSHA256(secret, \`${timestamp}\n${secret}\`))`（用固定 timestamp 注入断言，可复算）
3. `errcode!==0 → 抛错`

`email.channel.spec.ts`（注入 fake socket 工厂，脚本化 SMTP 应答）：
1. `完整握手序列：EHLO → AUTH LOGIN → base64 用户名 → base64 密码 → MAIL FROM → RCPT TO → DATA → '.' → QUIT`
2. `中文主题与正文按 base64 编码，且 DATA 以 \r\n.\r\n 结束`
3. `服务器 5xx → 抛错，错误信息含响应码但不含密码`
4. `超时（socket 不应答）→ 抛错且不挂起`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run packages/shared/src/notify.spec.ts apps/worker/src/notify`
Expected: FAIL。

- [x] **Step 3: 写失败集成测试 `apps/api/test/channels.int.spec.ts`**

骨架同 T4（admin 登录 cookie）。用例：
1. `GET 未配置 → 三种 kind 全部返回，configured 均为 false`
2. `PUT wecom 配置 → 200，响应含 maskedHint（含 corpid 掩码、不含 corpsecret），configured:true, enabled:true`
3. `DB 里落库的是密文：直接查 notification_channels.config_enc，断言不含明文 corpsecret；用 createCredentialCipher 解密后断言等于提交的 JSON`
4. `PUT 同 kind 二次 → UPSERT 更新（不新增行），唯一约束 (project_id,kind) 保持单行`
5. `DELETE → 204 且行被删除`
6. `非 admin → 403；未登录 → 401`
7. `POST :kind/test 未配置该渠道 → { ok:false, error:'未配置该渠道' }`
8. **API 响应体全局断言**：`JSON.stringify(响应)` 不含任何提交的 secret 子串

- [x] **Step 4: 跑集成测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/channels.int.spec.ts --no-file-parallelism`
Expected: FAIL。

- [x] **Step 5: 实现**

按 `Produces` 实现。`channels.service.ts` 的 `upsert` 用 `INSERT … ON CONFLICT (project_id, kind) DO UPDATE SET config_enc=…, config_iv=…, config_tag=…, masked_hint=…, enabled=…, updated_at=now()`；未配 `KB_MASTER_KEY` → `BadRequestException`（照抄 `ProjectsService.cipherOrThrow` 的中文提示）。`notifications.service.ts` 用参数化 INSERT，`writeToAdmins` 用 `INSERT … SELECT id FROM users WHERE role='admin'`。

- [x] **Step 6: 跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/api/test/channels.int.spec.ts --no-file-parallelism && pnpm vitest run apps/worker/src/notify packages/shared && pnpm test:unit && pnpm -r build`
Expected: 全绿。

- [x] **Step 7: 勾选并提交**（Task 8：由协调者验收后勾选并提交）

```bash
# 勾选 tasks.md 3.1
git add packages/shared/src apps/api/src/notifications apps/api/src/app.module.ts apps/api/test/channels.int.spec.ts apps/worker/src/notify apps/worker/src/app.module.ts openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(notify): 渠道抽象与企微/钉钉/邮件三实现、凭据加密存取、站内信写入面

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 9: 聚合渲染 renderBatch + glob 匹配器 + 静默 isQuietAt + 订阅过滤

**Files:**
- Create: `packages/shared/src/glob.ts`、`packages/shared/src/quiet-hours.ts`、`packages/shared/src/render-batch.ts`
- Create: `apps/worker/src/notify/filter.ts`
- Modify: `packages/shared/src/index.ts`、`packages/shared/src/notify.ts`（追加类型，若 T8 未定义）
- Test: `packages/shared/src/{glob.spec.ts,quiet-hours.spec.ts,render-batch.spec.ts}`、`apps/worker/src/notify/filter.spec.ts`

**Interfaces:**
- Consumes: T1 常量、T2 实体类型、T6 的 `CommitImpact`、`buildBrowseUrl`
- Produces:
  ```ts
  // packages/shared/src/glob.ts —— 订阅过滤与评审路由**共用同一个匹配器**
  /** glob 语义（写死，勿扩展）：`**` 跨目录、`*` 不跨 `/`、`?` 单字符；pattern 以 '/' 结尾等价于 '<pattern>**'；
   *  匹配目标是「变更文件的项目相对 POSIX 路径」，同时对该路径的各级父目录做"前缀命中"判定
   *  （即 pattern='app/video/**' 命中 'app/video/a.c'；pattern='app/video' 也命中 'app/video/a.c'）。 */
  export function matchPath(pattern: string, relPath: string): boolean
  /** 任一文件命中即 true；pattern 为空串（订阅整个项目）恒 true */
  export function matchAny(pattern: string, relPaths: string[]): boolean
  /** 管理端校验 pattern 合法性（空串允许 = 整项目） */
  export function isValidPattern(pattern: string): boolean

  // packages/shared/src/quiet-hours.ts
  export interface QuietHours { from: string; to: string; tz: string }   // 'HH:mm'
  /** 纯函数，跨零点正确；quietHours 为 null → 恒 false；
   *  level==='alert' 的豁免由调用方（notify 任务）判断，本函数只回答"此刻是否在静默区间" */
  export function isQuietAt(now: Date, q: QuietHours | null): boolean

  // packages/shared/src/render-batch.ts
  export interface BatchRev { revision: number; author: string; date: string; message: string }
  export interface RenderCtx {
    projectName: string;
    productSlug: string;
    projectSlug: string;
    impacts: Record<number, CommitImpact | null>;   // key = revision
    webBaseUrl?: string;                            // 未配 → 生成相对链接
  }
  /** 纯函数：同批 revisions → 一条 markdown（含项目徽标、revisions 列表、影响面摘要、评审链接）；
   *  超过 NOTIFY_MAX_REVS_PER_MESSAGE 时折叠为"…另有 N 个提交" */
  export function renderBatch(revs: BatchRev[], ctx: RenderCtx): RenderedMessage

  // apps/worker/src/notify/filter.ts
  export interface SubscriptionRow { userId: number; pathPattern: string }
  /** 批次内任一新 revision 的变更文件命中订阅 pattern 即入选；同一用户多条订阅只出现一次 */
  export function selectSubscribers(subs: SubscriptionRow[], changedFilesByRev: string[][]): number[]
  ```

- [x] **Step 1: 写失败单测**

`glob.spec.ts`：
1. `** 跨目录`：`matchPath('app/**','app/a/b/c.c') === true`
2. `* 不跨目录`：`matchPath('app/*.c','app/a/b.c') === false`；`matchPath('app/*.c','app/b.c') === true`
3. `? 单字符`：`matchPath('app/?.c','app/a.c') === true`；`matchPath('app/?.c','app/ab.c') === false`
4. `目录前缀命中`：`matchPath('app/video','app/video/x.c') === true`；`matchPath('app/video/','app/video/deep/x.c') === true`
5. `空 pattern 恒 true（订阅整个项目）`
6. `不误命中前缀同名目录`：`matchPath('app/video/**','app/videox/a.c') === false`
7. `matchAny：任一命中即 true；空数组 false；多条 pattern 各自独立`
8. `isValidPattern：'' 合法；'app/**' 合法；含 NUL 或超长（>512）不合法`

`quiet-hours.spec.ts`：
1. `{'22:00','08:00'}`：`23:00 → true`、`07:59 → true`、`08:00 → false`、`21:59 → false`
2. `同日区间 {'09:00','18:00'}`：`12:00 → true`、`08:00 → false`、`19:00 → false`
3. `边界闭开：from 包含、to 不包含`
4. `null → 恒 false`
5. `时区正确性：tz='Asia/Shanghai' 时用该时区的本地时间判定`——用 `2026-09-18T15:30:00Z`（北京时间 23:30）断言 `true`；`2026-09-18T00:30:00Z`（北京 08:30）断言 `false`
6. `非法 tz 字符串 → 不抛错，退化为按 UTC 判定并返回结果`

`render-batch.spec.ts`：
1. `5 个 revision 渲染成一条：标题含项目名与 rev 数，markdown 含每个 revision 的 rev/作者/时间/摘要`
2. `每个 revision 一行影响面摘要（"改动符号 + 主要调用方"），最多列 3 个符号 + 3 个调用方，超出加"…"`
3. `impact 为 null 或 level==='unavailable' → 该 revision 省略影响面段落（不留空行、不写"不可用"）`
4. `含评审链接：每个 revision 一条 \`{webBaseUrl}/reviews?rev=<r>&projectId=<id>\`；webBaseUrl 未配时为相对链接`
5. `折叠上限：KB_NOTIFY_MAX_REVS_PER_MESSAGE=20 时传 25 个 → 正文只列前 20 个 + 一行"…另有 5 个提交"`
6. `level 固定为 'info'；纯函数：同一输入两次调用输出完全相同`

`filter.spec.ts`：
1. `订阅整个项目（''）→ 恒入选`
2. `路径订阅命中：'app/video/**' 与变更文件 'app/video/a.c' → 入选`
3. `路径订阅未命中 → 不入选`
4. `同一用户多条订阅命中同一批次 → 只出现一次（按 userId 去重）`
5. `跨 revision：任一 revision 的任一文件命中即入选`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run packages/shared/src/glob.spec.ts packages/shared/src/quiet-hours.spec.ts packages/shared/src/render-batch.spec.ts apps/worker/src/notify/filter.spec.ts`
Expected: FAIL。

- [x] **Step 3: 实现**

- `glob.ts`：把 glob 编译成正则（`**` → `.*`、`*` → `[^/]*`、`?` → `[^/]`，其余字符转义；`$` 锚定）。`matchPath` 先直接匹配，再尝试"把 relPath 逐级父目录当作路径"匹配（实现目录前缀命中）。**只支持这三种元字符**，不实现 `{}`/`[]`（管理端 `isValidPattern` 对 `{`/`[` 直接判非法，给中文错误）。
- `quiet-hours.ts`：用 `Intl.DateTimeFormat('en-GB', { timeZone: tz, hour:'2-digit', minute:'2-digit', hour12:false })` 取目标时区的 `HH:mm`，再按分钟数比较；跨零点用 `from > to` 分支。
- `render-batch.ts`：按上面契约拼 markdown（企微/钉钉/邮件共用同一条 markdown，链接用 `[](...)`）。
- `filter.ts`：`selectSubscribers` 纯函数。
- `index.ts` 追加三行 export。

- [x] **Step 4: 跑单测确认通过**

Run: `pnpm vitest run packages/shared apps/worker/src/notify && pnpm test:unit`
Expected: 全绿。

- [x] **Step 5: 勾选并提交**（Task 9：由协调者验收后勾选并提交）

（tasks.md `3.2` 整条要等 T10 才勾。）

```bash
git add packages/shared/src apps/worker/src/notify/filter.ts apps/worker/src/notify/filter.spec.ts
git commit -m "$(cat <<'EOF'
feat(notify): 聚合渲染、glob 匹配器、静默时段判定与订阅过滤纯函数

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 10: notify 任务编排 + 订阅/用户偏好 API

**Files:**
- Create: `apps/worker/src/notify/notify.processor.ts`、`apps/worker/src/notify/notify-worker.service.ts`
- Create: `apps/api/src/subscriptions/{subscriptions.controller.ts,subscriptions.service.ts,subscriptions.module.ts}`
- Modify: `apps/worker/src/app.module.ts`、`apps/api/src/app.module.ts`
- Test: `apps/worker/src/notify/notify.processor.spec.ts`、`apps/worker/test/notify.int.spec.ts`、`apps/api/test/subscriptions.int.spec.ts`

**Interfaces:**
- Consumes: T6 的 `CommitImpact`、T8 的 `NotificationsService`（api 侧）与 worker 侧渠道工厂、T9 的 `selectSubscribers`/`renderBatch`/`isQuietAt`
- Produces:
  ```ts
  // notify.processor.ts
  export interface NotifyDeps {
    ds: DataSource;
    channelsOf: (projectId: number) => Promise<Map<ChannelKind, NotifierChannel>>;
    /** 项目级渠道开关：项目未配渠道 → 空 Map（只走站内信） */
  }
  export interface NotifyResult {
    subscribers: number; pushed: number; fallbackInbox: number; quiet: boolean; failures: Array<{ userId: number; kind: ChannelKind; error: string }>;
  }
  export class NotifyProcessor {
    /** 批次一条聚合消息；每人一条；站内信永远写入 */
    runBatch(projectId: number, revisions: number[], batchId: string): Promise<NotifyResult>
    /** 定向通知：指派通知 / 评审结果 / 告警；level 决定是否受静默限制 */
    notifyUsers(projectId: number, userIds: number[], msg: RenderedMessage, link: string | null): Promise<NotifyResult>
  }

  // apps/api/src/subscriptions/subscriptions.service.ts
  @Injectable() export class SubscriptionsService {
    listMine(userId: number): Promise<Array<{ id: number; projectId: number; productSlug: string; projectSlug: string; projectName: string; pathPattern: string }>>
    add(userId: number, projectId: number, pathPattern: string): Promise<{ id: number }>
    remove(userId: number, id: number): Promise<void>          // 非本人 → 404（不泄露存在性）
    listPrefs(userId: number): Promise<Array<{ kind: ChannelKind; address: string; maskedAddress: string }>>
    putPref(userId: number, kind: ChannelKind, address: string): Promise<{ kind: ChannelKind; maskedAddress: string }>
    removePref(userId: number, kind: ChannelKind): Promise<void>
  }
  ```
  REST（`@Controller('subscriptions')` / `@Controller('me/notify-prefs')`，**不加 `@Roles`** = 登录可读）：
  - `GET /subscriptions`；`POST /subscriptions` body `{ projectId, pathPattern?: '' }`（`pathPattern` 走 `isValidPattern`，非法 400）；`DELETE /subscriptions/:id`
  - `GET /me/notify-prefs`；`PUT /me/notify-prefs/:kind` body `{ address }`；`DELETE /me/notify-prefs/:kind`
  - 用户 id 一律取自 `req.session.userId`（**绝不接受 body/query 里的 userId**）。
  **投递编排（照抄设计 §3.4–3.6，不得改写）**：
  1. 读批次内 commits 行（`revision = ANY($2)`）→ `BatchRev[]`，取各自 `impact`。
  2. `SELECT user_id, path_pattern FROM subscriptions WHERE project_id=$1` → `selectSubscribers(subs, changedFilesByRev)` → 订阅者集合 `S`。
  3. 读项目行：`quiet_hours`、`product_slug`、`slug`、`name`。`quiet = isQuietAt(new Date(), quietHours)`。
  4. `msg = renderBatch(revs, { …, webBaseUrl })`。
  5. 对 `S` 中每个用户：① **先** `INSERT INTO notifications`（**永远写入**，`level` 取 msg.level）；② 若 `quiet && msg.level==='info'` → 跳过推送（记为 `quiet`）；③ 否则查该用户 `user_notify_prefs`，取其配置了地址的渠道 ∩ 项目已启用渠道；④ 对每个命中渠道 `send()`，失败重试 `NOTIFY_CHANNEL_RETRY` 次（指数退避 `NOTIFY_RETRY_BACKOFF_MS`），仍失败 → 记 `failures` + 写审计 `notify/error`；⑤ 没有任何可用渠道 → 记 `fallbackInbox`。
  6. 写审计 `notify/ok`：`{ batchId, revs: n, subscribers, pushed, fallbackInbox, quiet }`。**全程不抛错**（除 DB 不可达这种致命错误），确保"渠道失败不阻塞"。
  7. **`notifyUsers` 用于定向通知**：`level==='alert'` 时无视静默；`level==='info'` 时静默期内只写站内信。

- [x] **Step 1: 写失败单测 `notify.processor.spec.ts`**

用 fake `ds`（脚本化查询结果）+ fake channel（记录 `send(target, msg)` 调用）+ fake `channelsOf`。用例：
1. `3 个订阅者、项目配了企微且 3 人都配了企微地址 → 每人 1 次 send，共 3 次；每人 1 条站内信；消息 markdown 是同一份聚合内容`
2. `聚合防轰炸：5 个 revision → 每个订阅者只收到 1 条消息、1 条站内信`（对应 commit-watch-notify 场景 2）
3. `路径订阅：订阅 'app/video/**' 的用户在只改 'driver/x.c' 的批次里不发通知、也不写站内信`
4. `项目未配渠道 → 3 人各写 1 条站内信、send 0 次、fallbackInbox=3、不抛错`
5. `用户未配地址 → 只站内信`
6. `渠道 send 抛错 → 重试 3 次后放弃，站内信仍已写入，failures 记录该用户与渠道，整体不抛错`
7. `静默期（quiet_hours 命中当前时刻）→ info 批次：站内信写入、send 0 次、quiet=true`
8. `静默期 + level='alert'（notifyUsers）→ 仍然推送`（对应 commit-watch-notify 的"告警不受静默限制"）
9. `impact 缺失/为 unavailable → 消息里省略影响面段落，其余字段正常`
10. `notifyUsers：只对传入 userIds 生效，不扩散到订阅者`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/worker/src/notify/notify.processor.spec.ts`
Expected: FAIL。

- [x] **Step 3: 写失败集成测试**

`apps/worker/test/notify.int.spec.ts`（骨架同 T5，但无需 svn）：
1. `端到端：插 5 条 commits + 2 个订阅者（一个整项目、一个路径不命中）→ runBatch → fake channel 只对"整项目订阅者"调用 1 次、两人站内信按订阅规则写入、notifications 表行数正确`
2. `hook+轮询两路合成同一批次 → 只产生一条通知`（构造同一 batchId 跑两次 `runBatch` → 第二次因 commits 已存在仍正常，但断言"调用方只入队一次"的语义由上层的 jobId 幂等保证；本用例断言 `notifyJobId` 相同 → BullMQ 不会重复执行）
3. `渠道失败 → 站内信兜底 + sync_events 有 kind='notify' status='error'`（对应设计 §7 "通知投递 | 渠道失败 | 重试（有限次）→ 站内信兜底 + 审计，不阻塞其他订阅者"）

`apps/api/test/subscriptions.int.spec.ts`（骨架同 T4）：
1. `POST /subscriptions 后 GET 返回该条，含 productSlug/projectSlug/projectName`
2. `pathPattern 非法（含 '['）→ 400 中文错误`
3. `DELETE 他人订阅 → 404`
4. `同一用户同项目同 pattern 重复 POST → 409（唯一约束）`
5. `PUT /me/notify-prefs/wecom → 返回 maskedAddress；GET 不含完整地址以外字段、不含 secret`
6. `PUT 非法 kind → 400`
7. `未登录 → 401`；`普通 user 可读写自己的订阅与偏好`
8. `不能通过 body 里的 userId 越权：传 `{ userId: <别人的 id> }` 不生效（写入的仍是 session 用户）`

- [x] **Step 4: 跑测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/worker/test/notify.int.spec.ts apps/api/test/subscriptions.int.spec.ts --no-file-parallelism`
Expected: FAIL。

- [x] **Step 5: 实现**

按 `Produces` 实现。`notify-worker.service.ts` 装配 `Worker(QUEUE_NOTIFY, job => processor.runBatch(job.data.projectId, job.data.revisions, job.data.batchId), { connection, concurrency: 1 })` + `failed` 终态审计/告警（`level='alert'` 站内信给 admin）。api 侧 `subscriptions.module.ts` + `app.module.ts` 追加。

- [x] **Step 6: 跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/worker/test/notify.int.spec.ts apps/api/test/subscriptions.int.spec.ts --no-file-parallelism && pnpm vitest run apps/worker/src/notify && pnpm test:unit && pnpm -r build`
Expected: 全绿。

- [x] **Step 7: 勾选并提交**（Task 10：由协调者验收后勾选并提交）

勾选 tasks.md `3.2`（整条）。

```bash
git add apps/worker/src/notify apps/worker/test/notify.int.spec.ts apps/worker/src/app.module.ts apps/api/src/subscriptions apps/api/src/app.module.ts apps/api/test/subscriptions.int.spec.ts openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(notify): notify 任务编排（批次聚合/订阅过滤/静默/站内信兜底）与订阅偏好 API

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 11: packages/llm-client LLM 适配层 + LLM commit 摘要

**Files:**
- Create: `packages/llm-client/{package.json,tsconfig.json,src/index.ts,src/client.ts,src/sse.ts}`
- Create: `apps/worker/src/notify/summary.ts`
- Modify: `vitest.config.ts`（追加 `@kb/llm-client` 别名）、`apps/worker/package.json`（追加依赖）、`apps/worker/src/notify/notify.processor.ts`（在渲染前按需替换 message）
- Test: `packages/llm-client/src/{client.spec.ts,sse.spec.ts}`、`apps/worker/src/notify/summary.spec.ts`

**Interfaces:**
- Consumes: T1 的 `LLM_DEFAULT_MAX_TOKENS`/`LLM_BUDGET_MULTIPLIER`/`LLM_REQUEST_TIMEOUT_MS`、`PlatformConfig.llm`
- Produces:
  ```ts
  // packages/llm-client/src/index.ts
  export const X_OPENCODE_SESSION = 'x-opencode-session';
  export interface LlmChatRequest {
    system?: string;
    user: string;
    /** 调用方给定的「输出预算」（期望的答案长度）。适配层会按 LLM_BUDGET_MULTIPLIER(~4×) 放大成 max_tokens 下发 */
    maxTokens?: number;
    timeoutMs?: number;
    /** 同一问答/同一次初审共用一个会话 id；省略则自动生成并按 baseUrl+model 复用 */
    sessionId?: string;
  }
  export interface LlmClient {
    chat(req: LlmChatRequest): Promise<string>;                 // 只回 content
    chatStream(req: LlmChatRequest): AsyncIterable<string>;     // 只产出 content 增量
    health(): Promise<boolean>;
  }
  export function createLlmClient(cfg: {
    baseUrl: string; apiKey: string; model: string;
    maxTokens?: number; fetchImpl?: typeof fetch; now?: () => number;
  }): LlmClient;
  export function newSessionId(): string;                        // randomUUID()
  /** 把 OpenAI 兼容 SSE 流中的一个 data: 行拆成语义块；reasoning 与 content 严格分离 */
  export function parseSseChunk(line: string): { reasoning?: string; content?: string; done?: boolean } | null;

  // apps/worker/src/notify/summary.ts
  export interface SummarizeDeps { llm: LlmClient | null; enabled: boolean }
  /** 逐 revision 生成一句话摘要；任一失败 → 该 revision 返回原 message（不抛错） */
  export function summarizeCommits(revs: BatchRev[], deps: SummarizeDeps): Promise<BatchRev[]>
  ```
  **适配层硬约束（照抄设计 §5.1 的实测事实，不得改写）**：
  - 端点路径 = `` `${baseUrl}/v1/chat/completions` ``（baseUrl 尾部斜杠先剥）。
  - 每次请求头包含 `Content-Type: application/json`、`Authorization: Bearer <apiKey>`、**`x-opencode-session: <sessionId>`**（`randomUUID()`，按会话复用）。
  - body：`{ model, messages: [{role:'system',…}?, {role:'user',content}], max_tokens: Math.max(LLM_DEFAULT_MAX_TOKENS, Math.round((req.maxTokens ?? LLM_DEFAULT_MAX_TOKENS) * LLM_BUDGET_MULTIPLIER)), stream: false }`——即**默认不低于 1024，且调用方预算按 ~4× 放大**。
  - 非流式响应取 `choices[0].message.content`，**忽略 `reasoning_content`**；`content` 为 `null`/空串 → 抛错 `'LLM 未产出 content（reasoning 可能占满预算）'`。
  - `chatStream`：`stream: true`，用 `parseSseChunk` 逐行解析，`reasoning_content` 增量**丢弃**、`content` 增量产出、`data: [DONE]` 结束。
  - HTTP 非 2xx → 抛错，消息含 status 与响应体前 200 字（**响应体可能含 key 回显，落错误信息前用正则把 `sk-…` 掩码**）。
  - `health()`：`GET {baseUrl}/v1/models`（带 `Authorization` 与 session 头），2xx → true，其余 false，**不抛错**。
  - 超时：`AbortController` + `timeoutMs ?? LLM_REQUEST_TIMEOUT_MS`。

- [x] **Step 1: 建包骨架 + 跑通构建**

`packages/llm-client/package.json`：`{ "name": "@kb/llm-client", "version": "0.1.0", "main": "dist/index.js", "types": "dist/index.d.ts", "scripts": { "build": "tsc -p tsconfig.json" }, "devDependencies": { "@kb/shared": "workspace:*", "typescript": "^5.7.2" } }`（照抄 `packages/codegraph-client/package.json`）；`tsconfig.json` 照抄同款。

`vitest.config.ts` 的 `alias` 数组追加 `{ find: '@kb/llm-client', replacement: resolve(__dirname, 'packages/llm-client/src/index.ts') }`。

Run: `pnpm install && pnpm --filter @kb/llm-client build`
Expected: 通过（此时 `src/index.ts` 可先只 `export {}`）。

- [x] **Step 2: 写失败单测**

`packages/llm-client/src/sse.spec.ts`：
1. `data: {"choices":[{"delta":{"reasoning_content":"想"}}]} → { reasoning:'想' }`
2. `data: {"choices":[{"delta":{"content":"答"}}]} → { content:'答' }`
3. `data: [DONE] → { done:true }`
4. `空行 / 注释行 / 非 data: 前缀 → null`
5. `同一 delta 同时含 reasoning_content 与 content → 两者都返回，互不污染`

`packages/llm-client/src/client.spec.ts`（注入 fake `fetchImpl`，捕获 URL/headers/body）：
1. **`URL 是 {base}/v1/chat/completions，且尾斜杠被剥`**
2. **`请求头必须含 x-opencode-session 且是合法 UUID`**（这是实测的 400 MissingSessionID 防线）
3. **`max_tokens 预算放大：传入 maxTokens:300 → 下发 1200`**（`300*4`），且 ≥ 1024
4. **`未传 maxTokens → 下发 1024`**
5. **`非流式响应：reasoning_content 被忽略，返回 content`**——响应体 `{"choices":[{"message":{"content":"答案","reasoning_content":"思考很长很长"}}]}` → `'答案'`
6. **`content 为空 → 抛错且消息提示 reasoning 可能占满预算`**
7. `sessionId 复用：两次 chat 传同一 sessionId → 两次请求头一致；不传 → 两次请求头不同`
8. `HTTP 400 → 抛错，消息含状态码；响应体里的 sk- 被掩码`
9. `超时：fetchImpl 永不 resolve → 抛超时错（用假 timer 或 timeoutMs=10）`
10. `chatStream：SSE 多行 → 依次产出 content 增量，reasoning 增量不产出`
11. `health：/v1/models 返回 200 → true；500 → false（不抛错）`

`apps/worker/src/notify/summary.spec.ts`：
1. `enabled=false → 原样返回，不调 LLM`
2. `llm=null → 原样返回（降级）`
3. `成功 → summary 字段为 LLM 输出（trim 后），且 maxTokens 传入 128`
4. `某个 revision 抛错 → 该条用原 message，其余不受影响，整体不抛错`
5. `成功摘要截断到 200 字`

- [x] **Step 3: 跑单测确认失败**

Run: `pnpm vitest run packages/llm-client apps/worker/src/notify/summary.spec.ts`
Expected: FAIL。

- [x] **Step 4: 实现**

按 `Produces` 实现 `src/sse.ts`、`src/client.ts`、`src/index.ts`；`summary.ts` 调 `llm.chat({ system:'你是提交摘要助手，只输出一句话中文摘要', user: <message>, maxTokens: 128 })`（128×4=512 下发）。`notify.processor.ts` 在 `renderBatch` 之前：读项目 `llm_summary_enabled`，为真则 `revs = await summarizeCommits(revs, { llm, enabled: true })`，并把摘要放进 markdown 的摘要行（原 message 仍保留在"原始信息"里，标注"AI 摘要仅供参考"——设计 §10 的"摘要仅作参考展示"）。
`apps/worker/package.json` 追加 `"@kb/llm-client": "workspace:*"`（白名单 12）。

- [x] **Step 5: 跑测试确认通过**

Run: `pnpm vitest run packages/llm-client apps/worker/src/notify && pnpm test:unit && pnpm -r build`
Expected: 全绿。

- [x] **Step 6: 真实端点冒烟（一次，验证实测事实）**

```bash
# 用仓库根 .env 里的 KB_LLM_* 真调一次；记录到 T22 文档
KB_IT=1 pnpm vitest run apps/worker/test/llm-smoke.int.spec.ts --no-file-parallelism
```
新建 `apps/worker/test/llm-smoke.int.spec.ts`：`describe.skipIf(!RUN || !process.env.KB_LLM_BASE_URL)`，断言 `health()===true`、`chat({user:'用一句话说明什么是代码索引', maxTokens:300})` 返回非空字符串（**不要断言具体内容**）。若失败，在 T22 文档里据实记录（设计 §10 已把"LLM 质量"列为非验收依据）。

- [x] **Step 7: 勾选并提交**（Task 11：由协调者验收后勾选并提交）

勾选 tasks.md `3.3`。

```bash
git add packages/llm-client apps/worker/src/notify apps/worker/test/llm-smoke.int.spec.ts apps/worker/package.json vitest.config.ts openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(llm): 新增 @kb/llm-client 适配层（x-opencode-session/预算 4× 放大/reasoning 分离）与 LLM 提交摘要

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 12: 评审状态机 transition + 权限矩阵

**Files:**
- Create: `apps/api/src/reviews/{reviews.service.ts,reviews.controller.ts,reviews.module.ts,state-machine.ts,types.ts}`
- Modify: `apps/api/src/app.module.ts`
- Test: `apps/api/src/reviews/state-machine.spec.ts`、`apps/api/test/reviews-state.int.spec.ts`

**Interfaces:**
- Consumes: T2 的 `ReviewEntity`/`ReviewCommentEntity`
- Produces:
  ```ts
  // state-machine.ts（纯函数，无 IO）
  export type TransitionTarget = 'reviewing' | 'approved' | 'rejected';
  /** 允许的流转：pending→reviewing|approved|rejected；reviewing→approved|rejected；终态→任何（拒绝） */
  export function canTransition(from: ReviewStatus, to: TransitionTarget): boolean
  /** 依次落 status/decided_at/decided_by 的补丁（纯函数） */
  export function transitionPatch(from: ReviewStatus, to: TransitionTarget, actorId: number, at: Date): Partial<ReviewEntity>

  // reviews.service.ts —— 状态流转的**唯一出口**
  @Injectable() export class ReviewsService {
    /** 权限强制在服务层，不在控制器：
     *  - 评审不存在 → 404
     *  - actor 不是 assignee_ids 成员且不是 admin → 403「仅被指派评审人可操作」
     *  - canTransition 为 false → 409「状态不允许该流转」
     *  - 附带 comment 时同事务写入一条 source='human' 的整体评论
     *  - 到达终态后：移除 review-timeout job（T13 提供 queue；本任务先留可注入的 hook）
     */
    transition(reviewId: number, actorId: number, actorRole: UserRole, to: TransitionTarget, comment?: string): Promise<ReviewEntity>
  }
  ```
  权限矩阵（**集成用例逐格覆盖**，对应设计 §4.2）：指派人 ✓ / 非指派人 ✗(403) / admin ✓（即使不在 assignee 内）/ 未登录 401 / 评审不存在 404 / 终态再流转 409。
  REST：`POST /reviews/:id/transition` body `{ to, comment? }` → `ReviewEntity`（登录可读路由，权限在服务层判）。

- [x] **Step 1: 写失败单测 `state-machine.spec.ts`**

1. `canTransition('pending','reviewing'|'approved'|'rejected') 全为 true`
2. `canTransition('reviewing','approved'|'rejected') 为 true；('reviewing','reviewing') 为 false`
3. `canTransition('approved', *) 与 ('rejected', *) 全为 false`
4. `transitionPatch('pending','approved',7,new Date('2026-09-18T00:00:00Z'))` → `{ status:'approved', decidedAt:…, decidedBy:7 }`
5. `transitionPatch('pending','reviewing',7,…)` → `{ status:'reviewing' }`，**不含 decidedAt/decidedBy**（未终审不记决策人）

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/api/src/reviews/state-machine.spec.ts`
Expected: FAIL。

- [x] **Step 3: 写失败集成测试 `apps/api/test/reviews-state.int.spec.ts`**

骨架同 T4。beforeAll：3 个用户（`ra` 指派人 / `rb` 非指派人 / 用既有 `admin`）+ 1 项目 + 3 条 reviews（`pending`/`reviewing`/`approved`）。用例（权限矩阵逐格）：
1. `指派人 pending → reviewing：200，DB status=reviewing`
2. `指派人 pending → approved：200，decided_at/decided_by 落库，提交人收到站内信（T13 之后生效，本任务先断言 status）`
3. `pending → rejected（直接终审）：200`
4. `非指派人 rb 流转 → 403，且 DB status 未变`
5. `admin 流转（即使不在 assignee_ids）→ 200`
6. `未登录 → 401`
7. `review id 不存在 → 404`
8. `已 approved 再流转 → 409，且 status 未变`
9. `带 comment 流转：同事务多出一条 review_comments（source='human', author_id=actor, path/line 均 NULL）`
10. `流转后 status 与 ai_state 相互独立：approved 的评审 ai_state 仍可为 'pending'`

- [x] **Step 4: 跑集成测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/reviews-state.int.spec.ts --no-file-parallelism`
Expected: FAIL。

- [x] **Step 5: 实现**

- `state-machine.ts` 纯函数。
- `reviews.service.ts`：`transition()` 用 `ds.transaction()` 包裹（读行 → 权限 → `canTransition` → `UPDATE reviews` → 可选 `INSERT review_comments`）。actor 角色由控制器从 `req.session.userId` 查 `users.role` 传入（**不接受来自 body 的 role**）。
- `reviews.controller.ts`：`@Post(':id/transition')`，body 用 `class-transformer` + `class-validator` 的 DTO（`to` 限定三值，`comment` 可选 `@MaxLength(4000)`）。
- `reviews.module.ts` + `app.module.ts` 追加 `ReviewsModule`。

- [x] **Step 6: 跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/api/test/reviews-state.int.spec.ts --no-file-parallelism && pnpm vitest run apps/api/src/reviews && pnpm test:unit`
Expected: 全绿。

- [x] **Step 7: 提交（tasks.md 4.2 整条等 T15）**（Task 12：由协调者验收后勾选并提交）

```bash
git add apps/api/src/reviews apps/api/src/app.module.ts apps/api/test/reviews-state.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(reviews): 评审状态机与权限矩阵（transition 为唯一出口，仅指派人/admin）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 13: 自动建评审 + 路由规则引擎 + 超时提醒 + 结果回流

**Files:**
- Create: `apps/worker/src/review/routing.ts`、`apps/worker/src/review/review.processor.ts`、`apps/worker/src/review/timeout.processor.ts`、`apps/worker/src/review/review-worker.service.ts`
- Create: `apps/api/src/notifications/review-routes.controller.ts`、`apps/api/src/users/{users.controller.ts,users.service.ts,users.module.ts}`
- Modify: `apps/worker/src/app.module.ts`、`apps/api/src/notifications/notifications.module.ts`、`apps/api/src/app.module.ts`、`apps/api/src/reviews/reviews.service.ts`（接入终态取消超时 job）
- Test: `apps/worker/src/review/routing.spec.ts`、`apps/worker/test/review.int.spec.ts`、`apps/api/test/review-routes.int.spec.ts`

**Interfaces:**
- Consumes: T2 的 `ReviewEntity`/`ReviewRouteEntity`、T9 的 `matchPath`、T10 的 `NotifyProcessor.notifyUsers`、T12 的 `ReviewsService`
- Produces:
  ```ts
  // apps/worker/src/review/routing.ts（纯函数）
  export interface RouteRow { pattern: string; reviewerIds: number[]; priority: number }
  /** 按 priority 升序逐条匹配，**首个命中的规则**决定评审人；都不命中 → 返回 null（调用方用项目默认评审人）。
   *  不做人员并集（避免指派人爆炸）。priority 相同 → 按 id 升序稳定。 */
  export function routeReviewers(routes: RouteRow[], relPaths: string[]): number[] | null

  // apps/worker/src/review/review.processor.ts
  export interface ReviewDeps {
    ds: DataSource;
    notify: NotifyProcessor;
    timeoutQueue: Queue<ReviewTimeoutJobData>;
    aiQueue: Queue<AiReviewJobData> | null;   // T19 注入；T13 先允许 null
  }
  export interface ReviewRunResult { created: number[]; existing: number[]; skipped: boolean }
  export class ReviewProcessor {
    runBatch(projectId: number, revisions: number[], batchId: string): Promise<ReviewRunResult>
  }
  // 每个新 revision：projects.auto_review=false → 直接跳过（skipped=true，写审计 review/info{reason:'auto_review_disabled'}）
  // ① SELECT changed_files FROM commits → 相对路径集合（已是项目相对路径）
  // ② routeReviewers(routes, files) → assigneeIds；null → projects.default_reviewer_ids ?? []
  // ③ INSERT INTO reviews (project_id, revision, status, assignee_ids, default_reviewer_ids, ai_state, ai_engine)
  //    VALUES (…, 'pending', …, …, <ai_review_enabled ? 'pending' : 'unavailable'>, <ai_engine>)
  //    ON CONFLICT (project_id, revision) DO NOTHING RETURNING id —— 冲突即"已存在"，不重复建、不重复通知
  // ④ 新建成功才：投递 delayed job（jobId=reviewTimeoutJobId(id), delay=timeoutHours*3600e3, removeOnComplete:true）
  //    并把 escalate 的第二次提醒也预排在 delay=(timeout+escalate) 上（同一 jobId 不允许两个 → 用
  //    `${jobId}:escalate` 后缀作为第二个 job 的 jobId；评审终态时两个都要移除）
  // ⑤ 给 assigneeIds 发指派通知：notify.notifyUsers(projectId, assigneeIds, msg, `/reviews/{id}`)，level='info'
  // ⑥ aiQueue 存在且 ai_review_enabled → 入队 aiReviewJobId(id)

  // apps/worker/src/review/timeout.processor.ts
  export class TimeoutProcessor {
    /** escalate=false → 提醒评审人；escalate=true → 升级提醒 admin（最多一次）。不自动改状态。 */
    run(reviewId: number, escalate: boolean): Promise<void>
    /** 若 review 已到终态 → 什么都不做 */
  }

  // apps/api/src/users/users.service.ts
  @Injectable() export class UsersService {
    list(q?: string): Promise<Array<{ id: number; username: string; role: UserRole }>>
  }
  // apps/api/src/notifications/review-routes.controller.ts（@Roles('admin')）
  //   GET  /admin/projects/:id/review-routes → RouteRow[]
  //   PUT  /admin/projects/:id/review-routes body { routes: Array<{pattern, reviewerIds, priority}> } → 整体替换（事务内 DELETE+INSERT）
  ```
  **结果回流（设计 §4.5）**：评审到达终态时通知**提交人**——`commits.author` 与 `users.username` **精确匹配**（大小写敏感，与 svn 用户名一致才映射）；映射不到 → 只写站内信给 admin 并写审计 `review/info{reason:'author-unmapped', author}`（对应设计 §7 最后一行）。实现位置：`ReviewsService.transition()` 到达终态后调用一个可注入的 `afterDecision` 回调（worker 侧不参与；api 侧直接 `NotificationsService.write` + 复用 T10 的渠道投递面——**api 侧不建渠道实现**，只写站内信，渠道推送交给 worker 的 `notifyUsers`：因此 `transition()` 在终态时向 Redis 投一个"通知提交人"的轻量事件？）

  > **口径澄清（执行者按此做）**：为避免 api 侧持有渠道凭据解密能力（设计 §3.2 明确"解密只在 worker"），`transition()` 到达终态后**只做两件事**：① 取消两个 review-timeout job（经注入的 `Queue`）；② 向 `QUEUE_NOTIFY` 投一个 `NotifyJobData` 变体 `{ projectId, revisions: [revision], batchId: 'review-done:<id>' }` 并在 notify 任务的 data 里加 `direct: { userIds: [authorId], title, body, link, level }` 字段。为此 T1 的 `NotifyJobData` 在本任务**追加可选字段** `direct?: { userIds: number[]; title: string; body: string; link: string | null; level: NotifyLevel }`；worker 的 notify 处理器若 `data.direct` 存在 → 走 `notifyUsers` 分支而非订阅广播。**这是本任务对 T1/T10 的接口扩展，两处都要改并补单测。**

- [x] **Step 1: 写失败单测 `routing.spec.ts`**

1. `单条规则命中：[{pattern:'driver/**',reviewerIds:[1,2],priority:10}] + ['driver/a.c'] → [1,2]`
2. `首命中优先：规则 A(priority 1, 不命中) / B(priority 2, 命中) / C(priority 3, 也命中) → 取 B`（测 spec `code-review-workflow` 场景 3）
3. `priority 平局按 id 升序稳定`
4. `都不命中 → null`（调用方回落到项目默认评审人）
5. `多个文件命中多条规则 → 仍是"优先级最高的一条"，**不做并集**`
6. `空 routes 或空 files → null`
7. `reviewerIds 为空数组的规则视为命中但指派为空 → 返回 []（区别于 null）`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/worker/src/review/routing.spec.ts`
Expected: FAIL。

- [x] **Step 3: 写失败集成测试**

`apps/worker/test/review.int.spec.ts`（骨架同 T5）：
1. `auto_review=true + 路由命中 → 建 pending 评审、assignee_ids 为规则指定人、评审人收到站内信`
2. `auto_review=true + 都不命中 → 用 projects.default_reviewer_ids；default 为 NULL → assignee_ids 为空数组（不报错）`
3. `auto_review=false → 不建评审，审计 review/info{reason:'auto_review_disabled'}`
4. `同一 revision 重复跑 → ON CONFLICT DO NOTHING：仍只有 1 条评审、指派通知只发 1 次`
5. `超时提醒（短时限）：把 review_timeout_hours 设为不可能的低值（用 `REVIEW_TIMEOUT_MIN_MS=1000` 的测试环境变量或直接构造 delay=1000 的 job）→ TimeoutProcessor.run(id,false) 被触发，评审人收到提醒；再 run(id,true) 升级提醒 admin`
6. `评审已终态后 TimeoutProcessor.run → 不产生任何通知`
7. `结果回流：commits.author 等于某用户名 → 该用户收到站内信；author 不在平台 → 只给 admin 写站内信 + 审计 author-unmapped`
8. `结果回流经 notify 队列：断言入队的 NotifyJobData 含 direct.userIds=[提交人 id]`

`apps/api/test/review-routes.int.spec.ts`：
1. `PUT 整体替换：先写 2 条再写 1 条 → DB 只剩 1 条`
2. `pattern 非法（含 '['）→ 400`
3. `reviewerIds 含不存在的用户 id → 400（中文错误）`
4. `非 admin → 403`；`GET 普通 user → 403`
5. `GET /admin/users?q=ra → 返回匹配用户，字段仅 id/username/role（无 password_hash）`

- [x] **Step 4: 跑测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/worker/test/review.int.spec.ts apps/api/test/review-routes.int.spec.ts --no-file-parallelism`
Expected: FAIL。

- [x] **Step 5: 实现**

按 `Produces` 实现；同时改 `apps/api/src/reviews/reviews.service.ts`（追加终态后的 `cancelTimeouts` + 投递 notify 的 `direct` job，并在 `reviews.module.ts` 里自有 `Queue`/`SyncQueueService` 同款自持实例——**BullMQ 同名 Queue 多实例安全**，沿用 change 3 的 `HistoryModule` 做法）；改 `packages/shared/src/dto.ts` 的 `NotifyJobData` 追加 `direct?`；改 `apps/worker/src/notify/notify.processor.ts` 识别 `direct` 分支并补一条单测（`direct 存在时不走订阅广播`）。

- [x] **Step 6: 跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/worker/test/review.int.spec.ts apps/api/test/review-routes.int.spec.ts --no-file-parallelism && pnpm vitest run apps/worker/src apps/api/src && pnpm test:unit && pnpm -r build`
Expected: 全绿。

- [x] **Step 7: 勾选并提交**（Task 13：由协调者验收后勾选并提交）

勾选 tasks.md `4.4`。

```bash
git add apps/worker/src apps/worker/test/review.int.spec.ts apps/api/src apps/api/test/review-routes.int.spec.ts packages/shared/src/dto.ts openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(review): 自动建评审、路由规则引擎、超时提醒（可升级）与结果回流

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 14: 行级评论 API（含 source=ai 共用写入面）

**Files:**
- Modify: `apps/api/src/reviews/{reviews.service.ts,reviews.controller.ts}`（追加评论读写）
- Create: `apps/api/src/reviews/review-comments.service.ts`
- Test: `apps/api/test/review-comments.int.spec.ts`

**Interfaces:**
- Consumes: T2 的 `ReviewCommentEntity`、T12 的评审读取
- Produces:
  ```ts
  export interface ReviewCommentView {
    id: number; path: string | null; line: number | null; body: string;
    authorId: number | null; authorName: string | null;   // AI 评论为 null
    source: 'human' | 'ai'; engine: string | null; createdAt: string;
  }
  export interface ReviewDetailView {
    review: { id; projectId; revision; status; assigneeIds; defaultReviewerIds; createdAt; decidedAt; decidedBy; aiState; aiEngine; aiError };
    changedFiles: string[];
    impact: CommitImpact | null;
  }
  @Injectable() export class ReviewCommentsService {
    list(reviewId: number): Promise<ReviewCommentView[]>            // 按 id 升序；JOIN users 取 authorName
    /** 人工评论：校验 review 存在、path/line 同空或同非空、body 非空且 ≤4000；**不调用 transition** */
    addHuman(reviewId: number, authorId: number, input: { path?: string; line?: number; body: string }): Promise<ReviewCommentView>
    /** AI 评论共用写入面：authorId 强制为 NULL、source='ai'、engine 必填（T19 调用）；
     *  path/line 可空；**绝不触发 transition**（AI 无状态变更权） */
    addAi(reviewId: number, engine: string, findings: Finding[]): Promise<ReviewCommentView[]>
  }
  ```
  REST：
  - `GET /reviews/:id` → `ReviewDetailView`（评审不存在 → 404；登录可读）
  - `GET /reviews/:id/comments` → `ReviewCommentView[]`
  - `POST /reviews/:id/comments` body `{ path?, line?, body }` → `ReviewCommentView`（201）
  - `GET /reviews/:id/diff` → `DiffFile[]`（复用 change 3 的 `parseUnifiedDiff` + `SvnClient.diff`；实现方式：**复用 `HistoryService.commitDiff(projectId, revision)`**——它是 `apps/api/src/history` 的既有公开方法，直接注入 `HistoryService` 即可，不改它）

- [x] **Step 1: 写失败集成测试 `apps/api/test/review-comments.int.spec.ts`**

骨架同 T4；`SvnClient.diff` 通过给项目配 `svn_url` 指向 `svnadmin` 临时仓库来提供真实 diff（照抄 `history-diff.int.spec.ts`）。用例：
1. `GET /reviews/:id 返回 review + changedFiles（来自 commits.changed_files）+ impact（来自 commits.impact，未计算为 null）`
2. `GET /reviews/:id/diff 返回真实解析后的 DiffFile[]`（断言文件数与 hunk 数）
3. `POST 行级评论：path='src/a.c', line=3 → 201，DB 落库，authorName 为当前用户`
4. `POST 整体评论（path/line 都省略）→ 201`
5. `只给 path 不给 line → 400 中文错误`（CHECK 与 DTO 双重防线）
6. `body 为空 → 400；body 超 4000 字 → 400`
7. `GET comments 按 id 升序，含 AI 与人工混排，AI 的 authorName 为 null、engine 有值`
8. `POST 评论**不改变** review.status`（添加评论后 status 仍为 pending——注意：设计 §4.2 说"首次评论"可触发 pending→reviewing，但那是**显式流转**（评审人点"开始评审"）的职责；本任务只在 transition 里做。这里断言"纯加评论不改状态"）
9. `review 不存在 → 404`；`未登录 → 401`
10. `addAi 写入：author_id 为 NULL、source='ai'、engine='llm-rag'；且 review.status 不变、ai_state 不变`（T19 的断言在此先建好 API 侧证据）

- [x] **Step 2: 跑集成测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/review-comments.int.spec.ts --no-file-parallelism`
Expected: FAIL。

- [x] **Step 3: 实现**

按 `Produces` 实现。`reviews.module.ts` 的 `providers` 追加 `ReviewCommentsService` 与 `HistoryService`+`SyncQueueService`（HistoryModule 未 export → 自持实例，沿用既有做法）。**不改 `apps/api/src/history/*`**。

- [x] **Step 4: 跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/api/test/review-comments.int.spec.ts --no-file-parallelism && pnpm test:unit`
Expected: 全绿。

- [x] **Step 5: 提交（tasks.md 4.3 等 T15）**（Task 14：由协调者验收后勾选并提交）

```bash
git add apps/api/src/reviews apps/api/test/review-comments.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(reviews): 行级评论 API 与评审详情（含 AI 评论共用写入面）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 15: web 评审列表页 + 评审详情页

**Files:**
- Create: `apps/web/src/views/ReviewListView.vue`、`apps/web/src/views/ReviewDetailView.vue`、`apps/web/src/components/ReviewCommentList.vue`
- Modify: `apps/web/src/api.ts`、`apps/web/src/routes.ts`、`apps/web/src/App.vue`
- Test: `apps/web/src/routes.spec.ts`（既有文件追加断言——**白名单外**，见下）

**Interfaces:**
- Consumes: T7 的 `ImpactPanel.vue` 与 `CommitImpact` 类型、T14 的 `ReviewDetailView`/`ReviewCommentView`、change 3 的 `DiffViewer.vue`/`DiffFileDto`
- Produces:
  ```ts
  // apps/web/src/api.ts 追加
  export interface ReviewListItem { id: number; projectId: number; revision: number; status: string; assigneeIds: number[]; aiState: string; createdAt: string; projectName: string; author: string; module: string | null }
  export interface ReviewsPage { total: number; page: number; pageSize: number; items: ReviewListItem[] }
  export interface ReviewDetail { review: {...}; changedFiles: string[]; impact: CommitImpact | null }
  export interface ReviewComment { id; path: string | null; line: number | null; body: string; authorId: number | null; authorName: string | null; source: 'human'|'ai'; engine: string | null; createdAt: string }
  export function fetchReviews(p: { projectId?: number; status?: string; mine?: boolean; page: number; pageSize: number }): Promise<ReviewsPage>
  export function fetchReview(id: number): Promise<ReviewDetail>
  export function fetchReviewDiff(id: number): Promise<DiffFileDto[]>
  export function fetchReviewComments(id: number): Promise<ReviewComment[]>
  export function addReviewComment(id: number, body: { path?: string; line?: number; body: string }): Promise<ReviewComment>
  export function transitionReview(id: number, to: 'reviewing'|'approved'|'rejected', comment?: string): Promise<void>
  ```
  > **需要补一个列表 API**：T14 只做了详情/评论。本任务追加 `GET /reviews?projectId=&status=&mine=&page=&pageSize=`（`ReviewsService.list()`，`mine=true` → `assignee_ids @> ARRAY[当前用户]`）与 `GET /reviews` 对应的 `ReviewsService.list()`；列表项 JOIN `projects`/`commits` 取 `projectName`/`author`。**这是 T14 → T15 的接口补充，属于 T14 的服务文件追加（同任务白名单内的新文件）。**
  `routes.ts` 追加：`{ path: '/reviews', component: () => import('./views/ReviewListView.vue') }`、`{ path: '/reviews/:id', component: () => import('./views/ReviewDetailView.vue') }`（**都必须在 `/browse/...` 通配之前**——vue-router 4 按注册顺序匹配）。
  `App.vue` 导航追加 `<router-link to="/reviews">评审</router-link>`。
  页面要点（照设计 §6）：
  - 列表：按项目/状态过滤；「待我评审」开关（`mine=true`）置顶；表格列 = 项目/修订/状态 tag/AI 状态 tag/提交人/创建时间；点击进详情。
  - 详情：`DiffViewer` 展示 diff（**不改 DiffViewer 组件**）；`ImpactPanel` 展示影响面；评论列表分两组（AI 意见区在前、显著标注 `AI 生成（engine）` + `el-alert type="warning"`；人工意见区在后）；点击 diff 行 → 打开评论输入框并带上 `{path, line}`（用 `DiffViewer` 的行号列做锚点：在详情页用一层覆盖组件 `ReviewCommentList` 的"逐行锚点"面板实现，**不修改 DiffViewer**）；状态操作按钮（通过 / 驳回 / 开始评审）按 `assigneeIds.includes(me) || me.role==='admin'` 显隐，**且服务端仍强制**（客户端显隐只是体验，403 由 T12 保证）。

- [x] **Step 1: 写失败测试（web 路由断言）**

`apps/web/src/routes.spec.ts` 是 change 3 的既有文件——本任务**追加**两条断言（白名单外的最小追加，需在 commit message 里说明）：
1. `'/reviews' 匹配 ReviewListView`
2. `'/reviews/12' 匹配 ReviewDetailView 且 params.id === '12'`
3. `'/browse/surveillance/fgv100/app/a.c' 仍匹配 BrowseView（不被 /reviews 抢）`
4. `'/reviews' 在路由表中排在 '/browse/...' 之前`（顺序断言）

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run apps/web/src/routes.spec.ts`
Expected: FAIL（无 `/reviews` 记录）。

- [x] **Step 3: 实现 api.ts 追加、routes.ts 追加、两个页面与评论组件**

按 `Produces` 实现。列表 API 的服务端追加写在 `apps/api/src/reviews/reviews.service.ts` 与 `reviews.controller.ts`（同任务新增文件）。

- [x] **Step 4: 构建与测试验收**

```bash
pnpm vitest run apps/web && pnpm test:unit
pnpm --filter @kb/web build          # vue-tsc + vite build
KB_IT=1 pnpm vitest run apps/api/test/review-comments.int.spec.ts --no-file-parallelism   # 列表 API 的新用例
```
Expected: 全绿。浏览器交互与渲染**不**做机器验证（沿用本仓既有 E2E 标准：REST 驱动 + 构建产物 + 路由断言，UI 为同一 REST 的前端呈现），在 T21/T22 的文档"已知限制"里显式列出。

- [x] **Step 5: 勾选并提交**（Task 15：由协调者验收后勾选并提交）

勾选 tasks.md `4.2`、`4.3`（整条）。

```bash
git add apps/web/src apps/api/src/reviews apps/api/test/review-comments.int.spec.ts openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(web): 评审列表页与详情页（DiffViewer 复用 + 行级评论锚定 + AI 意见标注 + 权限显隐）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---


**⚠️ 来自 T7 的两条必办（审查者要求落到权威文档，勿只留在 T7 报告里）**：
1. **必须挂载 `ImpactPanel` 并接 `fetchCommitImpact()`**：T7 交付的组件与取数函数在生产路径**无调用方**；「组件已交付但永远没人用」不会让任何测试失败。除挂载外，**要用测试确认它真被渲染**（人眼冒烟不算）。
2. **两种降级语义不同构，勿混**：影响面接口**恒 200**（`impact IS NULL` → 合成 `level:'unavailable'` + `reason:'尚未计算'`）；diff 接口 svn 不可达时 **503**。同页并存时需分别呈现，不要让影响面的 200 掩盖 diff 的 503。
### Task 16: web 订阅设置页 + 通知中心（含站内信读取/已读 API）

**Files:**
- Create: `apps/web/src/views/SubscriptionsView.vue`、`apps/web/src/views/NotificationsView.vue`
- Create: `apps/api/src/notifications/notifications-center.controller.ts`（`GET/POST` 读取与已读）
- Modify: `apps/api/src/notifications/{notifications.service.ts,notifications.module.ts}`、`apps/web/src/api.ts`、`apps/web/src/routes.ts`、`apps/web/src/App.vue`
- Test: `apps/api/test/notifications-center.int.spec.ts`、`apps/web/src/routes.spec.ts`（追加）

**Interfaces:**
- Consumes: T10 的订阅/偏好 API、T8 的 `NotificationsService.write`
- Produces:
  ```ts
  // notifications.service.ts 追加
  list(userId: number, f: { page: number; pageSize: number; unreadOnly?: boolean }): Promise<{ total: number; page: number; pageSize: number; unread: number; items: NotificationView[] }>
  markRead(userId: number, id: number): Promise<void>       // 非本人 → 404
  markAllRead(userId: number): Promise<number>
  export interface NotificationView { id: number; title: string; body: string; link: string | null; level: NotifyLevel; readAt: string | null; createdAt: string; projectId: number | null }
  // REST（登录可读，用户 id 一律取 session）
  //   GET   /notifications?page=&pageSize=&unreadOnly=   → 上面的分页对象（pageSize 钳位 [1,100] 默认 20）
  //   POST  /notifications/:id/read                      → 204
  //   POST  /notifications/read-all                      → { updated: number }
  ```
  web：`/settings/subscriptions`（项目下拉 + 路径 pattern 输入 + 企微/钉钉/邮箱地址三项 + 我的订阅列表可删）、`/notifications`（列表 + 未读高亮 + 「全部已读」+ 点击跳 `link`）。导航追加「通知」（带未读数角标，`el-badge`）。

- [x] **Step 1: 写失败集成测试 `apps/api/test/notifications-center.int.spec.ts`**

骨架同 T4。用例：
1. `GET 分页：插 25 条 → 第 1 页 20 条、total=25、unread=25`
2. `unreadOnly=true → 只回未读`
3. `POST :id/read → 204 且 read_at 落库；unread 减 1`
4. `POST 他人的通知已读 → 404`
5. `POST read-all → updated 等于本人未读数，不影响他人`
6. `pageSize 超 100 → 钳位到 100`
7. `未登录 → 401`；`普通 user 只看到自己的通知（插两个用户各 3 条 → 各自只读到 3 条）`

- [x] **Step 2: 跑集成测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/notifications-center.int.spec.ts --no-file-parallelism`
Expected: FAIL。

- [x] **Step 3: 实现 API**

按 `Produces` 实现；`notifications.module.ts` 追加 `NotificationsCenterController`。

- [x] **Step 4: 实现 web 两页**

`apps/web/src/api.ts` 追加 `NotificationView`/`NotificationPage` 与 `fetchNotifications`/`markNotificationRead`/`markAllNotificationsRead`/订阅与偏好相关函数（T10 的端点在 T10 已实现，本任务补前端调用）。`routes.ts` 追加两条路由（`/settings/subscriptions`、`/notifications`）；`App.vue` 追加导航与未读角标（`watchEffect` 拉一次 `unreadOnly` 的 `unread` 数即可，不做轮询）。

- [x] **Step 5: 构建与测试验收**

```bash
KB_IT=1 pnpm vitest run apps/api/test/notifications-center.int.spec.ts apps/api/test/subscriptions.int.spec.ts --no-file-parallelism
pnpm vitest run apps/web && pnpm test:unit
pnpm --filter @kb/web build
```
Expected: 全绿。

- [x] **Step 6: 勾选并提交**（Task 16：由协调者验收后勾选并提交）

勾选 tasks.md `4.5`（整条）。

```bash
git add apps/api/src/notifications apps/api/test/notifications-center.int.spec.ts apps/web/src openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(web): 订阅设置页与通知中心（含站内信分页/已读 API）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 17: AIReviewer 抽象 + llm-rag 实现

**Files:**
- Create: `packages/shared/src/ai.ts`（`ReviewInput`/`Finding`/`AIReviewer`/`ContextSnippet`）、`packages/shared/src/ai.spec.ts`
- Create: `apps/worker/src/ai/{budget.ts,llm-rag.reviewer.ts,parse-findings.ts}`
- Modify: `packages/shared/src/index.ts`
- Test: `apps/worker/src/ai/{budget.spec.ts,parse-findings.spec.ts,llm-rag.reviewer.spec.ts}`

**Interfaces:**
- Consumes: T6 的 `CommitImpact`/`DiffFile`、T11 的 `LlmClient`
- Produces:
  ```ts
  // packages/shared/src/ai.ts
  export interface ContextSnippet { path: string; line: number; text: string }
  export interface ReviewInput { diff: DiffFile[]; impact: CommitImpact; context: ContextSnippet[]; projectId: number }
  export interface Finding { path: string; line: number | null; severity: 'info' | 'warn' | 'error'; message: string; evidence?: string }
  export interface AIReviewer { readonly engine: string; review(input: ReviewInput): Promise<Finding[]>; health(): Promise<boolean> }

  // apps/worker/src/ai/budget.ts（纯函数）
  /** 符号源码优先级：变更符号 > 调用方 > 其余相关；超预算按该优先级裁剪，返回 { picked, dropped } */
  export function pickContext(snippets: ContextSnippet[], budgetChars: number): { picked: ContextSnippet[]; dropped: number }
  /** diff 按「文件 -> hunk」顺序累积，超预算截断（保留文件头，截断处插入 `…（已截断）`），返回纯文本 */
  export function flattenDiff(files: DiffFile[], budgetChars: number): string

  // apps/worker/src/ai/parse-findings.ts（纯函数）
  /** 从 LLM 文本里抠出 JSON 数组（容忍 ```json 围栏、前后寒暄），逐项校验字段；非法项丢弃并计数 */
  export function parseFindings(raw: string): { findings: Finding[]; dropped: number }

  // apps/worker/src/ai/llm-rag.reviewer.ts
  export class LlmRagReviewer implements AIReviewer {
    readonly engine = 'llm-rag';
    constructor(deps: { llm: LlmClient | null; contextBudget: number; diffBudget: number; contextProvider: (input: ReviewInput) => Promise<ContextSnippet[]> });
    review(input: ReviewInput): Promise<Finding[]>;
    health(): Promise<boolean>;
  }
  ```
  **llm-rag 行为（照抄设计 §5.2）**：
  1. 上下文 = `flattenDiff(input.diff, diffBudget)` + 影响面摘要（`changed symbol → callers` 文本）+ `contextProvider(input)` 取回的源码片段（`pickContext(snippets, contextBudget)`，符号源码优先）。
  2. prompt 强约束：system = 「你是资深代码评审员。**仅基于给定上下文**逐条给出结构化 Finding，找不到问题就返回空数组 `[]`。只输出 JSON 数组，不要解释。」；user = 「上下文：<...>\n请输出 Finding 数组，每项字段 `path`/`line`/`severity`(info|warn|error)/`message`/`evidence`(可选)。」
  3. `llm.chat({ system, user, maxTokens: 800 })`（800×4=3200 下发，足够 reasoning + 结构化输出）。
  4. `parseFindings` 解析；**解析失败或 findings 为空且 raw 非 `[]` → 重试一次**（同一 sessionId）；仍失败 → 抛错（由 T19 落到 `ai_state='unavailable'`）。
  5. `path`/`line` 校验：`line` 必须落在该文件 diff 的变更行区间内，否则置 `line=null`（避免 AI 幻觉行号锚到错误位置）。
  6. `health()` = `llm?.health() ?? false`；`llm === null` → `review()` 直接抛 `'未配置 LLM 端点'`。
  `contextProvider`（生产实现放在 T19 的 ai-review 处理器里）：用与 T6 相同的 `SqliteNodeLookup` 思路，按 impact 里的 `ImpactSymbol` 取符号源码——**简化实现**：T6 的 `NodeRow` 已有 `name/file_path/start_line/end_line`，但没有源码文本。因此新增一个只读查询：`SELECT * FROM nodes` 不够（无源码列）；**改用 `codegraph node <symbol> -p <dir>` 取带行号的源码**（该命令存在，输出可视化文本，见 `codegraph node --help`）。为控制风险：`contextProvider` 的 CLI 调用失败一律返回 `[]`（上下文可空，不阻塞初审）。

- [x] **Step 1: 写失败单测**

`packages/shared/src/ai.spec.ts`：类型用例（一个 fake `AIReviewer` 满足接口即可，断言 `engine` 与返回 `Finding[]`）。

`apps/worker/src/ai/budget.spec.ts`：
1. `pickContext：预算充裕 → 全部 picked、dropped=0`
2. `pickContext：预算只够 2 条 → 优先保留变更符号（标记为变更符号的）与调用方，其余 dropped 计数正确`
3. `flattenDiff：多文件多 hunk 输出含 'Index: <path>' 与 '@@ … @@' 头`
4. `flattenDiff：超预算时截断并插入 '…（已截断）'，且不截出半个 hunk 头`
5. `flattenDiff：空 diff → 空串`

`apps/worker/src/ai/parse-findings.spec.ts`：
1. `纯 JSON 数组 → 全部解析`
2. ```` ```json … ``` 围栏 → 正确抠出 ````
3. `前后有寒暄文字 → 仍能抠出数组`
4. `字段非法（severity='fatal'）→ 该项被丢弃，dropped=1`
5. `非 JSON → 抛错`
6. `裸 '[]' → findings=[] 且不抛错`（**这是"找不到问题"的合法答案，不能当解析失败**）

`apps/worker/src/ai/llm-rag.reviewer.spec.ts`（fake LlmClient）：
1. **`prompt 只含给定上下文：system 含"仅基于给定上下文"，user 含 flattenDiff 的产物片段`**
2. `正常返回 2 条 Finding → 原样通过`
3. `返回 '[]' → 返回 []，不重试`
4. `第一次返回非 JSON、第二次返回合法 JSON → 重试 1 次后成功（llm.chat 被调用 2 次）`
5. `两次都失败 → 抛错`
6. **`line 越界（不在该文件变更行区间内）→ 该项 line 被置 null`**
7. `diff 超预算 → user prompt 里含"已截断"`
8. `llm=null → review() 抛 '未配置 LLM 端点'；health() === false`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run packages/shared/src/ai.spec.ts apps/worker/src/ai`
Expected: FAIL。

- [x] **Step 3: 实现**

按 `Produces` 实现；`packages/shared/src/index.ts` 追加 `export * from './ai';`。

- [x] **Step 4: 跑单测确认通过**

Run: `pnpm vitest run packages/shared apps/worker/src/ai && pnpm test:unit && pnpm -r build`
Expected: 全绿。

- [x] **Step 5: 勾选并提交**（Task 17：由协调者验收后勾选并提交）

勾选 tasks.md `5.1`。

```bash
git add packages/shared/src apps/worker/src/ai openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(ai): AIReviewer 抽象与 llm-rag 实现（上下文预算裁剪 + 结构化 Finding 解析重试降级）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 18: claude-headless 实现 + 健康检查 + 自动回退

**Files:**
- Create: `apps/worker/src/ai/{claude-headless.reviewer.ts,engine-registry.ts}`
- Test: `apps/worker/src/ai/{claude-headless.reviewer.spec.ts,engine-registry.spec.ts}`

**Interfaces:**
- Consumes: T17 的 `AIReviewer`/`ReviewInput`、T1 的 `PlatformConfig.claude`（`proxy`、`binary`）
- Produces:
  ```ts
  // claude-headless.reviewer.ts
  export class ClaudeHeadlessReviewer implements AIReviewer {
    readonly engine = 'claude-headless';
    constructor(deps: {
      workdir: string;                  // codegraph MCP 指向的项目索引目录
      proxy?: string;                   // KB_CLAUDE_HEADLESS_PROXY
      binary?: string;                  // KB_CLAUDE_BINARY，默认 'claude'
      run?: (args: string[], env: NodeJS.ProcessEnv) => Promise<string>;   // 注入点，默认 spawn
      timeoutMs?: number;               // 默认 300_000
    });
    review(input: ReviewInput): Promise<Finding[]>;
    health(): Promise<boolean>;
  }
  // 命令：<binary> -p <prompt> --output-format json --mcp-config <临时 JSON 文件>
  //   mcp-config 内容：{ "mcpServers": { "codegraph": { "command": "codegraph", "args": ["mcp", "--path", workdir] } } }
  //   （若本机 codegraph 无 `mcp` 子命令，退化为不带 --mcp-config 并写审计一次——
  //     T18 Step 3 有一次实测确认，据实选择，不要凭想象）
  // env：{ ...process.env, HTTP_PROXY/HTTPS_PROXY: proxy, NO_PROXY: '127.0.0.1,localhost' }
  // 输出解析：claude --output-format json 的 stdout 是 { result: string, … } → 对 result 复用 T17 的 parseFindings
  // health()：跑 `<binary> --version`（10s 超时），成功 true、失败 false（不抛错）

  // engine-registry.ts
  export interface EngineContext { workdir: string; llm: LlmClient | null; contextProvider: …; contextBudget; diffBudget; proxy?: string; binary?: string }
  export class EngineRegistry {
    constructor(ctx: EngineContext)
    /** 按项目配置取引擎；未知名 → 回退 llm-rag */
    get(engine: string): AIReviewer
    /** 健康探测 + 连续失败计数：claude-headless 连续 2 次失败 → 本进程内标记降级，get() 一律返回 llm-rag，
     *  并写审计 ai/error{ reason:'engine-fallback', engine:'claude-headless' } 与一条 level='alert' 的 admin 站内信（只发一次） */
    probe(engine: string): Promise<{ ok: boolean; fallback: boolean }>
  }
  ```
  **配置面（设计 §5.2 要求"出网代理与认证为配置项，认证前置说明写进管理端"）**：`KB_CLAUDE_HEADLESS_PROXY` 与 `KB_CLAUDE_BINARY` 已由 T1 读入 `PlatformConfig.claude`；管理端文案由 T22 的文档承载（本任务只保证配置可读、可注入、可探测）。

- [x] **Step 1: 写失败单测 `claude-headless.reviewer.spec.ts`**

用注入的 `run`（记录 `args`/`env`）。用例：
1. `命令形态：args 含 '-p'、prompt、'--output-format'、'json'`
2. `env 注入代理：proxy 存在时 HTTP_PROXY/HTTPS_PROXY 被设置，NO_PROXY 含 127.0.0.1`
3. `stdout 为 { result: "```json\n[…]```" } → 走 parseFindings 得到 Finding[]`
4. `stdout 非 JSON（CLI 报错文本）→ 抛错`
5. `run 抛错/超时 → 抛错（由 T19 落 ai_state='unavailable'）`
6. `health：run 返回版本号 → true；run 抛错 → false（不抛错）`
7. `workdir 被写进 mcp-config 的 args（用注入的临时目录断言文件内容含该路径）`

`engine-registry.spec.ts`：
1. `get('llm-rag') → LlmRagReviewer 实例；get('claude-headless') → ClaudeHeadlessReviewer 实例`
2. `get('unknown') → 回退 llm-rag（不抛错）`
3. `probe：连续 2 次 claude-headless 失败 → 第 3 次 get('claude-headless') 返回 LlmRagReviewer，且 fallback=true`
4. `probe：成功一次 → 计数清零，不降级`
5. `降级只告警一次（admin 站内信只写 1 条）`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/worker/src/ai/claude-headless.reviewer.spec.ts apps/worker/src/ai/engine-registry.spec.ts`
Expected: FAIL。

- [x] **Step 3: 实测确认 claude CLI 与 codegraph MCP 子命令的可用性（一次，据实记录）**

```bash
which claude && claude --version
codegraph mcp --help 2>&1 | head -20 ; echo "exit=$?"
```
- 若 `claude` 不在 PATH：**记录为已知限制**（设计 §10 已把 claude-headless 列为"未充分验证，仅冒烟，不作为验收依据"），实现里 `health()` 返回 false，所有单测仍用注入 `run` 通过；**不要**因此跳过本任务。
- 若 `codegraph mcp` 不存在：`mcp-config` 改为不传，写审计并在 T22 文档记录。
把两条实测输出贴进 T22 文档的"已知限制"。

- [x] **Step 4: 实现**

按 `Produces` 实现（`run` 默认实现用 `node:child_process.spawn` + 300s `SIGKILL` 超时，`LC_ALL: 'C.UTF-8'`，与既有 CLI 客户端同构）。

- [x] **Step 5: 跑单测确认通过**

Run: `pnpm vitest run apps/worker/src/ai && pnpm test:unit && pnpm -r build`
Expected: 全绿。

- [x] **Step 6: 勾选并提交**（Task 18：由协调者验收后勾选并提交）

勾选 tasks.md `5.2`。

```bash
git add apps/worker/src/ai openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(ai): claude-headless 引擎实现与引擎注册表（健康探测 + 连续失败自动回退告警）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 19: AI 意见落库 + ai-review 任务编排 + AI 无状态变更权断言

**Files:**
- Create: `apps/worker/src/ai/{ai-review.processor.ts,ai-review-worker.service.ts,context-provider.ts}`
- Modify: `apps/worker/src/review/review.processor.ts`（把 `aiQueue` 接上）、`apps/worker/src/app.module.ts`
- Test: `apps/worker/test/ai-review.int.spec.ts`

**Interfaces:**
- Consumes: T14 的 `ReviewCommentsService.addAi`（**worker 不能调 api**，因此本任务在 worker 侧直写 `review_comments`，**字段语义与 T14 的 `addAi` 完全一致**：`author_id=NULL`、`source='ai'`、`engine` 必填、`path/line` 可空）；T17/T18 的引擎
- Produces:
  ```ts
  // ai-review.processor.ts
  export interface AiReviewDeps {
    ds: DataSource;
    engines: EngineRegistry;
    contextProvider: (input: ReviewInput, workdir: string) => Promise<ContextSnippet[]>;
    loadDiff: (projectId: number, revision: number) => Promise<DiffFile[]>;   // 用 SvnClient.diff + parseUnifiedDiff + toProjectRelativePath
  }
  export class AiReviewProcessor {
    /** 幂等：ai_state 已是 'done' → 直接返回（重复投递不重复写评论） */
    run(reviewId: number): Promise<{ state: AiState; findings: number; error?: string }>
  }
  ```
  **编排**：
  1. `SELECT r.*, p.* FROM reviews r JOIN projects p ON … WHERE r.id=$1`；不存在 → 返回（不抛）。
  2. `ai_state === 'done'` → 直接返回（幂等）。`p.ai_review_enabled === false` → `UPDATE reviews SET ai_state='unavailable', ai_error='项目未启用 AI 初审'` 并返回。
  3. `UPDATE reviews SET ai_engine=$2`（按项目配置）→ `engines.probe(engine)`；`ok === false` → `ai_state='unavailable'` + `ai_error='引擎不可用：<engine>'` + **admin 告警站内信（level='alert'）+ 审计 `ai/error`**，返回（**不阻塞**，对应 spec `ai-reviewer` 场景「引擎故障降级」）。
  4. 组 `ReviewInput`：`diff = loadDiff(projectId, revision)`、`impact = commits.impact ?? { level:'unavailable', … }`、`context = contextProvider(...)`。
  5. `engine.review(input)` → `Finding[]`；逐条 `INSERT INTO review_comments (review_id, path, line, body, author_id, source, engine) VALUES ($1,$2,$3,$4,NULL,'ai',$5)`；**`body` = `message` + 可选 `\n\n依据：<evidence>`**；`path` 为空串时写 NULL；`line` 为 null 时两者都 NULL。
  6. 成功 → `UPDATE reviews SET ai_state='done', ai_error=NULL`；`findings` 条数为 0 也要记 `done`（"没找到问题"是合法结果）。
  7. 任一步抛错 → `UPDATE reviews SET ai_state='unavailable', ai_error=<前 500 字>` + admin 告警 + 审计 `ai/error`。**绝不 `UPDATE reviews SET status=…`**。
  8. **注释里显式写出**：`// 本处理器不调用 transition()：AI 无状态变更权（设计 §5.3）。`

- [x] **Step 1: 写失败集成测试 `apps/worker/test/ai-review.int.spec.ts`**

骨架同 T5。用 fake 引擎（`engine='fake'`，返回固定 Findings）注入 `EngineRegistry`（测试里直接构造带 fake 的 registry，或注入 `engines` 的替身）。用例：
1. `成功：ai_state='done'、review_comments 有 N 条 source='ai'、author_id 全为 NULL、engine='fake'`
2. **`status 仍为 'pending'`**——AI 无状态变更权（spec `ai-reviewer` 场景 1 的断言）
3. `幂等：同一 reviewId 跑两次 → comments 仍只有 N 条、ai_state 仍 'done'`
4. `引擎抛错 → ai_state='unavailable' + ai_error 非空 + admin 收到 level='alert' 站内信 + 审计 ai/error；**status 仍 'pending'**`
5. `项目 ai_review_enabled=false → ai_state='unavailable' + ai_error='项目未启用 AI 初审'，不建评论`
6. `Finding 的 line=null → review_comments 的 path/line 都为 NULL（整体意见）`
7. `Finding 的 path 为空串 → path 写 NULL`
8. `review 不存在 → 直接返回不抛错`
9. `engine.probe 返回 ok=false → 走降级分支，不调用 review()`
10. `与 T13 的接线：review 处理器建完评审且 ai_review_enabled → 入队 ai-review job，jobId='ai-review:<id>'`

- [x] **Step 2: 跑集成测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/worker/test/ai-review.int.spec.ts --no-file-parallelism`
Expected: FAIL。

- [x] **Step 3: 实现**

按 `Produces` 实现；`review.processor.ts` 的 `aiQueue` 接上真实队列；`app.module.ts` 追加 `AiReviewProcessor`/`AiReviewWorkerService`。`context-provider.ts` 用 `codegraph node <symbol> -p <workdir>` 取源码（失败返回 `[]`，写审计 `ai/info{reason:'context-unavailable'}`）。

- [x] **Step 4: 跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/worker/test/ai-review.int.spec.ts --no-file-parallelism && pnpm vitest run apps/worker/src && pnpm test:unit && pnpm -r build`
Expected: 全绿。

- [x] **Step 5: 勾选并提交**（Task 19：由协调者验收后勾选并提交）

勾选 tasks.md `5.3`。

```bash
git add apps/worker/src apps/worker/test/ai-review.int.spec.ts openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
feat(ai): ai-review 任务编排与 AI 意见落库（source=ai，AI 无状态变更权）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 20: 集成测试全闭环（svnadmin 临时仓库）

**Files:**
- Create: `apps/worker/test/full-loop.int.spec.ts`
- Modify: 无（本任务只加测试；若发现缺陷，按"实现任务"回到对应任务修，并在 commit message 里注明）

**Interfaces:**
- Consumes: T3–T19 的全部产物
- Produces: 一条能独立复现的"提交 → 影响面 → 一条聚合通知 → 自动建评审 → 权限矩阵 → 行级评论 → 超时提醒 → AI 初审（真实 llm-rag 一次 + 失败降级）"集成用例；作为 T21 之前的机器可验证证据

- [x] **Step 1: 写集成用例（**两路触发 + 一条通知 + 全闭环**）**

骨架：`svnadmin create` 临时仓库 + 真 PG(kb_test) + 真 Redis + 真 codegraph 项目（用 `CliCodegraphClient` 在临时 workdir 上 `init`，把小仓库的 2–3 个源文件索引进去，使 impact 有符号可命中）。fake 渠道（记录 `send` 调用次数）+ 真 llm-rag（仅在 `KB_LLM_BASE_URL` 存在时跑真实调用，否则跳过 AI 段并记录）。

用例（每条独立 `it`，共享 beforeAll 夹具）：
1. **`hook + 轮询两路并存：先 POST /hooks/svn/:id 唤醒再跑轮询 → 同一批 revision 只处理一次，游标只推进一次`**（对应 commit-watch-notify 场景 2）
2. **`聚合防轰炸：一次同步拉到 5 个 revision → fake 渠道的 send 恰好被调用 1 次，站内信恰好 1 条`**（对应场景 1）
3. **`路径订阅：只订阅 'src/other/**' 的用户在只改 'src/a.c' 的批次里不发通知、不写站内信`**（对应场景 2）
4. **`影响面：通知/评审页的 impact 含改动符号与调用方，且全部 url 形如 /browse/...`**（对应影响面场景 1）
5. **`降级：删掉临时 workdir 的 .codegraph/codegraph.db → impact level='unavailable'，通知里省略影响面段落，评审照常创建`**（对应影响面场景 2 + 设计 §7）
6. **`自动建评审 + 路由命中/未命中两例：建 driver/ 与 app/ 两条规则，分别提交只改 driver/ 与只改 other/ 的 revision → 前者指派规则人、后者回落到项目默认评审人`**（对应 code-review-workflow 场景 3）
7. **`权限矩阵：指派人 approve → 200；非指派人 → 403；admin → 200；未登录 → 401`**（对应场景 2）
8. **`行级评论：对 diff 某文件某行评论 → 落库、GET 可见、authorName 正确`**（对应场景 1）
9. **`超时提醒：把 review_timeout_hours 设到最小可测（直接构造 delay=1s 的 timeout job）→ 评审人收到提醒；再升级 → admin 收到提醒；评审状态未变`**（对应场景 4 + 设计 §7"不自动改状态"）
10. **`结果回流：作者（commits.author）在平台 → 收到终态通知；不在平台 → 只给 admin 站内信`**
11. **`llm-rag 真实调用一次 + 失败降级`**：真实调用段（`KB_IT=1` 且 `KB_LLM_BASE_URL` 存在）断言 `ai_state='done'` 且存在 `source='ai'` 的评论；失败降级段用 fake 引擎抛错断言 `ai_state='unavailable'` 且 `status` 仍 `pending`（对应 ai-reviewer 两场景）
12. **`静默时段：把项目 quiet_hours 设成覆盖"现在"的区间 → info 批次只写站内信不推送；同步失败产生的 alert 仍推送`**

- [x] **Step 2: 跑全闭环确认失败**

Run: `KB_IT=1 pnpm vitest run apps/worker/test/full-loop.int.spec.ts --no-file-parallelism`
Expected: 首轮 FAIL（缺少接线或夹具问题）。逐条修到全绿——**若暴露实现缺陷，回到对应计划任务修并在 commit message 里写明"T20 暴露的 <任务> 缺陷"**。

- [x] **Step 3: 全量回归（本 change 的机器可验证验收基线）**

```bash
pnpm -r build
pnpm test:unit
KB_IT=1 pnpm test:int
```
Expected: 全部通过。把三行输出（通过数/文件数）**原样**记入 T22 的文档。

- [x] **Step 4: 勾选并提交**（Task 20：由协调者验收后勾选并提交）

勾选 tasks.md `6.1`。

```bash
git add apps/worker/test/full-loop.int.spec.ts openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
test(it): 全链路集成测试（hook+轮询两路 → 一条聚合通知 → 评审闭环 → 超时提醒 → AI 初审降级）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 21: FGV100 真实提交全闭环实测

**Files:**
- Create: `docs/kb-platform/e2e-commit-notify-review.md`
- Modify: `openspec/changes/svn-commit-notify-review/tasks.md`

**Interfaces:**
- Consumes: T1–T20 全部产物；dev 环境（pg/redis/api/worker/web）
- Produces: 一份可复核的 E2E 记录 + 对 tasks.md `6.2` 的勾选依据

> **⚠️ 前置：本任务与用户的未决事项。** 设计 §10 明确记录："任务 6.2 若走真实 FGV100 提交，会永久写入共享分支历史且无法真正撤销；需用户明确覆写 `CLAUDE.md` 的 products/ 只读规则与执行方式（未决）"。**执行前必须先与用户确认执行方式**，并按用户选择走下面 A 或 B 之一。**严禁在执行者单方面判断下向共享仓库提交。**

- [x] **Step 1: 与用户确认执行方式（阻塞点，不得跳过）**

向用户提出二选一并等待答复：
- **方式 A（推荐，默认只读）**：平台侧只做**真实只读**闭环——用 FGV100 工作副本的真实 rev（`id=3`，`last_synced_rev=4156`）触发"手动同步 + impact + 通知 + 建评审 + AI 初审"，**不向共享仓库提交任何东西**；闭环里的"新提交"用 `svnadmin` 临时仓库（T20 已覆盖）或人工模拟一条 commits 记录来构造。
- **方式 B（真实提交）**：在**用户明确书面同意**并在计划/文档里记录该同意之后，向 FGV100 分支真提交一次（内容限定为无害的注释改动，提交信息标注为知识库验证）。**执行者必须保留用户同意的原话到 E2E 文档里**，并明确记录"此提交不可撤销"。

- [x] **Step 2: 起服务并确认健康**

```bash
pnpm dev:pg && pnpm migrate
pnpm dev:api          # 另一终端
pnpm dev:worker       # 另一终端
pnpm dev:web          # 另一终端
API_URL=http://127.0.0.1:3100 pnpm smoke
```

- [x] **Step 3: 按上一步选定的方式跑闭环并逐步记录**

记录模板（每条都要有**可复核的证据**：命令 + 输出片段 + DB 查询结果）：
1. watch 调度器已建 repeatable job（BullMQ keys：`bull:svn-watch:*`）
2. 触发一次项目 watch（或等一个周期）→ `projects.last_synced_rev` 推进、`sync_events` 新增记录
3. `commits.impact` 被填充 → 跑 `SELECT revision, impact->>'level', jsonb_array_length(impact->'files') FROM commits WHERE project_id=3 ORDER BY revision DESC LIMIT 3`
4. 通知：`notifications` 表新增行 + 渠道投递结果（真实渠道可用则真发；不可用则记录"未配置渠道 → 站内信兜底"的实测结论）
5. 评审：`reviews` 表新增 pending 行，`assignee_ids` 符合路由或默认；评审页 `/reviews/:id` 用 `curl` + 浏览器各验一次
6. 行级评论 + `/approve` 流转 → `commits.author` 对应的平台用户收到结果通知
7. AI 初审：`ai_state='done'` 且 `review_comments` 有 `source='ai'`；**`status` 仍为 `pending`**
8. 两种引擎各一次：`llm-rag` 真实一轮；`claude-headless` 若 `claude` CLI 可用则真实一轮，不可用则记录"CLI 不可用 + 已按设计回退默认引擎"（设计 §10 已把 headless 列为不作为验收依据的已知限制）
9. 影响面质量抽查：挑一个真实函数（例如 `libStore/StorePicMgr.c` 的 `picStore_DISK`）核对通知里的"改动符号/调用方"是否与 `codegraph impact` 的实测输出一致

- [x] **Step 4: 写入 E2E 文档**

`docs/kb-platform/e2e-commit-notify-review.md`，结构照抄 `docs/kb-platform/e2e-search-browse.md`：环境、执行方式（含用户的同意原话，若有）、逐步证据、**已知限制**（至少包含：claude-headless 冒烟结论、浏览器 UI 未机器验证、影响面可能的宏/生成代码误报、真实提交不可撤销（若走了方式 B））、结论。

- [x] **Step 5: 勾选并提交**（Task 21：由协调者验收后勾选并提交）

勾选 tasks.md `6.2`（若走方式 B 未获用户同意，则**不勾选**并在文档里写明阻塞原因）。

```bash
git add docs/kb-platform/e2e-commit-notify-review.md openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
docs(e2e): FGV100 提交监听-通知-评审-AI 初审全闭环实测记录

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 22: 项目级配置 API（范围扩展——2026-09-18 协调者追加，经用户确认）

**背景**：本计划《全局约束》白名单第 11 项允许改 `apps/api/src/projects/{dto.ts,projects.view.ts,projects.service.ts}`，但原 22 个任务**无一认领**，导致 T2 建好的项目级配置列没有读写入口。而 delta spec 多条 SHALL 要求依赖它：`commit-watch-notify` 的「间隔项目级可配」「静默时段」，`code-review-workflow` 的「时限与提醒渠道项目级可配」「自动评审开关」，以及 T4 查出的「hook token 无配置入口」。用户于 2026-09-18 确认追加本任务。

**Files:**
- Modify: `apps/api/src/projects/dto.ts`（`UpdateProjectDto` 追加新配置字段与校验）、`apps/api/src/projects/projects.service.ts`（`update()` 追加 SET 分支；`toViewRow` 追加新列映射）、`apps/api/src/projects/projects.view.ts`（`toProjectView` 追加白名单字段）
- Create: `apps/api/src/projects/projects-config.spec.ts`（纯函数/校验单测）、`apps/api/test/projects-config.int.spec.ts`（集成）
- Modify: `ops/nginx.conf`（`/api/hooks/` 限速）——若判定 nginx 不可行，改为应用层守卫并在报告说明取舍

**Interfaces:**
- `PATCH /admin/projects/:id`（既有端点，仅扩字段）接受并可回显：
  - `watchIntervalSec`：整数，**钳位 [10, 86400]**，`null` 表示回落全局默认
  - `quietHours`：`{ from: "HH:mm", to: "HH:mm", tz: string } | null`，格式非法 → 400
  - `autoReview`：布尔
  - `defaultReviewerIds`：整数数组（用户 id）
  - `reviewTimeoutHours` / `reviewEscalateHours`：正整数或 null
  - `aiReviewEnabled`：布尔；`aiEngine`：`'llm-rag' | 'claude-headless'`
  - `llmSummaryEnabled`：布尔
  - `hookToken`：**由管理员提供**（不接受服务端生成后回读，避免明文外发路径），长度 **≥ 16**，否则 400；传 `null` 表示清除（置回未配置，hook 端点恢复 404）
- 响应投影：上述字段按值回显；**`hookTokenMasked` 只回掩码**（复用 T4 的 `maskHookToken` 语义），**绝不下发 `*_enc/_iv/_tag` 或明文**
- 权限：沿用既有 `@Roles('admin')`（`PATCH /admin/projects/:id` 既有语义不变）

**全局约束提醒**：对既有文件**只做追加**，既有分支/字段不动；`hookToken` 用 AES-256-GCM 三元组，api 加密 / worker 解密；审计不落明文；全中文。

- [x] **Step 1: 写失败测试**（`projects-config.spec.ts` 校验收紧 + `projects-config.int.spec.ts` 集成：PATCH 各字段落库与回显、钳位、非法值 400、`hookToken` 加密落库且响应只回掩码、清除 token 后 hook 端点恢复 404）
- [x] **Step 2: 跑测试确认失败**
- [x] **Step 3: 实现** dto + `update()` SET 分支 + `toViewRow`/`toProjectView` 投影
- [x] **Step 4: 跑测试确认通过**
- [x] **Step 5: 实现 `/api/hooks/` 限速**（nginx 或应用层；若无法自动化验证，在报告写明取舍与手工验证方式）
- [x] **Step 6: 跑全量单测 + 集成 + `pnpm -r build` 确认无回归**
- [x] **Step 7: 勾选并提交**（Task 22：由协调者验收后勾选并提交）

**Consumes**：T2 的 `projects` 新列与 `ProjectEntity`；T4 的 `maskHookToken` 与 hook 端点语义。
**Produces**：项目级配置的读写入口，使 `commit-watch-notify` / `code-review-workflow` 的「项目级可配」SHALL 要求可被验收。

---

### Task 23: 文档收尾 + tasks.md 全量勾选

**Files:**
- Create: `docs/kb-platform/review-workflow-guide.md`（评审流程指南）、`docs/kb-platform/notify-channels-setup.md`（通知配置手册）、`docs/kb-platform/ai-engine-setup.md`（AI 引擎配置与边界说明）
- Modify: `docs/kb-platform/deploy.md`（追加新 `KB_*` 环境变量表）、`CLAUDE.md`（若新增了架构层内容则同步）、`AGENTS.md`（与 CLAUDE.md 同步）、`openspec/changes/svn-commit-notify-review/tasks.md`

**Interfaces:**
- Consumes: T1–T22 全部产物与实测输出（T22 的项目级配置 API 为其文档化的对象之一）
- Produces: 三份用户/管理员文档 + 环境变量表 + 全量勾选的 tasks.md

- [x] **Step 1: 写 `notify-channels-setup.md`**

内容：企微自建应用的 corpid/corpsecret/agentid 获取步骤与可见范围配置、钉钉自定义机器人的 webhook 与加签、SMTP 参数与常见端口（465/587）、管理端「测试发送」用法、掩码与加密说明（api 加密 / worker 解密、`KB_MASTER_KEY` 缺失时的行为）、静默时段配置、站内信兜底规则、渠道凭据轮换步骤。

- [x] **Step 2: 写 `review-workflow-guide.md`**

内容：自动建评审开关与 `review_routes` 的 pattern 语义（**照抄 T9 的四种元字符与目录前缀规则**）、默认评审人回落的优先级、状态机与权限矩阵（谁能流转）、行级评论用法、超时提醒与升级配置、结果回流与作者未映射时的行为、**AI 意见的阅读方式与"AI 无状态变更权"的边界**。

- [x] **Step 3: 写 `ai-engine-setup.md`**

内容：两引擎对比与选择建议、`KB_LLM_*` 配置（含**实测约束**：`/v1` 根、`x-opencode-session` 必需、推理模型预算 ~4× 放大）、`KB_AI_CONTEXT_BUDGET`/`KB_AI_DIFF_BUDGET` 预算说明、claude-headless 的前置（安装 `claude` CLI、认证、出网代理 `KB_CLAUDE_HEADLESS_PROXY`、codegraph MCP）、健康检查与自动回退行为、**出网与隐私边界**（发送内容仅限 diff 片段与符号源码，不含完整文件与凭据；当前端点为公网服务且用户已知情同意，生产可切内网）、已知限制（headless 未充分验证）。

- [x] **Step 4: 更新 `deploy.md` 的环境变量表**

追加本 change 引入的全部 `KB_*`（T1 Step 6 的清单）与默认值、作用域（api/worker/两者）。同步 `CLAUDE.md` / `AGENTS.md`：在"产品知识库速览"之后追加一段"提交-通知-评审-AI"的架构要点（含 products/ 只读原则不变的复述）。

- [x] **Step 5: 全量勾选 tasks.md 并核对**

```bash
grep -c '\- \[ \]' openspec/changes/svn-commit-notify-review/tasks.md   # 预期 0
grep -n '\- \[x\]' openspec/changes/svn-commit-notify-review/tasks.md   # 预期 19 行
```

逐条对照本计划头部的映射表核对：19 项全部有对应交付与验证证据（测试输出 / E2E 文档）。若有因阻塞（如 T21 方式 B 未获同意）而未完成项，**保持未勾选**并在文件里写明原因。

- [x] **Step 6: 提交**（Task 23：由协调者验收后勾选并提交）

```bash
git add docs/kb-platform CLAUDE.md AGENTS.md openspec/changes/svn-commit-notify-review/tasks.md
git commit -m "$(cat <<'EOF'
docs: 评审流程指南、通知渠道配置手册、AI 引擎配置与边界说明、环境变量表；勾选 tasks.md 全量任务

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

## 回滚方案

> 范围扩展（2026-09-18）：新增 Task 23（项目级配置 API），随本 change 一并回滚。
> 白名单例外（2026-09-18）：`svn-sync.processor.ts` 的第④步守卫（3 行）随本 change 回滚；回滚后「游标追平即报错」的既有缺陷会复现（平台既有行为，非本 change 引入）。

- 本 change 全部工作在 `main` 的线性提交区间内。功能回滚：`git revert <T1 首个提交>^..<T22 末次提交>`。
- 新增目录整体消失即可回到 change 3 交付状态：`packages/{llm-client,shared/src/{diff,svn-path,impact,notify,glob,quiet-hours,render-batch,ai}.ts}`、`apps/worker/src/{watch,impact,notify,review,ai}`、`apps/api/src/{hooks,impact,reviews,notifications,subscriptions,users}`、`apps/web/src/views/{ReviewListView,ReviewDetailView,SubscriptionsView,NotificationsView}.vue` 与 `components/ImpactPanel.vue`、迁移 `1760000000002-CommitNotifyReview.ts`。
- **数据库回滚**：`pnpm --filter @kb/db migration:revert` 一次即回滚 `1760000000002`（其 `down()` 完整逆序）。**注意**：回滚会丢弃 reviews/review_comments/subscriptions/notifications 的全部数据；生产回滚前先备份这 7 张表。
- 对既有文件仅有全局约束列出的 12 处白名单改动，revert 自动还原。**不动任何既有迁移文件**（`1760000000000`/`1760000000001` 一字未改），所以 revert 不会破坏 change 1/2 的库结构。
- **`products/` 不受影响**：本 change 对工作副本只做 `svn update`/`svn cleanup`；若 T21 走了方式 B（真实提交），该提交**不在 revert 范围内**（在 SVN 侧），必须在 E2E 文档里单独说明并默认不再尝试撤销。

## 计划自检记录（写计划时已核对）

- **三份 delta spec 覆盖**：
  - `commit-watch-notify` 三场景 → 「新提交被发现」= T5 + T20-1；「hook 提前唤醒（幂等）」= T4 + T20-1；「通知携带影响面」= T6 + T7 + T20-4；「降级（文件级）」= T6 + T20-5；「聚合防轰炸」= T9 + T10 + T20-2；「路径订阅」= T9 + T10 + T20-3。夜间静默与 LLM 摘要降级 = T9 + T10 + T20-12、T11。
  - `code-review-workflow` 三要求四场景 → 「自动建评审」= T13 + T20-6；「状态流转」= T12 + T15 + T20-7；「行级评论」= T14 + T15 + T20-8；「路由命中」= T13 + T20-6；「超时提醒」= T13 + T20-9。结果通知提交人 = T13 + T20-10。
  - `ai-reviewer` 两要求四场景 → 「默认引擎初审」= T17 + T19 + T20-11；「切换 headless 引擎」= T18 + T21-8；「AI 无状态变更权」= T19 + T20-11；「引擎故障降级」= T19 + T20-11（+ T18 的健康检查与自动回退）。
- **design doc §1–§10 覆盖**：§1 监听 = T3/T4/T5；§2 影响面与降级矩阵 = T6/T7；§3 通知（渠道/凭据/订阅/聚合/静默/站内信/LLM 摘要）= T8/T9/T10/T11；§4 评审（模型/状态机与权限/自动建与路由/超时/回流）= T2/T12/T13/T14；§5 AI（适配层实测约束/引擎抽象与双实现/落库与边界）= T11/T17/T18/T19；§6 前端四页 + ImpactPanel = T7/T15/T16；§7 降级总表逐行 = T4(404)/T5(告警)/T6(unavailable)/T10(重试+兜底)/T11(降级原 message)/T19(unavailable)/T13(提醒不自动改状态)/T13(作者未映射)；§8 配置面 = T1；§9 测试策略 = 各任务单测 + T20 集成 + T21 E2E；§10 风险与边界 = T21/T22 文档的"已知限制"。
- **tasks.md 19 项**全部有映射（见映射表）。
- **类型一致性核对**：`CommitImpact`/`ImpactFile`/`ImpactSymbol`（T6 定义）贯穿 T7（API 响应）、T9（renderBatch 入参）、T14（ReviewDetailView）、T15（ImpactPanel props）、T17（ReviewInput）；`RenderedMessage`（T8 定义）贯穿 T8（渠道 send）、T9（renderBatch 返回）、T10（notifyUsers 入参）、T13（指派/结果通知）；`Finding`（T17 定义）贯穿 T17（解析）、T18（headless 复用 parseFindings）、T19（落库）、T14（addAi 入参）；`DiffFile/DiffHunk/DiffLine`（T6 从 apps/api 搬到 shared）贯穿 T6（impact）、T14（review diff）、T15（DiffViewer props，web 侧同构重命名为 `DiffFileDto`）、T17（flattenDiff）；`matchPath`（T9）被 T9（filter）与 T13（routing）共用；`NodeLookup`/`NodeRow`（T6）被 T6 与 T19 的 contextProvider 复用同一只读打开策略；`NotifyJobData.direct`（T13 追加）被 T10（notify 处理器分支）消费，两处都有单测。
- **接口签名一致性核对**：`SyncQueueService.enqueueSync`、`getProjectRow`、`workdirOf`、`decryptProjectAuth`、`buildBrowseUrl`、`parseUnifiedDiff`、`LruTtlCache`、`SvnClient.{log,diff,update}`、`CodegraphQueryClient.{query,callers,callees}` 均按既有源签名引用，未改签名。
- **无占位符**：每个任务都给出了确切的文件路径、关键接口签名、依赖前置任务、验收命令与预期结果；没有 TBD / "类似 Task N" / "适当处理错误" 之类表述。
- **一处需执行者现场实测确认**：T18 Step 3（`claude` CLI 是否在 PATH、`codegraph mcp` 子命令是否存在）。设计 §10 已把 claude-headless 列为"未充分验证、不作为验收依据"，故该不确定性不影响本计划的其余部分。
