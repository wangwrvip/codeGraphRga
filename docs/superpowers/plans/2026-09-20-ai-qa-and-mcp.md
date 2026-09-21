---
change: ai-qa-and-mcp
design-doc: docs/superpowers/specs/2026-09-20-ai-qa-and-mcp-design.md
base-ref: 970b947f92ecee61e5598e9e5457491bbef6b4a3
archived-with: 2026-09-21-ai-qa-and-mcp
---

# 检索先行 RAG 问答 + MCP 开放（ai-qa-and-mcp）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 在已归档的平台基座与 svn-commit-notify-review 之上交付「检索先行 RAG 问答 + MCP 开放」：抽取 `packages/kb-core` 共享层（检索核/历史核/PAT/审计，api、worker、mcp 三端复用），api 侧新增 QA SSE 问答（防幻觉三闸：上下文封闭 + prompt 约束 + 引用锚点校验）与 PAT 自服务端点，web 侧新增问答页与个人设置页，独立 `apps/mcp` 进程以 HTTP streamable stateless 模式暴露 kb_explore / kb_svn_history / kb_projects 三个只读工具（PAT 鉴权 + 用户级限流 + 审计）。

**架构：** kb-core 抽取是先决任务——按 Design Doc §3 的搬移清单把 api/worker 的检索核、历史核、纯函数与审计**纯搬移 + 原路径 re-export shim**（既有 import 零改动，既有 int 测试回归兜底），「共享 service 层」落点即此。问答数据流：`web QaView → POST /projects/:id/qa (SSE) → api qa.service → kb-core（提词后的检索/组装）→ llm-client chatStream → 句级引用校验 → SSE 事件族 → 前端渲染`。MCP 数据流：`外部工具 → HTTP /mcp (Bearer PAT) → 鉴权 → 限流 → 每请求新建 McpServer + stateless transport → kb-core → 结构化+文本双形态返回`。防幻觉边界：引用校验只对显式 `[[符号]]` 标记生效（机械可验证），模型漏写标记不判失败（§5.3）。

**技术栈：** 沿用基座——pnpm workspace、NestJS 10、TypeORM 0.3、Vue 3 + Element Plus + Vite、vitest 2（unplugin-swc）+ supertest、`node:sqlite` 只读直读项目 `.codegraph/codegraph.db`。**本 change 新增依赖仅两项**：`@modelcontextprotocol/sdk` **锁 1.30.0**（apps/mcp，实测经 .npmrc 代理可达）与其工具入参 schema 所需的 `zod ^3.24`；新包 `@kb/kb-core` 自研（依赖 @kb/shared、@kb/svn-client、@kb/codegraph-client，无 Nest 依赖）。`packages/llm-client` **零改动复用**（§13.1：chat/chatStream/health 已交付）。

**Spec：**
- 设计文档（技术事实源，计划与它冲突时以它为准）：`docs/superpowers/specs/2026-09-20-ai-qa-and-mcp-design.md`
- 任务边界：`openspec/changes/ai-qa-and-mcp/tasks.md`（4 节 11 项）
- 上游方案：`openspec/changes/ai-qa-and-mcp/{proposal,design,tasks}.md`
- Delta specs（验收来源）：`openspec/changes/ai-qa-and-mcp/specs/code-qa-rag/spec.md`、`openspec/changes/ai-qa-and-mcp/specs/mcp-access/spec.md`

## 全局约束（每个任务默认全部生效）

- **工作分支**：`feature/20260920/ai-qa-and-mcp`（2026-09-20 build Step 2 联合决策选定，自 `feature/20260918/svn-commit-notify-review` 的 b56ed76 创建；`.comet/current-change.json` = classic + ai-qa-and-mcp + 该分支）。当前 Comet 阶段为 build（允许普通实现写入）。每个任务一次（或多次小）commit，逐任务可回滚。
- **提交信息**：conventional + 中文描述，末尾以 heredoc 追加 trailer（下文每个 commit 步骤的 `-m` 均指含此 trailer 的完整消息）：
  ```bash
  git commit -m "$(cat <<'EOF'
  feat(xxx): <中文描述>

  Co-Authored-By: Claude Code <noreply@anthropic.com>
  EOF
  )"
  ```
- **提交前控制字节扫描必须为 0**（上一 change 实测教训：工具参数里写 `\uXXXX` 转义会落成真实控制字节，git 判 Bin / PG TEXT 拒插）：
  ```bash
  grep -rcP '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]' <本任务改动的文件列表>   # 预期每个文件都是 0（无输出）
  ```
- **`products/` 只读铁律**：本 change 对工作副本**只做只读操作**——codegraph 查询（`-p <workdir>`）、读根 `README*`（QA 上下文）。svn log/diff 全部走 URL（`SvnClient.diff(url, from, to, auth)`），**不触碰工作副本写面**；MCP 容器挂载 products 必须 `:ro`（§6.4「MCP 路径零写副作用」）。qa_cache 清理只删 `qa_cache` 表行。
- **既有文件改动白名单**（超出即违反回滚约束；一律「追加」或「搬移 + shim」，不改既有函数体/签名/行为）：
  1. `packages/shared/src/{constants.ts,config.ts,index.ts}` —— 追加常量、PlatformConfig 新段、export 行。
  2. `packages/db/src/{entities/index.ts,data-source.ts}` —— 追加四实体与一条迁移。
  3. `apps/api/src/app.module.ts` —— imports 追加 QaModule、TokensModule。
  4. **搬移源文件九处**（§3 搬移清单的落地）：`apps/api/src/common/project-row.ts`、`apps/api/src/history/project-auth.ts`、`apps/api/src/search/{search.service.ts,semaphore.ts,fts.ts}`、`apps/api/src/history/history.service.ts`、`apps/worker/src/ai/{budget.ts,codegraph-source.ts}`、`apps/worker/src/sync/audit.ts` —— 改为 re-export shim 或薄委托，**既有调用点（getProjectRow 13 处、writeAudit 35 处等）零改动**；既有 spec 断言不得改弱（用例文件随迁时仅允许改 import 行）。
  5. `apps/web/src/{api.ts,routes.ts,App.vue}`、`apps/web/src/routes.spec.ts`（追加断言）。
  6. `vitest.config.ts`（别名追加 `@kb/kb-core`）、根 `package.json`（scripts 追加 `dev:mcp`）、`ops/docker-compose.yml`、`apps/{api,worker}/package.json`（追加 `@kb/kb-core` 依赖）。
- **明确不改**：`packages/llm-client/**`（零改动，QA 直接 createLlmClient 接入，§13.1）；`packages/{svn-client,codegraph-client}` 既有源；既有迁移 `1760000000000/1/2` 一字不动；`ops/nginx.conf`（§7：SSE 靠响应自带 `X-Accel-Buffering: no`，不加限流区）；`ops/Dockerfile.node`（构建期 `COPY apps ./apps` + `pnpm -r build` 自动包含新 app，实测无需改；若实测不含再单列说明）。**不改既有迁移文件**：本 change 只新增 `packages/db/src/migrations/1760000000003-AiQaMcp.ts`（含完整 `down()`）。
- **MCP SDK 版本锁**：`@modelcontextprotocol/sdk` 精确 `1.30.0`（不带 `^`）；升级另立任务（§12）。
- **typeorm raw query 陷阱（上一 change 实测）**：`DataSource.query()` 的 UPDATE/DELETE 返回 `[rows, rowCount]` 而非受影响行数——**写计数判据不得用 `!r[0]` / `.length`**。写操作优先 `getRepository().update()` + `affected`；本计划中 PAT 吊销（先 SELECT 后 UPDATE，不判计数）、qa_cache 写入（repository.upsert）、last_used_at 节流写（不判计数）均已按此设计，执行者不得「优化」成 raw 计数判据。
- **不做 `.vue` 组件测试（仓规）**：可测逻辑一律出 SFC 进 `*-view-model.ts` / 纯模块 + 源码断言 spec 钉接线；`vue-tsc --noEmit`（`pnpm --filter @kb/web build`）是组件类型唯一防线。
- **真实端点冒烟判门统一 `loadPlatformConfig`**：任何「环境是否就绪」的判断（LLM 三元组、webBaseUrl）只从 `loadPlatformConfig(...)` 的返回值读，**不许裸读 `process.env.KB_LLM_*`**（上一 change S-10 教训：两个门判据不同源导致冒烟被静默跳过）。
- **块注释里严禁出现 `*/` 字面量**：glob/正则示例（如 `[[符号]]` 提取正则）写进注释会提前闭合注释；涉及正则的注释只描述语义不内联正文。
- **交付物必须有调用方（接线断言）**：每个新模块的任务都包含「谁调用它、用什么测试钉住」——kb-core 靠 shim 后既有调用点零改动 + 既有 spec 随迁仍绿；pat.ts 靠 T5 int 与 T11 鉴权单测；QA 纯函数靠 T9 int；qa-view-model 靠 T10 `qa-wiring.spec.ts` 源码断言；MCP 三工具靠 T12 InMemoryTransport int。
- **阈值与语义照 Design Doc 写死，勿自造**（§5/§6/§11）：QA 上下文预算 `KB_QA_CONTEXT_BUDGET` 默认 8192（**字符**，与 budget.ts 同口径）；提词 maxTokens 128、terms ≤8、top 符号 8、源码片段符号 ≤5、callers 符号 3 条/符号 ≤10、README ≤1k chars；历史 ≤6 轮且 ≤2k chars；并发 `KB_QA_MAX_CONCURRENT` 默认 4（超出 429）、单用户并发 1（429）；缓存 TTL `KB_QA_CACHE_TTL_DAYS` 默认 30 天；MCP 端口默认 3100（容器内恒 3100）、限流 `KB_MCP_RATE_LIMIT_PER_MIN` 默认 30/min 突发 10（超限 429，进程重启清零为已知边界）、diff 截断 `KB_MCP_DIFF_MAX_CHARS` 默认 20000；PAT = `kbp_` + 43 位 base64url（32 bytes）、库存 sha256、prefix 前 8 位、last_used_at 节流 ≥60s；降级三级与「未找到是正常终态」（检索空走 done 不走 error）。
- **环境**：dev PG `127.0.0.1:5433`（库 `kb`，集成库 `kb_test`）、Redis `127.0.0.1:6379`、node v22.23.2、根 `.env` 已配 `KB_API_PORT=3100`（**与 KB_MCP_PORT 默认 3100 撞车**——本地 dev 一律 `KB_MCP_PORT=3110`，见前置事实 12）、`KB_LLM_BASE_URL/API_KEY/MODEL`、`KB_WEB_BASE_URL=http://127.0.0.1:5173`、`KB_MASTER_KEY` 均已配。集成测试串行：`KB_IT=1 pnpm test:int`（已含 `--no-file-parallelism`）。
- **测试分级**：单测 = `pnpm vitest run <文件或目录>` 或全量 `pnpm test:unit`；集成 = `KB_IT=1 pnpm vitest run <file>.int.spec.ts --no-file-parallelism`（文件名必须 `*.int.spec.ts` 且 `describe.skipIf(!RUN)`，`RUN = process.env.KB_IT === '1'`）；E2E = 手工/半自动 + 记录到 `docs/kb-platform/`。
- **语言**：代码注释、文档、提交信息、测试名、错误消息全部中文。

## 前置事实（执行者必读——全部为本机/源码实测，勿凭想象改写）

1. **仓库现状**：HEAD = `970b947`（= base-ref），分支 `feature/20260918/svn-commit-notify-review`，工作区干净。Comet selection = classic + ai-qa-and-mcp。平台源码在库；`products/surveillance/fgv100` 存在。
2. **迁移与表现状**：现有 3 个迁移文件（`1760000000000-InitFoundation` / `1760000000001-ProjectsSlugComposite` / `1760000000002-CommitNotifyReview`）；dev 库 `kb` 现有 14 张表（基座 7 + 评审通知 7）。本 change 新建 4 张：`qa_sessions`、`qa_messages`、`qa_cache`、`personal_access_tokens` → 迁移后 **18 张**。`sync_events` **不改表**（kind varchar(16) 容纳 'qa'/'mcp'；project_id NOT NULL ⇒ kb_projects 不写审计，§13.6 已知边界）。
3. **`packages/llm-client` 已完整交付**（§13.1 复用）：`createLlmClient(cfg)` → `{ chat(req): Promise<string>; chatStream(req): AsyncIterable<string>; health(): Promise<boolean> }`；`LlmChatRequest = { system?, user, maxTokens?, timeoutMs?, sessionId? }`；调用方输出预算按 ~4× 放大后下发 max_tokens；**无内建重试**（「重试一次」在 QA 服务层做，§5.6）；多轮必须**显式传同一 sessionId**（省略则每次调用新生成——QA 每次答案调用自管理 sessionId，重试间重置）。
4. **codegraph 实际检索面**（§1，proposal 的 buildContext 不存在）：`CodegraphQueryClient` 的 `query(dir, q, {kind?, limit})` / `callers(dir, symbol, {limit})` / `callees(...)` / `impact(dir, symbol, {depth})`（`packages/codegraph-client/src/query-client.ts`，均 spawn 子进程 60s 超时）；FTS5 全文 = `searchFullText(dbPath, q, limit)` 直读 `<workdir>/.codegraph/codegraph.db`（`apps/api/src/search/fts.ts`）；符号源码片段 = `codegraph node <symbol> -p <dir>`（解析器 `apps/worker/src/ai/codegraph-source.ts`）。CLI `explore` 无 `--json`，**不采**。
5. **`writeAudit` 现签名**（`apps/worker/src/sync/audit.ts`）：`writeAudit(ds, projectId, kind, status, detail)`，kind 现为 `'svn'|'index'|'cred'|'watch'|'notify'|'review'|'ai'|'impact'`，本 change 追加 `'qa'|'mcp'`。35 个调用点在 worker。
6. **api search 模块现状**：`SearchService`（Nest Injectable）= 校验(400) + `readyProject`(409 就绪判定) + 信号量(`createProjectSemaphores(3)`，`semaphore.ts`) + FTS(`fts.ts`) + `toDto`(`buildBrowseUrl` 映射)；`search.module.ts` 的 `providers: [SearchService, CodegraphQueryClient]`（qa 模块照此模式）。既有 int：`apps/api/test/search.int.spec.ts`。
7. **api history 模块现状**：`HistoryService` = commits 分页 SQL + `headRev`（LRU/失败负缓存）+ `commitDiff`/`compare`（LRU）+ `svnDiffParsed`（decrypt + svn.diff + parseUnifiedDiff + **内联** repoRoot 剥离）+ 滞后补入队/asOf 编排。`@kb/shared` 已有 `toProjectRelativePath(svnUrl, rawPath)`（`svn-path.ts`）——§3 要求剥离逻辑**唯一化**，history-core 改调它。既有 int：`history-commits.int.spec.ts`、`history-diff.int.spec.ts`。
8. **worker 纯函数现状**：`apps/worker/src/ai/budget.ts`（`TRUNCATION_MARK`/`pickContext` 不做半条截断/`flattenDiff`/`formatImpact`，spec 在 `budget.spec.ts`）；`apps/worker/src/ai/codegraph-source.ts`（`codegraphNodeArgs`/`parseCodegraphNodeOutput`/`UnparsableCodegraphOutputError`，**唯一解析器纪律**：有 Location 但对不上格式必须抛错，信号职责在调用方，spec 在 `codegraph-source.spec.ts`）。调用方 `context-provider.ts` import 这两个文件——shim 后零改动。
9. **compose/Docker 事实**：`ops/docker-compose.yml` 的 api 服务 `environment: &appenv` 锚（39-69 行）显式白名单，worker 用 `*appenv`；**新变量不追加白名单容器就收不到**。`ops/Dockerfile.node` 构建期 `COPY apps ./apps` + `pnpm install --frozen-lockfile && pnpm -r build`（新 app 自动构建），运行时镜像含 svn CLI + 全局 codegraph。api/worker/web 均在 `profiles: ["full"]`；api/worker 挂 `../products:/data/products`（可写，worker 要 svn update）——**mcp 必须 `:ro`**。
10. **vitest/monorepo 事实**：根 `vitest.config.ts` 别名现有 5 个（shared/db/svn-client/codegraph-client/llm-client），include = `apps/**/*.spec.ts` + `packages/**/*.spec.ts`（apps/mcp 下的 spec 自动被扫）；`test:int` = `KB_IT=1 vitest run int.spec --no-file-parallelism`（按文件名 `int.spec` 过滤）。包名模式 `@kb/<name>`；根 scripts 无 `dev:mcp`（T11 追加）。
11. **web 事实**：`apps/web` 已依赖 `@kb/shared: workspace:*` 且有 `import type ... from '@kb/shared'` 与 api.ts re-export 类型的先例（`CommitImpact`）——SSE 事件类型放 @kb/shared 后 web 直接复用（§7「同 ProjectViewDto 模式」）。`routes.ts` 静态段路由与 `/browse/...` 通配**无顺序依赖**（vue-router 4.6.4 scorer，既有注释已说明）；`routes.spec.ts` 用 createMemoryHistory 断言匹配。`App.vue` 导航是静态 `<router-link>` 列表（5-13 行）。**web 无组件测试框架**（仓规）。
12. **端口撞车警告**：根 `.env` 的 `KB_API_PORT=3100` 与 `KB_MCP_PORT` 设计默认 3100 冲突。**本地 dev 一律 `KB_MCP_PORT=3110`**（T13 在 `.env` 注释块写入）；compose 容器内 MCP 恒 3100（服务 environment 显式 `KB_MCP_PORT: "3100"`），宿主映射 `"${KB_MCP_PORT:-3100}:3100"`。
13. **鉴权语义**：`SessionsGuard` 全局（未登录 401，`req.session.userId`）；新控制器不加 `@Public()`/`@Roles()` 即「登录可读」。MCP 端点不经 Nest——自己校验 Bearer PAT，缺失/无效/已吊销**一律** `401 {"error":"invalid_token"}`（不区分原因，不泄露 token 存在性）。
14. **FGV100 dev 数据**：`projects` 里 `surveillance/fgv100`（上一 change 实测 id=3、index_status=ready、commits max(revision)=4156 量级）——具体值以 DB 实查为准（`SELECT id, slug, index_status, last_synced_rev FROM projects`），冒烟任务（T14）先查再跑。
15. **shared 已有可复用资产**：`buildBrowseUrl(loc)`（`linkify.ts`，定位链接唯一生成点）、`toProjectRelativePath`（`svn-path.ts`）、`parseUnifiedDiff`/`changedRanges`（`diff.ts`）、`ContextSnippet`（`ai.ts`）、`createCredentialCipher`/`CipherTriple`、`projectWorkdir(cfg.productsRoot, productSlug, slug)`。
16. **MCP SDK stateless 模式**：`StreamableHTTPServerTransport` + `sessionIdGenerator: undefined`，每请求新建 transport 并 connect；鉴权上下文（userId）通过**每请求新建 McpServer + registerTools(server, deps, identity)** 传入（官方 stateless 示例同构；单进程开销可接受）。工具注册用 `server.registerTool(name, { title, description, inputSchema: ZodRawShape }, handler)`，SDK 1.30 需 peer `zod`。

---

## 执行顺序总览（15 个计划任务 ↔ tasks.md 11 项）

```
T1  环境基线 + shared 配置/常量/SSE 事件契约 + @kb/kb-core 包骨架
T2  kb-core 抽取（一）：project/auth-decrypt/source/budget/audit（kind 扩 qa|mcp）+ shim + 用例随迁
T3  kb-core 抽取（二）：retrieval + history-core + api 侧薄委托 + 既有 int 回归
T4  迁移 1760000000003 + 四实体（qa_sessions/qa_messages/qa_cache/personal_access_tokens）
T5  kb-core pat.ts + projects-meta.ts + api /me/tokens 自服务端点
T6  web SettingsView.vue（PAT 管理）+ /settings 路由 + 接线断言
T7  QA 纯函数（一）：提词 + 合并去重 + 组装预算截断 + codegraphNode 执行封装
T8  QA 纯函数（二）：引用锚点校验句级状态机 + SSE 事件构造 + 缓存键
T9  api qa 模块：会话 CRUD + SSE 端点 + 编排 + 降级三级 + 并发护栏（int：fake LLM 流）
T10 web QaView.vue + qa-view-model.ts + qa-wiring 接线 spec
T11 apps/mcp 骨架：HTTP 进程 + stateless 传输 + PAT 鉴权 + 令牌桶限流 + /healthz
T12 apps/mcp 三工具：kb_explore/kb_svn_history/kb_projects + 审计（InMemoryTransport int）
T13 compose 接入 mcp + 环境变量白名单追加 + deploy.md 变量表
T14 真实端点冒烟（判门统一 loadPlatformConfig）+ 全量回归
T15 Claude Code 实测接入 + E2E 记录 + 三份文档 + tasks.md 全量勾选
```

| tasks.md | 计划任务 | 勾选时点 |
|---|---|---|
| 1.1 | T9（QA 接入 llm-client）、T14（冒烟验收确认） | T14 |
| 2.1 | T7、T9 | T9 |
| 2.2 | T8、T9 | T9 |
| 2.3 | T9 | T9 |
| 2.4 | T10 | T10 |
| 3.1 | T11 | T11 |
| 3.2 | T2、T3（共享 service 层抽取）、T12 | T12 |
| 3.3 | T13 | T13 |
| 4.1 | T15 | T15 |
| 4.2 | T9、T11、T12（int 覆盖）+ T15（记录） | T15 |
| 4.3 | T15 | T15 |

> 约定：每个任务的**最后一步**都是「勾选 tasks.md 中本任务完成的条目，与本任务的代码/文档一起提交」。每个任务的每个 commit 步骤前先跑控制字节扫描（全局约束第 3 条），结果必须为 0。

---

### Task 1: 环境基线 + shared 配置/常量/SSE 事件契约 + @kb/kb-core 包骨架

**Files:**
- Modify: `packages/shared/src/constants.ts`、`packages/shared/src/config.ts`、`packages/shared/src/index.ts`
- Create: `packages/shared/src/qa-events.ts`
- Create: `packages/kb-core/{package.json,tsconfig.json}`、`packages/kb-core/src/index.ts`（先空导出）
- Modify: `vitest.config.ts`（别名追加）、`apps/api/package.json`、`apps/worker/package.json`（追加 `@kb/kb-core` 依赖）
- Test: `packages/shared/src/config.spec.ts`（既有文件追加用例）

**Interfaces:**
- Consumes: 无（本任务是本 change 的词汇表起点）
- Produces:
  ```ts
  // constants.ts 追加（默认值照 Design Doc §5/§11，勿自造）
  export const QA_CONTEXT_DEFAULT_BUDGET = 8192;      // 单位=字符（与 budget.ts 同口径）
  export const QA_MAX_CONCURRENT_DEFAULT = 4;
  export const QA_CACHE_TTL_DAYS_DEFAULT = 30;
  export const QA_EXTRACT_MAX_TOKENS = 128;           // 提词调用的输出预算（×4 放大在 llm-client）
  export const QA_EXTRACT_MAX_TERMS = 8;
  export const QA_TOP_SYMBOLS = 8;                    // 检索合并去重后的 top 符号数
  export const QA_MAX_SOURCE_SYMBOLS = 5;             // 取源码片段的符号上限（MAX_CONTEXT_SYMBOLS 纪律）
  export const QA_CALLER_SYMBOLS = 3;                 // 取 callers 的 top 符号数
  export const QA_CALLERS_LIMIT = 10;                 // 每符号 callers 条数上限
  export const QA_README_MAX_CHARS = 1000;
  export const QA_HISTORY_MAX_TURNS = 6;
  export const QA_HISTORY_MAX_CHARS = 2048;
  export const QA_SESSION_TITLE_MAX = 120;
  export const MCP_PORT_DEFAULT = 3100;
  export const MCP_RATE_LIMIT_PER_MIN_DEFAULT = 30;
  export const MCP_RATE_BURST = 10;
  export const MCP_DIFF_MAX_CHARS_DEFAULT = 20000;
  export const MCP_PAT_PREFIX = 'kbp_';
  export const MCP_PAT_PREFIX_LEN = 8;                // 库存 prefix = 明文前 8 位
  export const MCP_PAT_LAST_USED_THROTTLE_SEC = 60;

  // config.ts：PlatformConfig 追加两段（读取行加在既有字段后）
  //   qa:  { contextBudget: number; maxConcurrent: number; cacheTtlDays: number }
  //   mcp: { port: number; rateLimitPerMin: number; diffMaxChars: number }
  // 环境变量：KB_QA_CONTEXT_BUDGET / KB_QA_MAX_CONCURRENT / KB_QA_CACHE_TTL_DAYS /
  //          KB_MCP_PORT / KB_MCP_RATE_LIMIT_PER_MIN / KB_MCP_DIFF_MAX_CHARS
  // 数值项沿用 budgetFromEnv 的「非法/负值回退默认」口径（防非法配置静默关守卫的既有教训）。

  // qa-events.ts（新建；api 构造、web 消费，§7「同 ProjectViewDto 模式」）
  export interface QaCitation { symbol: string; url: string; line: number }
  export type QaNoticeKind = 'stripped-sentence' | 'truncated-context';
  export interface QaDegradedHit { name: string; kind: string; path: string; line: number; url: string }
  export type QaSseEvent =
    | { event: 'meta'; data: { sessionId: number; userMessageId: number; assistantMessageId: number; cached: boolean; maxRev: number | null } }
    | { event: 'delta'; data: { text: string } }
    | { event: 'citation'; data: QaCitation }
    | { event: 'notice'; data: { kind: QaNoticeKind; symbol?: string } }
    | { event: 'degraded'; data: { mode: 'retrieval-only'; hits: QaDegradedHit[] } }
    | { event: 'done'; data: { citations: QaCitation[]; cached: boolean; stripped: number; elapsedMs: number } }
    | { event: 'error'; data: { message: string } };
  ```
  `packages/kb-core/package.json`：`name: "@kb/kb-core"`，`main/types` 指 dist，`scripts.build: tsc -p tsconfig.json`，`dependencies`：`@kb/shared`、`@kb/svn-client`、`@kb/codegraph-client`（均 `workspace:*`），`devDependencies`：`typescript`、`typeorm`（仅 type import `DataSource`）——tsconfig 照抄 `packages/llm-client/tsconfig.json`。

- [x] **Step 1: 环境基线（本仓第一个动作，先跑基线再动代码）**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
git status --porcelain                    # 预期：干净（或仅 openspec/.comet 状态文件）
docker compose --env-file .env -f ops/docker-compose.yml up -d postgres redis
PGPASSWORD=kb_dev_password psql -h 127.0.0.1 -p 5433 -U kb -d kb -c '\dt'   # 预期 14 张表
psql ... -c 'CREATE DATABASE kb_test' 2>/dev/null || true                   # 已存在则忽略
pnpm install && pnpm -r build
pnpm test:unit                            # 预期全绿，记录通过数作为本 change 回归基线
```

- [x] **Step 2: 写失败单测（config.spec.ts 追加用例）**

用例清单（沿用既有用例的环境隔离手法——临时目录 cwd + 保存/恢复目标 env）：
1. `默认值：未设任何 KB_* 时 qa = { contextBudget: 8192, maxConcurrent: 4, cacheTtlDays: 30 }，mcp = { port: 3100, rateLimitPerMin: 30, diffMaxChars: 20000 }`
2. `覆盖：KB_QA_CONTEXT_BUDGET=4096 → 4096；KB_MCP_PORT=3110 → 3110；KB_MCP_RATE_LIMIT_PER_MIN=60 → 60`
3. `非法数值回退：KB_QA_MAX_CONCURRENT=abc → 4（budgetFromEnv 口径）`
4. `qa-events 类型编译契约：构造一个 meta 事件对象断言其 event/data 字面量类型（编译期即验证，运行期断言字段存在）`

- [x] **Step 3: 跑单测确认失败**

Run: `pnpm vitest run packages/shared/src/config.spec.ts`
Expected: FAIL——`config.qa` 为 undefined（TypeError）。

- [x] **Step 4: 实现**

按 `Produces` 逐项追加 constants/config/qa-events/index（`export * from './qa-events';`）；建 kb-core 包骨架（`src/index.ts` 先 `export {};`）；vitest 别名追加 `{ find: '@kb/kb-core', replacement: resolve(__dirname, 'packages/kb-core/src/index.ts') }`；apps/api、apps/worker 的 package.json 追加 `"@kb/kb-core": "workspace:*"`。

- [x] **Step 5: 跑单测确认通过 + 构建链**

Run: `pnpm vitest run packages/shared/src/config.spec.ts && pnpm install && pnpm -r build && pnpm test:unit`
Expected: 新用例绿、`@kb/kb-core` 出现在 `pnpm -r build` 输出、既有单测数与 Step 1 基线一致。

- [x] **Step 6: 提交**

```bash
git add packages/shared/src packages/kb-core vitest.config.ts apps/api/package.json apps/worker/package.json pnpm-lock.yaml
git commit -m "$(cat <<'EOF'
feat(shared): 追加 QA/MCP 配置项、常量与 SSE 事件契约；建 @kb/kb-core 包骨架

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: kb-core 抽取（一）——project / auth-decrypt / source / budget / audit + shim + 用例随迁

**Files:**
- Create: `packages/kb-core/src/{project.ts,auth-decrypt.ts,source.ts,budget.ts,audit.ts,index.ts}`
- Modify（改 re-export shim 或薄壳）: `apps/api/src/common/project-row.ts`、`apps/api/src/history/project-auth.ts`、`apps/worker/src/ai/budget.ts`、`apps/worker/src/ai/codegraph-source.ts`、`apps/worker/src/sync/audit.ts`
- Test（随迁，git mv + 仅改 import 行）: `apps/api/src/history/project-auth.spec.ts` → `packages/kb-core/src/auth-decrypt.spec.ts`；`apps/worker/src/ai/budget.spec.ts` → `packages/kb-core/src/budget.spec.ts`；`apps/worker/src/ai/codegraph-source.spec.ts` → `packages/kb-core/src/source.spec.ts`
- Create: `packages/kb-core/src/audit.spec.ts`（新）

**Interfaces:**
- Consumes: T1 的 kb-core 骨架；`@kb/shared`（loadPlatformConfig/projectWorkdir/createCredentialCipher）、`@kb/svn-client`（type SvnAuth）、`@kb/shared` 的 `ContextSnippet`/`CommitImpact`/`DiffFile`
- Produces（kb-core 导出，后续任务全部消费这些名字）:
  ```ts
  // project.ts
  export interface ProjectRow { id: number; slug: string; name: string; svn_url: string; product_slug: string;
    status: string; index_status: string;
    cred_enc: string | null; cred_iv: string | null; cred_tag: string | null;
    has_cert: boolean; cert_enc: string | null; cert_iv: string | null; cert_tag: string | null }
  export class ProjectNotFoundError extends Error {}          // 中性 Error（§3）；api 边界负责映射 404
  export async function getProjectRowCore(ds: DataSource, id: number): Promise<ProjectRow>
  export function workdirOf(row: ProjectRow): string          // 逐字搬迁（loadPlatformConfig + projectWorkdir）

  // auth-decrypt.ts（逐字搬迁，无 Nest 依赖）
  export class CredentialUnavailableError extends Error {}
  export function decryptProjectAuth(cfg: PlatformConfig, row: ProjectRow): SvnAuth | undefined

  // source.ts（codegraphNodeArgs/parseCodegraphNodeOutput/UnparsableCodegraphOutputError 逐字搬迁）
  export function codegraphNodeArgs(symbol: string, projectDir: string): string[]
  export function parseCodegraphNodeOutput(stdout: string): ContextSnippet[]
  export class UnparsableCodegraphOutputError extends Error {}

  // budget.ts（TRUNCATION_MARK/pickContext/flattenDiff/formatImpact 逐字搬迁）
  export const TRUNCATION_MARK: string
  export function pickContext(snippets: ContextSnippet[], budgetChars: number): { picked: ContextSnippet[]; dropped: number }
  export function flattenDiff(files: DiffFile[], budgetChars: number): string
  export function formatImpact(/* 既有签名照搬 */): string

  // audit.ts（唯一行为扩展：kind 联合追加 'qa' | 'mcp'，§3 搬移清单明文）
  export async function writeAudit(ds: DataSource, projectId: number,
    kind: 'svn' | 'index' | 'cred' | 'watch' | 'notify' | 'review' | 'ai' | 'impact' | 'qa' | 'mcp',
    status: 'ok' | 'error' | 'info', detail: Record<string, unknown>): Promise<void>
  ```
  **shim 形态**（既有调用点零改动的机制）：
  - `apps/api/src/common/project-row.ts` 改为薄壳：re-export `ProjectRow`/`workdirOf`；`getProjectRow(ds, id)` 包装 `getProjectRowCore`，catch `ProjectNotFoundError` → 抛 `HttpException('项目不存在', 404)`（**api 既有行为逐字保持**，13 个调用点无感知）。
  - `apps/api/src/history/project-auth.ts`、`apps/worker/src/ai/budget.ts`、`apps/worker/src/ai/codegraph-source.ts`、`apps/worker/src/sync/audit.ts` 均改 `export { ... } from '@kb/kb-core';`（具名 re-export，签名与错误类不变）。

- [x] **Step 1: 写失败单测（audit.spec.ts 新建 + 三个随迁 spec 的 import 行先指向 @kb/kb-core）**

`packages/kb-core/src/audit.spec.ts`（fake ds 记录 query 调用，不连真库）：
1. `writeAudit(ds, 7, 'qa', 'ok', { step: 'extract' }) → INSERT 参数含 kind='qa'`（新 kind 被 TypeScript 接受且落参正确）
2. `writeAudit(ds, 7, 'mcp', 'info', { tool: 'kb_explore' }) → kind='mcp'`
3. `detail 序列化为 JSON 字符串落第 4 参`

随迁的三个 spec：`git mv` 后仅改 import（`from '@kb/kb-core'` 或相对路径 `./auth-decrypt` 等），**断言一字不改**。

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run packages/kb-core`
Expected: FAIL——模块不存在（index.ts 尚无导出）。

- [x] **Step 3: 实现搬移 + shim**

- 五个源文件**逐字搬迁**到 kb-core（含注释；`getProjectRowCore` 仅把抛错从 `HttpException` 换成 `ProjectNotFoundError`，SQL 与 ProjectRow 形状不变）；kb-core `index.ts` 具名汇出。
- 五个原路径改 shim（见 Produces 的 shim 形态）。
- **纪律**：本任务不做任何其他「顺手改进」；若发现被迫改动行为，停下并在提交信息与 tasks 报告中单列（设计 §3 的要求）。

- [x] **Step 4: 跑单测确认通过 + 全量回归**

Run: `pnpm vitest run packages/kb-core && pnpm test:unit && pnpm -r build`
Expected: kb-core 单测绿（含随迁三份 spec 的全部既有断言）；`pnpm test:unit` 无回归（worker/api 引 shim 的既有用例全绿——**这就是「零行为变更」与接线成立的证据**）。

- [x] **Step 5: 提交**

```bash
git add packages/kb-core/src apps/api/src/common/project-row.ts apps/api/src/history/project-auth.ts \
        apps/worker/src/ai/budget.ts apps/worker/src/ai/budget.spec.ts \
        apps/worker/src/ai/codegraph-source.ts apps/worker/src/ai/codegraph-source.spec.ts \
        apps/worker/src/sync/audit.ts
git commit -m "$(cat <<'EOF'
refactor(kb-core): 搬移 project/auth-decrypt/source/budget/audit 五模块并留 re-export shim（audit kind 扩 qa/mcp）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: kb-core 抽取（二）——retrieval + history-core + api 侧薄委托

**Files:**
- Create: `packages/kb-core/src/{semaphore.ts,fts.ts,retrieval.ts,history-core.ts}`
- Modify: `apps/api/src/search/{semaphore.ts,fts.ts,search.service.ts}`、`apps/api/src/history/history.service.ts`（薄委托）
- Test（随迁）: `apps/api/src/search/{semaphore.spec.ts,fts.spec.ts}` → `packages/kb-core/src/`
- Create: `packages/kb-core/src/{retrieval.spec.ts,history-core.spec.ts}`（单测）

**Interfaces:**
- Consumes: T2 的 kb-core（ProjectRow/IndexNotReadyError 等）、`CodegraphQueryClient`、`SvnClient`、`parseUnifiedDiff`/`toProjectRelativePath`（@kb/shared）
- Produces:
  ```ts
  // semaphore.ts / fts.ts：整文件随迁（Semaphore/createProjectSemaphores/FtsUnavailableError/FtsRow/sanitizeFtsQuery/searchFullText），导出名不变

  // retrieval.ts
  export class IndexNotReadyError extends Error {}     // '项目索引未就绪'（中性；api 映射 409）
  export interface HitDtoLike { name: string; kind: string; path: string; line: number; url: string }
  /** hit→DTO（buildBrowseUrl）映射的唯一出口（§3）；SearchHitDto 与 QaDegradedHit 共用此形状 */
  export function toHitDto(ctx: { productSlug: string; projectSlug: string }, name: string, kind: string, path: string, line: number): HitDtoLike
  export function assertIndexReady(row: Pick<ProjectRow, 'index_status'>): void   // 非 'ready' 抛 IndexNotReadyError
  /** 检索核：信号量（每项目 ≤maxPerProject）包裹 CLI；FTS 直读 */
  export class Retrieval {
    constructor(cg: Pick<CodegraphQueryClient, 'query' | 'callers' | 'callees' | 'impact'>, maxPerProject = 3)
    symbolSearch(projectId: number, workdir: string, q: string, limit: number): Promise<SearchHit[]>
    fullTextSearch(projectId: number, dbPath: string, q: string, limit: number): FtsRow[]   // FtsUnavailableError 原样上抛
    callers(projectId: number, workdir: string, symbol: string, limit: number): Promise<SymbolRef[]>
    impact(projectId: number, workdir: string, symbol: string, depth?: number): Promise<ImpactRef[]>
  }

  // history-core.ts
  export interface CommitFilterCore { author?: string; from?: string; to?: string; q?: string; page: number; pageSize: number }
  export interface CommitRowCore { revision: number; author: string; commitDate: string; message: string; changedCount: number }
  export class SvnUnreachableError extends Error {}    // api 映射 503；MCP 工具转错误文本不崩进程
  export function queryCommitsPage(ds: DataSource, projectId: number, f: CommitFilterCore): Promise<{ total: number; items: CommitRowCore[] }>
  export function queryMaxRevision(ds: DataSource, projectId: number): Promise<number | null>   // QA 缓存键的 maxRev（§5.5）
  export function queryAsOf(ds: DataSource, projectId: number): Promise<string | null>
  /** svn diff + 解析 + repoRoot 剥离（剥离唯一化：改调 @kb/shared 的 toProjectRelativePath，§3） */
  export function svnDiffParsed(deps: { svn: Pick<SvnClient, 'diff'>; cfg: PlatformConfig }, row: ProjectRow, from: number, to: number): Promise<DiffFile[]>
  ```
  api 侧薄委托（既有控制器/路由/DTO 不动）：
  - `SearchService`：校验(400) 留下；`readyProject` → `getProjectRow` + `assertIndexReady`（catch → 409）；检索改调 `new Retrieval(this.cg)` 的方法；`toDto` 改调 kb-core `toHitDto`。
  - `HistoryService`：commits 分页/asOf 委托 `queryCommitsPage`/`queryAsOf`；`svnDiffParsed` 私有方法删除改调 kb-core（catch `SvnUnreachableError` → 503 `{ reason: 'svn 不可达' }`）；**headRev/LRU/滞后补入队编排原样保留在 api**（§3 边界）。

- [x] **Step 1: 写失败单测（retrieval.spec + history-core.spec）**

`packages/kb-core/src/retrieval.spec.ts`（fake cg 记录调用；真 Semaphore 不 mock 时间）：
1. `toHitDto：ctx 为 surveillance/fgv100 → url 形如 /browse/surveillance/fgv100/<path>#L<line>`
2. `assertIndexReady('ready') 不抛；('indexing') 抛 IndexNotReadyError`
3. `Retrieval.symbolSearch 走信号量（同项目第 4 个并发挂起，项目间不互斥——沿用 semaphore 既有语义，断言调用到达 cg.query）`
4. `Retrieval.impact 透传 depth 默认（cg.impact 收到 { depth: 2 }）`

`packages/kb-core/src/history-core.spec.ts`：
1. `svnDiffParsed：fake svn 返回 'Index: trunk/app/trunk/a.c…' 形态 diff → path 剥离为项目相对（与 toProjectRelativePath 语义一致）`
2. `svnDiffParsed：fake svn 抛错 → SvnUnreachableError（不含凭据明文）`
3. `queryMaxRevision：fake ds 返回 max → number | null`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run packages/kb-core`
Expected: FAIL——retrieval/history-core 模块不存在。

- [x] **Step 3: 实现搬移 + 薄委托**

按 Produces 实现；`apps/api/src/search/{semaphore.ts,fts.ts}` 改 re-export（spec 随迁到 kb-core）；search.service/history.service 改薄委托。**既有控制器、DTO、路由零改动。**

- [x] **Step 4: 单测 + 既有 int 回归（本任务的验收核心）**

Run:
```bash
pnpm vitest run packages/kb-core apps/api/src/search apps/api/src/history && pnpm test:unit
KB_IT=1 pnpm vitest run apps/api/test/search.int.spec.ts apps/api/test/history-commits.int.spec.ts apps/api/test/history-diff.int.spec.ts --no-file-parallelism
```
Expected: 全绿。**三个既有 int spec 一字未改仍然全绿 = 「纯搬移零行为变更」的证据**（含 svnDiffParsed 剥离逻辑唯一化后 history-diff 不回归）。若任何 int 被迫修改断言，停下：要么修复实现，要么在提交信息与 tasks 报告中单列偏差（设计 §3 的硬要求）。

- [x] **Step 5: 提交**

```bash
git add packages/kb-core/src apps/api/src/search apps/api/src/history
git commit -m "$(cat <<'EOF'
refactor(kb-core): 搬移检索核与提交历史核，api Search/History 改薄委托（剥离逻辑唯一化）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: 迁移 1760000000003 + 四实体

**Files:**
- Create: `packages/db/src/migrations/1760000000003-AiQaMcp.ts`
- Create: `packages/db/src/entities/{qa-session.entity.ts,qa-message.entity.ts,qa-cache.entity.ts,personal-access-token.entity.ts}`
- Modify: `packages/db/src/entities/index.ts`、`packages/db/src/data-source.ts`
- Test: `packages/db/test/migrate-ai-qa-mcp.int.spec.ts`（新建，集成）

**Interfaces:**
- Consumes: 无（T2/T3 不依赖表结构）
- Produces:
  ```ts
  export class QaSessionEntity { id; userId; projectId; title; createdAt; updatedAt }        // @Entity('qa_sessions')
  export class QaMessageEntity { id; sessionId; role: 'user' | 'assistant'; content; citations: QaCitation[] | null;
                                  cached: boolean; degraded: boolean; createdAt }             // @Entity('qa_messages')
  export class QaCacheEntity { key; projectId; question; historyFingerprint; answer;
                                citations: QaCitation[] | null; maxRev: number | null; createdAt }  // @Entity('qa_cache')，key 为 PK
  export class PersonalAccessTokenEntity { id; userId; name; tokenHash; prefix; lastUsedAt: Date | null; revokedAt: Date | null; createdAt }
  ```
  DDL（迁移 `up()` 完整内容，`down()` 精确逆序——照 Design Doc §4，列名 snake_case）：
  ```sql
  CREATE TABLE qa_sessions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title VARCHAR(120) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE qa_messages (
    id SERIAL PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES qa_sessions(id) ON DELETE CASCADE,
    role VARCHAR(9) NOT NULL CONSTRAINT ck_qa_messages_role CHECK (role IN ('user','assistant')),
    content TEXT NOT NULL,
    citations JSONB,
    cached BOOLEAN NOT NULL DEFAULT false,
    degraded BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX ix_qa_messages_session ON qa_messages (session_id, id);
  CREATE TABLE qa_cache (
    key CHAR(64) PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    history_fingerprint CHAR(64) NOT NULL,
    answer TEXT NOT NULL,
    citations JSONB,
    max_rev INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX ix_qa_cache_project_created ON qa_cache (project_id, created_at);
  CREATE TABLE personal_access_tokens (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(64) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    prefix VARCHAR(12) NOT NULL,
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT ux_pat_token_hash UNIQUE (token_hash)
  );
  CREATE INDEX ix_pat_user ON personal_access_tokens (user_id);
  ```

- [x] **Step 1: 写失败集成测试（照抄 `packages/db/test/migrate.int.spec.ts` 骨架：`describe.skipIf(!RUN)` + kb_test 库）**

用例：
1. `up() 后 4 张新表存在`——查 information_schema 断言表名集合
2. `qa_messages 的 role CHECK 生效`——插 `role='system'` → 抛
3. `pat 的 token_hash 唯一约束生效`——同 hash 插两次 → 第二次抛
4. `qa_messages 的 INDEX (session_id, id) 存在`（pg_indexes 断言）
5. `down() 完整回滚`（同库最后跑，down 后 4 表消失，再 up 恢复，避免影响其它集成套件）
6. `runMigrations 二次执行为 no-op`

- [x] **Step 2: 跑集成确认失败**

Run: `KB_IT=1 pnpm vitest run packages/db/test/migrate-ai-qa-mcp.int.spec.ts --no-file-parallelism`
Expected: FAIL——`relation "qa_sessions" does not exist`。

- [x] **Step 3: 实现迁移与实体**

四个实体文件（TypeORM 装饰器，`@Column({ name: '...' })` 显式 snake_case，与既有实体风格一致；`citations` 用 `type: 'jsonb', nullable: true`）；entities/index.ts 追加；data-source.ts 的 migrations **追加在末尾**（顺序不可前插）。

- [x] **Step 4: 跑集成确认通过 + 对 dev 库执行**

Run: `KB_IT=1 pnpm vitest run packages/db/test/migrate-ai-qa-mcp.int.spec.ts packages/db/test/migrate.int.spec.ts --no-file-parallelism`
Expected: 两个迁移测试全绿（后者证明既有迁移未被破坏）。
```bash
pnpm migrate
PGPASSWORD=kb_dev_password psql -h 127.0.0.1 -p 5433 -U kb -d kb -c '\dt'   # 预期 18 张表
```

- [x] **Step 5: 提交**

```bash
git add packages/db/src packages/db/test
git commit -m "$(cat <<'EOF'
feat(db): 迁移 1760000000003 与 QA 会话/消息/缓存/PAT 四实体

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: kb-core pat.ts + projects-meta.ts + api /me/tokens 自服务端点

**Files:**
- Create: `packages/kb-core/src/{pat.ts,pat.spec.ts,projects-meta.ts}`
- Create: `apps/api/src/tokens/{tokens.controller.ts,tokens.service.ts,tokens.module.ts,dto.ts}`
- Modify: `apps/api/src/app.module.ts`（imports 追加 TokensModule）、`packages/kb-core/src/index.ts`
- Test: `apps/api/test/tokens.int.spec.ts`（新建，集成）

**Interfaces:**
- Consumes: T1 的 `MCP_PAT_PREFIX`/`MCP_PAT_PREFIX_LEN`/`MCP_PAT_LAST_USED_THROTTLE_SEC`；T4 的 personal_access_tokens 表
- Produces:
  ```ts
  // packages/kb-core/src/pat.ts（§6.2 的全部语义；MCP 进程与 api 共用）
  export interface PatGenerated { token: string; hash: string; prefix: string }
  /** kbp_ + 43 位 base64url（32 bytes 随机）；hash = sha256 hex（64 位）；prefix = 明文前 8 位 */
  export function generatePat(): PatGenerated
  export function hashPat(token: string): string
  export interface PatIdentity { patId: number; userId: number; username: string; role: string }
  /** 失败一律返回 null（缺失/无效/已吊销不区分——不泄露存在性）；last_used_at 节流写（距上次 ≥60s 才 UPDATE，
   *  不判返回计数——raw UPDATE 返回形态陷阱，全局约束） */
  export async function verifyPat(ds: DataSource, token: string, now?: () => Date): Promise<PatIdentity | null>
  export async function createPatRow(ds: DataSource, userId: number, name: string, gen: PatGenerated): Promise<{ id: number }>
  export interface PatRowView { id: number; name: string; prefix: string; lastUsedAt: string | null; revokedAt: string | null; createdAt: string }
  export async function listPatRows(ds: DataSource, userId: number): Promise<PatRowView[]>
  /** 本人且未吊销 → UPDATE revoked_at=now()，返回 true；否则 false（控制器转 404）。先 SELECT 后 UPDATE，不判计数 */
  export async function revokePatRow(ds: DataSource, userId: number, id: number): Promise<boolean>

  // packages/kb-core/src/projects-meta.ts（kb_projects 工具与 kb_explore 的 project 解析共用）
  export interface ProjectMeta { productId: number; productSlug: string; projectId: number; projectSlug: string; projectName: string; indexStatus: string; lastSyncedRev: number | null }
  export async function listProjectMetas(ds: DataSource): Promise<ProjectMeta[]>
  /** '产品/项目' 或数字 id → ProjectRow；未命中 null（调用方给出「项目不存在 + 可用清单」提示） */
  export async function resolveProject(ds: DataSource, ref: string | number): Promise<ProjectRow | null>
  ```
  REST（`@Controller('me/tokens')`，登录可读、无 @Roles；userId 一律取 `req.session.userId`）：
  - `GET /me/tokens` → `PatRowView[]`（**只回安全字段，绝无 token_hash/明文**）
  - `POST /me/tokens` body `{ name: string }`（非空、≤64，class-validator）→ 201 `{ id, name, prefix, token, createdAt }`——**token 唯一一次明文回显**
  - `DELETE /me/tokens/:id` → 204（非本人/不存在/已吊销 → 404）

- [x] **Step 1: 写失败单测 `packages/kb-core/src/pat.spec.ts`**

1. `generatePat：token 以 kbp_ 开头、总长 47（4+43）、仅 base64url 字符集；hash = sha256(token) 十六进制 64 位；prefix = token 前 8 位`
2. `hashPat 与 generatePat().hash 一致`
3. `generatePat 两次生成不相等（随机性）`
4. `verifyPat：fake ds 返回有效未吊销行 + JOIN users 行 → PatIdentity 正确，且 last_used_at 距上次 ≥60s 时发生 UPDATE、<60s 时不发生（记录 query 调用断言）`
5. `verifyPat：hash 查无行 / revoked_at 非空 → 一律 null（错误信息不得区分原因）`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run packages/kb-core/src/pat.spec.ts`
Expected: FAIL——模块不存在。

- [x] **Step 3: 写失败集成测试 `apps/api/test/tokens.int.spec.ts`**

骨架照抄 `apps/api/test/hooks.int.spec.ts`（NestFactory + supertest + cookie 登录 + kb_test）。用例：
1. `POST 生成 → 201 响应含 token（kbp_ 前缀）；DB 里只有 sha256（SELECT token_hash 断言长度 64 且 ≠ 明文）、prefix 落库`
2. `GET 列表 → 只含 id/name/prefix/lastUsedAt/revokedAt/createdAt，JSON.stringify(响应) 不含 token 明文与 hash`
3. `verifyPat 闭环：用 POST 返回的明文调 kb-core verifyPat（int 内直接 import）→ 命中身份；吊销后（DELETE）→ null`
4. `DELETE 他人 token → 404；DELETE 不存在 id → 404`
5. `DELETE 后再 GET：revokedAt 非空`
6. `未登录 → 401；普通 user 角色可自服务（不要求 admin）`
7. `name 空/超 64 → 400 中文错误`

- [x] **Step 4: 跑测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/tokens.int.spec.ts --no-file-parallelism`
Expected: FAIL——`Cannot POST /api/me/tokens`（404）。

- [x] **Step 5: 实现**

pat.ts/projects-meta.ts 按 Produces（随机源 `crypto.randomBytes`，base64url 手写 `.toString('base64url')`）；tokens 三件套 + app.module 追加。**接线断言即用例 3**（verifyPat 有 api 侧调用方；MCP 侧在 T11 再接）。

- [x] **Step 6: 跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/api/test/tokens.int.spec.ts --no-file-parallelism && pnpm vitest run packages/kb-core && pnpm test:unit && pnpm -r build`
Expected: 全绿。

- [x] **Step 7: 提交**

```bash
git add packages/kb-core/src apps/api/src/tokens apps/api/src/app.module.ts apps/api/test/tokens.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(tokens): kb-core PAT 与项目元信息模块及 /me/tokens 自服务端点

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: web SettingsView.vue（PAT 管理）+ /settings 路由 + 接线断言

**Files:**
- Create: `apps/web/src/views/SettingsView.vue`
- Modify: `apps/web/src/api.ts`（追加 token 类型与函数）、`apps/web/src/routes.ts`（追加 `/settings`）、`apps/web/src/App.vue`（导航追加「个人设置」）
- Test: `apps/web/src/routes.spec.ts`（追加断言）、`apps/web/src/qa-wiring.spec.ts`（新建——本任务先落 SettingsView 部分，T10 追加 QaView 部分）

**Interfaces:**
- Consumes: T5 的 `/me/tokens` 三端点
- Produces:
  ```ts
  // api.ts 追加
  export interface TokenInfo { id: number; name: string; prefix: string; lastUsedAt: string | null; revokedAt: string | null; createdAt: string }
  export function listTokens(): Promise<TokenInfo[]>
  export function createToken(name: string): Promise<{ id: number; name: string; prefix: string; token: string; createdAt: string }>
  export function revokeToken(id: number): Promise<void>
  ```
  `SettingsView.vue` 要点（§8）：PAT 列表（名称/prefix/最近使用/创建时间/已吊销标记）；「生成令牌」→ `el-dialog` 一次性展示明文 + 复制按钮（`navigator.clipboard`）+ 显著警示「关闭后不可再见」；「吊销」需确认框；吊销后的行灰显。**不做组件测试（仓规）**——逻辑全部是直连 api 函数的薄交互，可测逻辑为零；接线由 qa-wiring.spec 钉住。

- [x] **Step 1: 写失败测试**

`apps/web/src/routes.spec.ts` 追加：
1. `'/settings' 匹配 SettingsView`
2. `'/settings' 不被 '/browse/...' 通配解释（resolve matched 的组件名正确）`

`apps/web/src/qa-wiring.spec.ts` 新建（**源码断言**——读 SFC 源文件文本）：
1. `SettingsView.vue 源码 import 并调用了 createToken/listTokens/revokeToken（三个函数名都出现）`
2. `SettingsView.vue 含「关闭后不可再见」警示文案（一次性明文语义被钉住）`
3. `api.ts 导出了 listTokens/createToken/revokeToken 与 TokenInfo`

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run apps/web`
Expected: FAIL——`/settings` 无路由记录、SettingsView 不存在。

- [x] **Step 3: 实现**

按 Produces 实现 api.ts 追加、路由（静态段，追加在 `/settings/subscriptions` 附近）、导航、SettingsView.vue。样式沿用 NotificationsView 的 head/item 类风格。

- [x] **Step 4: 构建与测试验收**

Run: `pnpm vitest run apps/web && pnpm --filter @kb/web build`
Expected: 全绿（`vue-tsc --noEmit` 通过 = 组件类型防线）。

- [x] **Step 5: 提交**

```bash
git add apps/web/src
git commit -m "$(cat <<'EOF'
feat(web): 个人设置页（PAT 生成一次性明文/复制/吊销）与 /settings 路由接线断言

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: QA 纯函数（一）——提词 + 合并去重 + 组装预算截断 + codegraphNode 执行封装

**Files:**
- Create: `apps/api/src/qa/{extract-terms.ts,extract-terms.spec.ts,assemble-context.ts,assemble-context.spec.ts}`
- Modify: `packages/kb-core/src/source.ts`（追加执行封装）、`packages/kb-core/src/source.spec.ts`（追加用例）、`packages/kb-core/src/index.ts`

**Interfaces:**
- Consumes: T1 常量（QA_EXTRACT_MAX_TERMS/QA_TOP_SYMBOLS/QA_README_MAX_CHARS/QA_HISTORY_MAX_*）；T2 的 `pickContext`/`TRUNCATION_MARK`/`codegraphNodeArgs`/`parseCodegraphNodeOutput`；`SearchHit`/`FtsRow`/`SymbolRef`/`ContextSnippet`
- Produces:
  ```ts
  // extract-terms.ts（§5.1 兜底 + 解析）
  /** 启发式提取：问题中的英文 token（[A-Za-z_][A-Za-z0-9_]{1,}）拆 camelCase/snake_case，去重取 ≤QA_EXTRACT_MAX_TERMS */
  export function heuristicTerms(question: string): string[]
  /** LLM 提词输出解析：JSON 字符串数组 → string[]（≤8 截断）；任何非法（非数组/非字符串项/空）→ null */
  export function parseTermsJson(raw: string): string[] | null

  // kb-core source.ts 追加（执行封装；解析纪律不变：UnparsableCodegraphOutputError 照抛，吞错是调用方职责）
  export type CliRunner = (args: string[]) => Promise<string>
  /** spawn 封装：60s SIGKILL 超时、LC_ALL=C.UTF-8（与 codegraph-client 的 run 同构） */
  export function spawnCliRunner(binary?: string): CliRunner
  /** run(codegraphNodeArgs(symbol, workdir)) → parseCodegraphNodeOutput；命令失败（Error）原样上抛由调用方记审计 */
  export async function codegraphNode(run: CliRunner, workdir: string, symbol: string): Promise<ContextSnippet[]>

  // assemble-context.ts（§5.2 组装，纯函数无 IO）
  export interface RetrievedSymbol { name: string; kind: string; path: string; line: number; url: string; score: number; source: 'symbol' | 'full' }
  /** 符号/FTS 两路命中合并去重（键 name@path:line；symbol 来源优先于 full；score 降序），取 top QA_TOP_SYMBOLS */
  export function mergeSymbolHits(symbolHits: SearchHit[], ftsHits: FtsRow[], productSlug: string, projectSlug: string): RetrievedSymbol[]
  export interface QaHistoryTurn { role: 'user' | 'assistant'; content: string }
  export interface AssembleInput {
    symbols: RetrievedSymbol[];
    sources: ContextSnippet[];                                  // ≤QA_MAX_SOURCE_SYMBOLS 个符号的源码片段（T9 编排取）
    callers: Array<{ symbol: string; refs: SymbolRef[] }>;       // top QA_CALLER_SYMBOLS 个符号
    readme: string | null;                                      // ≤QA_README_MAX_CHARS（T9 编排读）
    history: QaHistoryTurn[];                                   // 已截断的先前轮次
  }
  export interface AssembleResult { contextPrompt: string; truncated: boolean }
  /** 优先级：命中符号源码 > 调用关系 > README（§5.2/决策 1）；预算内先装历史段（≤QA_HISTORY_MAX_CHARS），
   *  剩余给检索段；复用 pickContext 语义（不做半条截断，单条装不下整条丢弃）；截断发生 → 尾附 TRUNCATION_MARK 且 truncated=true */
  export function assembleQaContext(input: AssembleInput, budgetChars: number): AssembleResult
  ```

- [x] **Step 1: 写失败单测（extract-terms.spec + assemble-context.spec + source.spec 追加）**

`extract-terms.spec.ts`：
1. `英文问题 'picStore_DISK 调用者' → ['picStore', 'disk'] 类拆分（camelCase/snake_case 都拆），去重 ≤8`
2. `纯中文问题 → []（兜底命中注定差是 §5.1 明文语义，不是失败）`
3. `parseTermsJson('["a","b"]') → ['a','b']；9 个词 → 截断 8 个`
4. `parseTermsJson('{"a":1}') / '不是json' / '["a",1]' → null`

`assemble-context.spec.ts`：
1. `mergeSymbolHits：两路同键去重且 symbol 来源优先；top 8 截断；url 由 buildBrowseUrl 生成`
2. `assembleQaContext：预算充裕 → prompt 含源码段、调用关系段（'<符号> ← <调用方>' 形态）、README 段，truncated=false`
3. `预算只够源码 → 调用关系/README 被丢（整条丢弃非半截），truncated=true，prompt 尾部含 TRUNCATION_MARK`
4. `历史段：≤2k chars 保留完整；超限从最旧截断（prompt 声明「更早的对话已省略」语义由 T9 的 prompt 声明承接，本函数只管预算）`
5. `README >1k chars → 由调用方截好传入；函数对 null readme 正常（无该段）`

`source.spec.ts` 追加：
1. `codegraphNode：fake runner 返回实测形态输出 → 1 个 ContextSnippet（path/line/text 正确）`
2. `codegraphNode：fake runner 返回 'Symbol "X" not found' → []（正常答案）`
3. `codegraphNode：fake runner 抛错 → 原样上抛（调用方记审计）`
4. `codegraphNode：有 Location 无围栏 → UnparsableCodegraphOutputError 上抛（唯一解析器纪律）`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/api/src/qa packages/kb-core/src/source.spec.ts`
Expected: FAIL——模块不存在。

- [x] **Step 3: 实现**

纯函数照 Produces；kb-core source.ts 追加执行封装（不改既有三导出）。

- [x] **Step 4: 跑单测确认通过**

Run: `pnpm vitest run apps/api/src/qa packages/kb-core && pnpm test:unit && pnpm -r build`
Expected: 全绿。（接线断言在 T9——这些纯函数的调用方是 qa.service，int 覆盖。）

- [x] **Step 5: 提交**

```bash
git add apps/api/src/qa packages/kb-core/src
git commit -m "$(cat <<'EOF'
feat(qa): 提词与检索组装纯函数（合并去重/预算整条截断）与 codegraph node 执行封装

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 8: QA 纯函数（二）——引用锚点校验句级状态机 + SSE 事件构造 + 缓存键

**Files:**
- Create: `apps/api/src/qa/{citation-guard.ts,citation-guard.spec.ts,sse-encode.ts,sse-encode.spec.ts,cache-key.ts,cache-key.spec.ts}`

**Interfaces:**
- Consumes: T1 的 `QaSseEvent`/`QaCitation`（@kb/shared）
- Produces:
  ```ts
  // citation-guard.ts（§5.3 句级 hold-back 流式；纯状态机，无 IO）
  export interface GuardSentence { text: string; citations: QaCitation[]; stripped: boolean; strippedSymbols: string[] }
  export type CitationResolver = (symbol: string) => QaCitation | null;   // 生产 = 检索命中集的 name→{url,line} 映射
  /** 句边界字符集：中文句叹问 + 英文标点 + 分号 + 换行（§5.3 原文集合） */
  export class CitationGuard {
    constructor(known: Set<string>, resolve: CitationResolver)
    /** 喂 delta；缓冲至句边界成句后返回 0..n 个结果：
     *  句内 [[x]] 全部命中 known → text（标记替换为空）+ citations；任一未命中 → stripped=true 整句不输出 + strippedSymbols；
     *  句内无标记 → 原样输出（连接句不需锚点）。模型漏写标记不判失败（机械可验证边界）。 */
    push(delta: string): GuardSentence[]
    /** 流结束：残余缓冲成句处理（无句尾标点也放行） */
    flush(): GuardSentence[]
  }

  // sse-encode.ts
  /** QaSseEvent → `event: <name>\ndata: <json>\n\n` 两行 SSE 帧（§5.4） */
  export function sseEncode(e: QaSseEvent): string

  // cache-key.ts（§5.5 全部键语义）
  export function normalizeQuestion(q: string): string            // trim + 连续空白折叠为单空格
  export function historyFingerprint(turns: QaHistoryTurn[]): string   // sha256(JSON 序列化 [role, content] 序列)；空序列有稳定值
  export function qaCacheKey(normalized: string, projectId: number, maxRev: number | null, fingerprint: string): string  // sha256 → 64 hex
  export function isRepeatOfLast(question: string, lastUserContent: string | null): boolean   // 归一后逐字相同
  ```

- [x] **Step 1: 写失败单测**

`citation-guard.spec.ts`：
1. `句内 [[knownSymbol]] 命中 → text 不含 [[ ]]，citations 含 {symbol,url,line}`
2. `句内 [[unknown]] 未命中 → stripped=true、text 为空、strippedSymbols=['unknown']`
3. `句内无标记 → 原样输出，stripped=false`
4. `跨 delta 的句子：'picStore[[x' + ']] 被调用。' 两个 push 拼成一句处理（缓冲正确）`
5. `一句含两个标记：一个命中一个未命中 → 整句剥离（保守语义），strippedSymbols 只含未命中者`
6. `flush：流结束残余 '没有句尾标点的尾句' 成句放行（无标记原样）`
7. `中文句边界 '。' 与换行 '\n' 都触发成句`

`sse-encode.spec.ts`：
1. `meta 事件编码为 'event: meta\ndata: {...}\n\n'，JSON 可反解`
2. `七种事件类型都能编码（构造样例逐一断言 event 字段）`

`cache-key.spec.ts`：
1. `normalizeQuestion('  a   b ') === 'a b'`
2. `historyFingerprint：空序列稳定；序列不同（role 或 content 变）→ 指纹不同；同序列两次一致`
3. `qaCacheKey：任一输入变（问题/项目/maxRev/指纹）→ 键变；全部同 → 键同；长度 64`
4. `isRepeatOfLast：归一后逐字相同 → true；不同 → false；lastUserContent=null → false`

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/api/src/qa`
Expected: FAIL——模块不存在。

- [x] **Step 3: 实现**

照 Produces；标记提取正则（形如双方括号包裹的非嵌套内容）**只写在代码里，注释中不内联正则正文**（块注释 `*/` 陷阱，全局约束）。

- [x] **Step 4: 跑单测确认通过**

Run: `pnpm vitest run apps/api/src/qa && pnpm test:unit`
Expected: 全绿。

- [x] **Step 5: 提交**

```bash
git add apps/api/src/qa
git commit -m "$(cat <<'EOF'
feat(qa): 引用锚点校验句级状态机、SSE 帧构造与缓存键/指纹/重复短路纯函数

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 9: api qa 模块——会话 CRUD + SSE 端点 + 编排 + 降级三级 + 并发护栏

**Files:**
- Create: `apps/api/src/qa/{qa.module.ts,qa.controller.ts,qa.service.ts,qa-session.service.ts,qa-concurrency.ts,dto.ts}`
- Create: `apps/api/src/qa/qa-concurrency.spec.ts`（单测）
- Modify: `apps/api/src/app.module.ts`（imports 追加 QaModule）
- Test: `apps/api/test/qa.int.spec.ts`（新建，集成——本 change 最重的证据面）

**Interfaces:**
- Consumes: T2/T3 kb-core（Retrieval/CodegraphQueryClient/writeAudit/getProjectRowCore/workdirOf/queryMaxRevision）、T7/T8 全部纯函数、T4 实体、llm-client（createLlmClient）、`QaSseEvent`
- Produces:
  ```ts
  // qa-concurrency.ts
  export class QaConcurrency {
    constructor(maxGlobal: number)
    /** 全局超 maxGlobal 或该用户已有在途 → 抛 HttpException(429)；否则返回 release()（§5.6） */
    acquire(userId: number): () => void
  }

  // qa-session.service.ts（§5.7；userId 一律来自 session）
  export interface QaSessionSummary { id: number; projectId: number; title: string; createdAt: string; updatedAt: string }
  export class QaSessionService {
    create(userId: number, projectId: number): Promise<{ id: number }>       // title 初始 '新会话'
    list(userId: number, projectId?: number): Promise<QaSessionSummary[]>     // 本人、id 倒序
    getWithMessages(userId: number, sessionId: number): Promise<{ session: QaSessionSummary; messages: QaMessageView[] }>  // 非本人 → 404
    remove(userId: number, sessionId: number): Promise<void>                  // 直接删行；qa_cache 不动（§5.7）
    appendUser(sessionId: number, content: string): Promise<{ id: number }>
    appendAssistant(sessionId: number, content: string, citations: QaCitation[] | null, flags: { cached: boolean; degraded: boolean }): Promise<{ id: number }>
    titleFromFirstQuestion(sessionId: number, question: string): Promise<void>  // 截断 QA_SESSION_TITLE_MAX
    historyTurns(sessionId: number): Promise<QaHistoryTurn[]>                 // 全量（截断在 assembleQaContext/编排）
    lastUserContent(sessionId: number): Promise<string | null>
    lastAssistantAnswer(sessionId: number): Promise<{ content: string; citations: QaCitation[] | null } | null>
  }

  // qa.service.ts（编排薄壳；llm/cg/ds 均可注入——int 注 fake LLM）
  export interface QaAnswerDeps { ds: DataSource; retrieval: Retrieval; cfg: PlatformConfig; llm: LlmClient | null; run: CliRunner }
  export class QaService {
    constructor(sessionSvc: QaSessionService, deps: QaAnswerDeps)
    /** 编排 §5 全流水线；write 回调逐事件写出；内部不再 catch 业务外的异常（控制器兜底 error 事件） */
    async answer(projectId: number, sessionId: number, question: string, write: (e: QaSseEvent) => void): Promise<void>
  }

  // qa.controller.ts
  @Controller()  // POST /projects/:id/qa + /qa/sessions 族；全部登录态
  POST /projects/:id/qa   body { sessionId: number; question: string(1..2000) }   → SSE（见下）
  GET  /qa/sessions?projectId=  → QaSessionSummary[]
  POST /qa/sessions       body { projectId: number }        → 201 { id }
  GET  /qa/sessions/:id   → { session, messages }
  DELETE /qa/sessions/:id → 204
  ```
  **SSE 端点时序**（控制器）：先 `concurrency.acquire(userId)`（失败抛 429，**在 flush 之前**——Nest 正常 JSON 错误响应）→ `res.setHeader('Content-Type','text/event-stream' / 'Cache-Control','no-cache' / 'X-Accel-Buffering','no')` → `res.flushHeaders()` → `qaService.answer(..., e => res.write(sseEncode(e)))` → finally `release(); res.end()`。异常兜底写一条 `error` 事件后 end。
  **answer 编排**（§5 逐条，执行者按此顺序不得调换）：
  1. 会话归属校验（非本人 404——由 sessionSvc 保证）+ `appendUser` + 首问 `titleFromFirstQuestion`。
  2. **重复短路**（§5.5）：`isRepeatOfLast(question, lastUserContent)` → 直接回放 `lastAssistantAnswer`（meta{cached:true} + 按句 delta + citation 重发 + done{cached:true}），零 LLM。
  3. 缓存键：`maxRev = queryMaxRevision(ds, projectId)`（零 svn 调用）；`fingerprint = historyFingerprint(historyTurns)`；命中 qa_cache → 回放（同上形态）。
  4. **提词**（§5.1）：`llm.chat({ system: 提词固定 system, user: question, maxTokens: QA_EXTRACT_MAX_TOKENS })` → `parseTermsJson`；llm=null/失败/非法 → `heuristicTerms` + `writeAudit(ds, projectId, 'qa', 'info', { step:'extract', fallback:true, reason })`；**提词不重试**。
  5. **检索**（§5.2）：terms 各一查 `retrieval.symbolSearch(workdir, term, 20)` + `retrieval.fullTextSearch(dbPath, term, 20)` → `mergeSymbolHits` top 8。**空 → 第三级**：写 user+assistant 消息、delta 固定文案「未在知识库中找到相关代码…」、`done{}`（**正常终态**，不 error、不调 LLM）。
  6. 源码片段：top ≤QA_MAX_SOURCE_SYMBOLS 个符号 `codegraphNode(run, workdir, symbol)`；单个失败 catch（Error 与 Unparsable 都吞）→ `writeAudit qa/info { step:'source', symbol, reason }` 继续。
  7. callers：top ≤QA_CALLER_SYMBOLS 个符号 `retrieval.callers(workdir, symbol, QA_CALLERS_LIMIT)`。
  8. README：工作副本根 `README*`（node:fs 读，>QA_README_MAX_CHARS 截断；读失败 null）。
  9. `assembleQaContext({ symbols, sources, callers, readme, history }, cfg.qa.contextBudget)`；truncated → `notice{kind:'truncated-context'}` + prompt 声明「上下文可能不完整」。
  10. **答案流**（§5.3/§5.6）：prompt 契约 system（纯文本作答 + `[[符号]]` 标记 + 未在上下文的符号不得提及 + 找不到答「未在知识库中找到」）；`chatStream` 的 sessionId 每次答案调用新生成；delta → `CitationGuard.push`（known = 命中符号名集合含 callers 名；resolve = 命中集 name→{url,line}）→ 句级 delta/citation/notice 事件。
  11. **一级重试**：chatStream 抛超时/网络错 → 重试一次（**新 sessionId**）；仍失败 → **二级降级**：`degraded{mode:'retrieval-only', hits}` + `appendAssistant(..., { degraded:true })`；llm=null 直接二级。降级告警去重：每 (project, hour) 至多一条 `writeAudit qa/info { reason:'llm-unavailable' }`（进程内 Set 记 (projectId, hourBucket)）。
  12. `done{citations, cached:false, stripped, elapsedMs}`；`appendAssistant` 落库（citations 存 jsonb）；**degraded=false 才写缓存**：`getRepository(QaCacheEntity).upsert([row], ['key'])`（repository 写入，不用 raw query——全局陷阱）；缓存写入后 best-effort 清理过期行（`DELETE ... WHERE created_at < now() - TTL`，进程内每 10 分钟一次，**不判返回值**）。

- [x] **Step 1: 写失败单测 `qa-concurrency.spec.ts`**

1. `全局 max=4：4 个不同用户 acquire 全成功，第 5 个抛 429`
2. `单用户并发 1：同用户第二个 acquire 抛 429（其他用户不受影响）`
3. `release 后可再 acquire`

- [x] **Step 2: 写失败集成测试 `apps/api/test/qa.int.spec.ts`**

骨架照 tokens.int.spec.ts（Nest + supertest + kb_test；项目夹具 index_status='ready'、workdir 指向临时目录含假 `.codegraph/codegraph.db`——FTS/符号面注入 fake `CodegraphQueryClient` 到 QaModule 或直接构造 QaService 注入 fake retrieval）。**LLM 一律 fake**（`chat` 返回固定 terms JSON；`chatStream` 为 async 生成器 yield 固定句子，记录调用次数与 sessionId）。SSE 断言方式：supertest 收完整响应体后按 `event:` 行解析。

用例（§10 int 行逐条）：
1. `缓存命中：不同会话同首问两次 → 第二次 meta.cached=true 且 fake llm.chatStream 调用次数仍为 1`
2. `指纹隔离：同会话问 A、B 后再问 A → 仍产生新 LLM 调用（指纹含历史）；跨会话相同首问命中（用例 1 已证）`
3. `重复短路：同会话连续逐字同问 → 第二次零 LLM 调用、delta 回放上一轮文本、done.cached=true`
4. `一级重试：chatStream 第 1 次抛错第 2 次成功 → 回答正常；两次调用的 sessionId 不同（fake 记录断言）`
5. `二级降级：chatStream 两次都抛错 → degraded 事件含 hits（url 形如 /browse/...）、qa_messages.degraded=true、无缓存行`
6. `三级「未找到」：fake 检索返回空 → delta 固定文案 + done，零 LLM 调用、无 error 事件`
7. `引用剥离：fake 流输出含 [[known]] 与 [[unknown]] 混合句 → delta 无 unknown 句、notice{kind:'stripped-sentence'}、done.stripped≥1、assistant 消息 citations 落库`
8. `截断标注：小预算 + 大源码 → notice{kind:'truncated-context'}`
9. `会话 CRUD：创建/列表（本人倒序）/详情含 messages/删除；他人会话 → 404；未登录 → 401`
10. `并发 429：QaConcurrency 单测已覆盖（此处补一条：SSE 端点对未持有槽位用户返回 429 JSON——注入已占满的实例）`
11. `提词兜底：fake chat 返回非法 JSON → 启发式兜底且 sync_events 有 kind='qa' 的 extract 审计`
12. `越权：会话存在但不属于当前用户 → 404（不泄露存在性）`

- [x] **Step 3: 跑测试确认失败**

Run: `pnpm vitest run apps/api/src/qa && KB_IT=1 pnpm vitest run apps/api/test/qa.int.spec.ts --no-file-parallelism`
Expected: FAIL——模块不存在 / Cannot POST。

- [x] **Step 4: 实现**

照 Interfaces 与编排顺序实现；qa.module providers 照 search.module 模式（`QaService, QaSessionService, CodegraphQueryClient` + QaConcurrency 值提供）；app.module imports 追加。LLM 装配：`cfg.llm.baseUrl && apiKey && model` 三者齐 → `createLlmClient`，否则 null（判门走 cfg 对象，不裸读 env）。

- [x] **Step 5: 跑测试确认通过 + 回归**

Run: `pnpm vitest run apps/api/src/qa && KB_IT=1 pnpm vitest run apps/api/test/qa.int.spec.ts --no-file-parallelism && pnpm test:unit && pnpm -r build`
Expected: 全绿。

- [x] **Step 6: 勾选并提交**

勾选 tasks.md `2.1`、`2.2`、`2.3`（整条；1.1 的「QA 接入」部分完成，勾选等 T14 冒烟）。

```bash
git add apps/api/src/qa apps/api/src/app.module.ts apps/api/test/qa.int.spec.ts openspec/changes/ai-qa-and-mcp/tasks.md
git commit -m "$(cat <<'EOF'
feat(qa): SSE 问答端点与会话服务（降级三级/并发护栏/缓存回放/引用剥离落库）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 10: web QaView.vue + qa-view-model.ts + qa-wiring 接线 spec

**Files:**
- Create: `apps/web/src/views/QaView.vue`、`apps/web/src/views/qa-view-model.ts`
- Modify: `apps/web/src/api.ts`（追加会话/问答类型与函数）、`apps/web/src/routes.ts`（`/qa`）、`apps/web/src/App.vue`（导航「问答」）
- Test: `apps/web/src/views/qa-view-model.spec.ts`（纯函数单测）、`apps/web/src/qa-wiring.spec.ts`（追加 QaView 断言）、`apps/web/src/routes.spec.ts`（追加）

**Interfaces:**
- Consumes: T1 的 `QaSseEvent`（@kb/shared）、T9 的 REST 契约
- Produces:
  ```ts
  // api.ts 追加
  export type { QaSseEvent, QaCitation, QaDegradedHit } from '@kb/shared';   // web 复用类型（同 CommitImpact 模式）
  export interface QaSessionInfo { id: number; projectId: number; title: string; createdAt: string; updatedAt: string }
  export interface QaMessageInfo { id: number; role: 'user' | 'assistant'; content: string; citations: QaCitation[] | null; cached: boolean; degraded: boolean; createdAt: string }
  export function listQaSessions(projectId: number): Promise<QaSessionInfo[]>
  export function createQaSession(projectId: number): Promise<{ id: number }>
  export function fetchQaSession(id: number): Promise<{ session: QaSessionInfo; messages: QaMessageInfo[] }>
  export function deleteQaSession(id: number): Promise<void>
  /** SSE 问答：原生 fetch（axios 不支持流式读取）——POST + getReader 逐块读 text/event-stream */
  export function askQuestion(projectId: number, body: { sessionId: number; question: string }, onEvent: (e: QaSseEvent) => void, signal?: AbortSignal): Promise<void>

  // qa-view-model.ts（可测逻辑全部出 SFC，仓规）
  /** SSE 流式拆包器：跨 chunk 缓冲，按空行分帧、event:/data: 行解析 → QaSseEvent[]；坏帧跳过不抛 */
  export function createSseParser(): { push(chunk: string): QaSseEvent[] }
  export type QaTurnStatus = 'streaming' | 'done' | 'degraded' | 'cached';
  export interface QaTurnState { answerText: string; citations: QaCitation[]; notices: string[]; stripped: number; status: QaTurnStatus }
  /** 纯函数状态机：逐事件归约出助手回合渲染态 */
  export function createTurn(): QaTurnState
  export function applyEvent(state: QaTurnState, e: QaSseEvent): QaTurnState
  /** 会话标题 = 首问截断（QA_SESSION_TITLE_MAX 由 api 侧截；前端只做展示兜底截断） */
  export function displayTitle(t: string, max = 40): string
  ```
  `QaView.vue` 要点（§8）：左栏项目下拉 + 会话列表（新建/删除/切换）；右栏对话流——用户气泡 / 助手回合（streaming 光标、纯文本 + 引用链接 `router-link :to="c.url"`、cached 徽标、degraded 横幅（hits 列表可点）、stripped 提示）；输入框（Enter 发送、流式期间禁用）。**纯文本渲染，不引入 markdown 渲染器**（§13.5）。

- [x] **Step 1: 写失败单测 `qa-view-model.spec.ts`**

1. `拆包：'event: delta\ndata: {"text":"a"}\n\n' 一帧 → 1 个 delta 事件`
2. `跨 chunk：'event: del' + 'ta\ndata: {...}\n\n' 拼帧正确`
3. `多帧一次 push → 依序 2 个事件；坏帧（无 data 行）跳过`
4. `状态机：meta → delta×2 → citation → done → status='done'、answerText 拼接、citations 收集`
5. `状态机：cached meta → status='cached'；degraded 事件 → status='degraded' 且 hits 暴露`
6. `状态机：notice stripped-sentence → notices 增、stripped 计数；done 带 stripped`
7. `displayTitle：超长截断加省略号`

- [x] **Step 2: 写失败接线断言（qa-wiring.spec.ts 追加 + routes.spec.ts 追加）**

1. `QaView.vue 源码 import { createSseParser, createTurn, applyEvent, displayTitle }（view-model 被消费）`
2. `QaView.vue 源码调用 askQuestion（api 函数被消费）`
3. `QaView.vue 不出现 markdown 渲染器 import（marked/markdown-it 等关键词零命中——§13.5 钉住）`
4. `'/qa' 匹配 QaView`

- [x] **Step 3: 跑测试确认失败**

Run: `pnpm vitest run apps/web`
Expected: FAIL。

- [x] **Step 4: 实现**

按 Produces；SSE 读取用 `fetch('/api/projects/' + id + '/qa', { method:'POST', credentials:'include', headers:{'Content-Type':'application/json'}, body, signal })` + `res.body.getReader()` + TextDecoder 逐块 `parser.push`。

- [x] **Step 5: 构建与测试验收**

Run: `pnpm vitest run apps/web && pnpm --filter @kb/web build`
Expected: 全绿（vue-tsc 组件类型防线）。

- [x] **Step 6: 勾选并提交**

勾选 tasks.md `2.4`。

```bash
git add apps/web/src
git commit -m "$(cat <<'EOF'
feat(web): 问答页流式对话（SSE 拆包状态机 view-model + 引用链接 + 降级/缓存/剥离标注）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 11: apps/mcp 骨架——HTTP 进程 + stateless 传输 + PAT 鉴权 + 限流 + healthz

**Files:**
- Create: `apps/mcp/{package.json,tsconfig.json}`、`apps/mcp/src/{main.ts,http-server.ts,auth.ts,auth.spec.ts,rate-limit.ts,rate-limit.spec.ts,http-server.spec.ts}`
- Modify: 根 `package.json`（scripts 追加 `"dev:mcp": "pnpm --filter @kb/mcp start:dev"`）

**Interfaces:**
- Consumes: T5 的 `verifyPat`/`PatIdentity`；T1 的 `MCP_RATE_LIMIT_PER_MIN_DEFAULT`/`MCP_RATE_BURST`/`MCP_PORT_DEFAULT`
- Produces:
  ```ts
  // auth.ts
  /** 'Bearer kbp_xxx' → 'kbp_xxx'；无/非 Bearer → null */
  export function extractBearer(header: string | undefined): string | null
  /** verifyPat 包装：任何失败 → null（控制器层一律 401 {"error":"invalid_token"}，不区分原因） */
  export async function authenticate(ds: DataSource, header: string | undefined): Promise<PatIdentity | null>

  // rate-limit.ts（进程内令牌桶，按 userId；重启清零为已知边界 §6.2）
  export class TokenBucket {
    constructor(ratePerMin: number, burst: number, now?: () => number)
    /** 取一个令牌：成功 true；超限 false（不等待） */
    take(key: number): boolean
  }

  // http-server.ts（node:http RequestListener；非 Nest）
  export interface McpHttpDeps {
    ds: DataSource;
    /** 工厂：鉴权身份 → 已注册三工具的 McpServer（T12 提供 registerTools；本任务先允许空注册以便骨架测试） */
    makeServer: (identity: PatIdentity) => McpServer;
    limiter: TokenBucket;
  }
  export function createMcpApp(deps: McpHttpDeps): (req, res) => void
  //   POST /mcp：authenticate → null 则 401 {"error":"invalid_token"}；limiter.take(userId) false 则 429；
  //   否则 new StreamableHTTPServerTransport({ sessionIdGenerator: undefined }) + await server.connect(transport)
  //   + transport.handleRequest(req, res, body)（每请求新建，stateless §6.1）；transport/server 用后关闭
  //   GET/DELETE /mcp：405（stateless 单传输不支持会话初始化与通知）
  //   GET /healthz：免鉴权 200 {"ok":true}（compose healthcheck 用）
  //   其余路径 404

  // main.ts：loadPlatformConfig → createDataSource(cfg.pg)（worker 同款）→ new TokenBucket(cfg.mcp.rateLimitPerMin, MCP_RATE_BURST)
  //   → makeServer（T12 接入）→ http.createServer(createMcpApp(...)).listen(cfg.mcp.port)
  ```
  `apps/mcp/package.json`：`name: "@kb/mcp"`；`scripts: { "start:dev": "node --watch src/main.ts", "build": "tsc -p tsconfig.json" }`（node22 可直跑 TS 则用 --watch src/main.ts，否则 tsc -p --watch——以本机 node 22.23 实测为准，构建产物必须 `dist/main.js` 供 compose `command` 使用）；`dependencies`: `"@modelcontextprotocol/sdk": "1.30.0"`（**精确锁**）、`"zod": "^3.24"`、`"@kb/shared"/"@kb/svn-client"/"@kb/codegraph-client"/"@kb/kb-core"/"@kb/db": "workspace:*"`、`typeorm`。

- [x] **Step 1: 建包骨架 + 依赖可达性验证（一次）**

```bash
pnpm install          # .npmrc 代理已在；锁 @modelcontextprotocol/sdk 1.30.0
node -e "require('./node_modules/.pnpm/@modelcontextprotocol+sdk@1.30.0/node_modules/@modelcontextprotocol/sdk/package.json')" 2>/dev/null && echo SDK-OK || pnpm ls @modelcontextprotocol/sdk --filter @kb/mcp
```
Expected: install 成功且 SDK 解析为 1.30.0。若代理失败，按 network-proxy 记忆检查 `192.168.50.32:7890` 代理后重试，不锁版本以外的版本。

- [x] **Step 2: 写失败单测**

`auth.spec.ts`：
1. `extractBearer('Bearer kbp_x') → 'kbp_x'；'bearer x'/undefined/'Basic x' → null`
2. `authenticate：fake ds（verifyPat 替身注入——authenticate 接受可注入 verify 函数或直接测 null 语义：ds 返回无行 → null`（实现允许 `authenticate(verify: (t: string) => Promise<PatIdentity | null>, header)` 的纯形态，main 里绑定 verifyPat——测试注入 fake verify）

`rate-limit.spec.ts`（注入假时钟）：
1. `burst=10：同 userId 前 10 次 take 全 true，第 11 次 false`
2. `不同 userId 互不影响`
3. `假时钟前进 60s → 恢复可取（速率补充）`

`http-server.spec.ts`（node:http 起随机端口 + 原生 fetch；makeServer 返回最小 McpServer）：
1. `POST /mcp 无 Authorization → 401 且响应体恰为 {"error":"invalid_token"}`
2. `POST /mcp 带 fake verify 失败的 token → 同一 401（不区分原因）`
3. `GET /healthz → 200 {"ok":true}（免鉴权）`
4. `限流：limiter 注入 burst=1 → 第 2 个合法请求 429`
5. `GET/DELETE /mcp → 405`

- [x] **Step 3: 跑单测确认失败**

Run: `pnpm vitest run apps/mcp`
Expected: FAIL——模块不存在。

- [x] **Step 4: 实现**

照 Produces；stateless 模式照 SDK 1.30 的 `StreamableHTTPServerTransport`（`sessionIdGenerator: undefined`）。**注意**：SDK import 路径按其 1.30 d.ts 实测（`.../server/streamableHttp.js` 与 `.../server/mcp.js`），以 node_modules 内实际类型为准，不凭记忆写。

- [x] **Step 5: 跑单测确认通过 + 手工起进程冒烟**

Run: `pnpm vitest run apps/mcp && pnpm --filter @kb/mcp build`
```bash
KB_MCP_PORT=3110 node apps/mcp/dist/main.js &   # 前置：pnpm dev:pg；ds 连 dev 库
sleep 1 && curl -s http://127.0.0.1:3110/healthz   # 预期 {"ok":true}
curl -s -X POST http://127.0.0.1:3110/mcp -H 'Content-Type: application/json' -d '{}'   # 预期 401 {"error":"invalid_token"}
kill %1
```
Expected: 全绿 + 两个 curl 断言成立。

- [x] **Step 6: 勾选并提交**

勾选 tasks.md `3.1`（PAT 鉴权/审计占位——审计 detail 在 T12 落，鉴权与限流本任务成立；若审慎可等 T12 一并勾，二选一后在 tasks.md 行尾注明）。

```bash
git add apps/mcp package.json pnpm-lock.yaml
git commit -m "$(cat <<'EOF'
feat(mcp): MCP 独立进程骨架（HTTP streamable stateless + PAT 鉴权 + 令牌桶限流 + healthz）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 12: apps/mcp 三工具——kb_explore / kb_svn_history / kb_projects + 审计

**Files:**
- Create: `apps/mcp/src/tools/{types.ts,kb-explore.ts,kb-svn-history.ts,kb-projects.ts,register.ts}`
- Create: `apps/mcp/test/{mcp-tools.int.spec.ts,mcp-smoke.int.spec.ts 暂缓至 T14}`
- Test: `apps/mcp/test/mcp-tools.int.spec.ts`（集成；真 kb_test 库 + InMemoryTransport）

**Interfaces:**
- Consumes: T5 `resolveProject`/`listProjectMetas`、T3 `Retrieval`/`IndexNotReadyError`/`toHitDto`/`queryCommitsPage`/`svnDiffParsed`/`SvnUnreachableError`、T2 `writeAudit`/`ProjectNotFoundError`、T7 `codegraphNode`/`spawnCliRunner`、`buildBrowseUrl`
- Produces:
  ```ts
  // tools/types.ts
  export interface ToolContext { userId: number }                        // 鉴权身份（每请求新建 server 时注入）
  export interface ToolDeps {
    ds: DataSource; cg: CodegraphQueryClient; svn: SvnClient; cfg: PlatformConfig; run: CliRunner;
    /** 审计闭包：写 sync_events kind='mcp'（§6.4 detail 白名单 {tool, user_id, ms, error?}，不含 token/哈希/明文） */
    audit: (projectId: number, status: 'ok' | 'error', detail: Record<string, unknown>) => Promise<void>;
  }
  export interface ToolOutput { text: string; structuredContent: Record<string, unknown>; isError?: boolean }
  /** absoluteUrl = KB_WEB_BASE_URL + 相对 url（未配置则原样——与通知链接同口径 §6.3） */
  export function absoluteUrl(cfg: PlatformConfig, url: string): string

  // tools/kb-explore.ts（§6.3 契约；symbol/full 走检索面，refs/impact 走 callers/callees/impact）
  export async function kbExplore(deps: ToolDeps, ctx: ToolContext, input: {
    project: string | number; query?: string; mode: 'symbol' | 'full' | 'refs' | 'impact'; symbol?: string; limit?: number;
  }): Promise<ToolOutput>
  //   项目不存在 → isError + 文本「项目不存在，可用项目：产品/项目 清单」（spec 场景）
  //   索引未就绪 → isError + 提示 index_status（不 5xx）
  //   hits 逐条 {name,kind,path,line,url,absoluteUrl?}

  // tools/kb-svn-history.ts
  export async function kbSvnHistory(deps: ToolDeps, ctx: ToolContext, input: {
    project: string | number; action: 'log' | 'diff'; limit?: number; from?: number; to?: number; rev?: number; q?: string;
  }): Promise<ToolOutput>
  //   log：queryCommitsPage 直读 commits 表（**不做** api HistoryService 的滞后补入队——MCP 零写副作用 §6.4）；
  //       输出行含 asOf 提示（queryAsOf）说明数据可能滞后
  //   diff：rev 有值 → rev-1:rev，否则 from:to；svnDiffParsed 走 URL；unified diff 文本超 KB_MCP_DIFF_MAX_CHARS 截断 + 「（已截断）」标注
  //   svn 不可达（SvnUnreachableError）→ isError + 「svn 不可达」文本（不崩进程）

  // tools/kb-projects.ts
  export async function kbProjects(deps: ToolDeps): Promise<ToolOutput>   // listProjectMetas → slug/index_status/lastSyncedRev；**不写审计**（§13.6）

  // tools/register.ts
  /** 注册三工具（server.registerTool，inputSchema 用 zod RawShape）；handler 闭包持 deps + ctx 并写审计 */
  export function registerTools(server: McpServer, deps: ToolDeps, ctx: ToolContext): void
  //   kb_explore/kb_svn_history 每调用 writeAudit kind='mcp'（ok/error）；kb_projects 不写
  ```
  `main.ts` 接线：`makeServer = (identity) => { const s = new McpServer({ name: 'kb', version: '0.1.0' }); registerTools(s, deps, { userId: identity.userId }); return s; }`（每请求新建，鉴权上下文随请求注入——T11 的工厂在此接上）。

- [x] **Step 1: 写失败集成测试 `apps/mcp/test/mcp-tools.int.spec.ts`**

骨架：真 kb_test 库（建产品/项目夹具：`surveillance/it-proj`、index_status='ready'、workdir 指向临时目录含假 `.codegraph/codegraph.db`——FTS 用 node:sqlite 建最小 nodes/nodes_fts 表插 1-2 行）；fake `CodegraphQueryClient`（注入 deps.cg）与 fake `SvnClient`（diff 返回固定 unified diff 文本）。直连方式：`registerTools(new McpServer(...), deps, { userId: 1 })` + `InMemoryTransport.createLinkedPair()` + `new Client(...)` `client.callTool(...)`。

用例：
1. `工具清单：client.listTools() 恰好 3 个（kb_explore/kb_svn_history/kb_projects），名称与描述中文——**无任何写类/管理类工具**（user 权限边界的机制断言，spec「权限等同」场景）`
2. `kb_explore mode=symbol 命中 → structuredContent.hits 含 name/path/line/url（/browse/... 形态）与 absoluteUrl（KB_WEB_BASE_URL 已配时拼接）`
3. `kb_explore project='不存在/xx' → isError 文本含「项目不存在」与可用清单（夹具 slug 出现在文本里）`
4. `kb_explore 项目未就绪（index_status='indexing' 夹具）→ isError 提示就绪状态而非异常断连`
5. `kb_svn_history action=log → 行来自 commits 表（先插 2 行夹具）；输出含 asOf`
6. `kb_svn_history action=diff rev=N → unified diff 文本；构造超长 diff（> 20000 默认）→ 截断标注出现`
7. `kb_svn_history fake svn 抛 SvnUnreachableError → isError「svn 不可达」，进程/连接不断（后续调用仍可用）`
8. `kb_projects → 夹具项目行（slug/indexStatus/lastSyncedRev）`
9. `审计：explore 与 history 各一次调用后 sync_events 新增 kind='mcp' 行（detail 含 tool/user_id/ms，**不含 token/hash 明文**）；kb_projects 调用后**无**新增 mcp 行（§13.6 钉住）`

- [x] **Step 2: 跑集成确认失败**

Run: `KB_IT=1 pnpm vitest run apps/mcp/test/mcp-tools.int.spec.ts --no-file-parallelism`
Expected: FAIL——tools 模块不存在。

- [x] **Step 3: 实现**

照 Produces；zod schema 定义三工具入参（project: z.string().or(z.number())、mode/action 枚举、数值可选钳位 limit ≤50 / log limit ≤100）。`main.ts` 接 makeServer。

- [x] **Step 4: 跑测试确认通过 + 进程冒烟**

Run: `KB_IT=1 pnpm vitest run apps/mcp/test/mcp-tools.int.spec.ts --no-file-parallelism && pnpm vitest run apps/mcp && pnpm -r build`
```bash
# 真 PAT 全链路（dev 库）：先起 api 生成 token（或 int 里已生成的明文），再：
KB_MCP_PORT=3110 node apps/mcp/dist/main.js &
TOKEN=$(curl -s -c /tmp/kbc -X POST http://127.0.0.1:3100/api/auth/login -H 'Content-Type: application/json' -d '{"username":"admin","password":"<dev密码>"}' >/dev/null && curl -s -b /tmp/kbc -X POST http://127.0.0.1:3100/api/me/tokens -H 'Content-Type: application/json' -d '{"name":"smoke"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
curl -s -X POST http://127.0.0.1:3110/mcp -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'    # 预期：返回三工具清单 JSON-RPC
kill %1
```
Expected: 全绿 + tools/list 含三工具（真实 PAT 鉴权闭环）。

- [x] **Step 5: 勾选并提交**

勾选 tasks.md `3.2`（三工具 + 共享 service 层抽取——后者 T2/T3 已交付，此处整条闭合；若 3.1 留待本任务勾则一并勾）。

```bash
git add apps/mcp
git commit -m "$(cat <<'EOF'
feat(mcp): kb_explore/kb_svn_history/kb_projects 三只读工具（双形态输出 + 限截断 + mcp 审计）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 13: compose 接入 mcp + 环境变量白名单追加 + deploy.md 变量表

**Files:**
- Modify: `ops/docker-compose.yml`（appenv 锚追加 QA 三变量；新增 mcp 服务）
- Modify: `docs/kb-platform/deploy.md`（变量表追加 6 个新变量）
- Modify: 根 `.env`（不入库；追加注释块：`KB_MCP_PORT=3110` 等 dev 建议值）

**Interfaces:**
- Consumes: T11 的 `/healthz` 与 `dist/main.js` 产物、T1 的 6 个变量默认值
- Produces: full profile 下四服务（api/worker/web/mcp）；容器内 MCP 恒 3100。

- [x] **Step 1: 修改 compose**

appenv 锚（api 服务 environment 段）追加：
```yaml
      # —— ai-qa-and-mcp：问答与 MCP ——
      KB_QA_CONTEXT_BUDGET: "${KB_QA_CONTEXT_BUDGET:-8192}"
      KB_QA_MAX_CONCURRENT: "${KB_QA_MAX_CONCURRENT:-4}"
      KB_QA_CACHE_TTL_DAYS: "${KB_QA_CACHE_TTL_DAYS:-30}"
```
新增 mcp 服务（worker 之后）：
```yaml
  mcp:
    profiles: ["full"]
    build:
      context: ..
      dockerfile: ops/Dockerfile.node
      args:
        HTTP_PROXY: ${HTTP_PROXY:-}
        HTTPS_PROXY: ${HTTPS_PROXY:-}
    command: ["node", "apps/mcp/dist/main.js"]
    environment:
      <<: *appenv
      KB_MCP_PORT: "3100"                                   # 容器内恒 3100（§6.1）
      KB_MCP_RATE_LIMIT_PER_MIN: "${KB_MCP_RATE_LIMIT_PER_MIN:-30}"
      KB_MCP_DIFF_MAX_CHARS: "${KB_MCP_DIFF_MAX_CHARS:-20000}"
    ports:
      - "${KB_MCP_PORT:-3100}:3100"
    volumes:
      - ../products:/data/products:ro                        # 只读挂载（§6.4 MCP 零写副作用）
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3100/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
      interval: 10s
      timeout: 3s
      retries: 12
```
（api 收到 QA 三变量即可用；worker 经 `*appenv` 一并收到，无害。）

- [x] **Step 2: 校验 compose 语法与插值**

Run: `docker compose --env-file .env -f ops/docker-compose.yml --profile full config --quiet && echo COMPOSE-OK`
Expected: `COMPOSE-OK`（YAML merge 锚与 healthcheck 均合法）。**不要求 up**（构建重、留 T15 之外按需）。

- [x] **Step 3: deploy.md 变量表追加**

在 `docs/kb-platform/deploy.md` 的变量表追加 6 行（变量/默认/作用域/说明）：`KB_QA_CONTEXT_BUDGET`（8192，api，字符）、`KB_QA_MAX_CONCURRENT`（4，api）、`KB_QA_CACHE_TTL_DAYS`（30，api）、`KB_MCP_PORT`（3100，mcp；容器内恒 3100，宿主映射）、`KB_MCP_RATE_LIMIT_PER_MIN`（30，mcp）、`KB_MCP_DIFF_MAX_CHARS`（20000，mcp）；并在「compose 是显式白名单（无 env_file），新变量不追加就收不到」的既有提示下注明本批变量已入白名单。

- [x] **Step 4: 本地 .env 注释块**

根 `.env` 追加（不入库）：`KB_MCP_PORT=3110   # 本地 dev 避开 KB_API_PORT=3100 撞车；compose 容器内恒 3100` 与其余五个变量注释行。

- [x] **Step 5: 勾选并提交**

勾选 tasks.md `3.3`。

```bash
git add ops/docker-compose.yml docs/kb-platform/deploy.md
git commit -m "$(cat <<'EOF'
ops(compose): mcp 服务接入 full profile 与 QA/MCP 环境变量白名单；deploy.md 变量表同步

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 14: 真实端点冒烟（判门统一 loadPlatformConfig）+ 全量回归

**Files:**
- Create: `apps/api/test/qa-smoke.int.spec.ts`、`apps/mcp/test/mcp-smoke.int.spec.ts`

**Interfaces:**
- Consumes: T1–T13 全部产物；dev 库的 FGV100 项目（实查）
- Produces: 真实 LLM 问答冒烟证据 + 真 DB 三工具冒烟证据 + 本 change 机器可验证验收基线。

- [x] **Step 1: 写 `qa-smoke.int.spec.ts`（真 LLM + FGV100 真问题）**

**判门（唯一形态，全局约束——不许裸读 process.env.KB_LLM_*）**：
```ts
const cfg = loadPlatformConfig(process.cwd());
const fgvReady = /* 一次 DB 查询：surveillance/fgv100 存在且 index_status='ready'（不满足则输出可见的 skip 原因） */;
const RUN = process.env.KB_IT === '1' && !!cfg.llm.baseUrl && !!cfg.llm.apiKey && !!cfg.llm.model && fgvReady;
describe.skipIf(!RUN)(...)
```
用例（走真实 QaService——真检索 CLI、真 codegraph node、真 chatStream；只 fake 不需要的东西：无）：
1. `提一个 FGV100 真实问题（如「picStore_DISK 在哪里定义、被谁调用」的中文自然问法）→ done 事件、answerText 非空、citations ≥1 且 url 形如 /browse/surveillance/fgv100/...`（spec「代码定位类问题」场景的真实验证）
2. `同一问再问一次 → meta.cached=true 且无新 LLM 调用（缓存命中，spec 场景）`——若第一次因 LLM 波动未产出可缓存答案，用例允许断言「第二次要么 cached 要么重新回答」，并输出两种证据之一（不硬造确定性）
3. `检索空问题（构造不存在符号的英文词）→ 固定「未找到」文案 + done（三级降级实测；无 error 事件）`

- [x] **Step 2: 写 `mcp-smoke.int.spec.ts`（真 DB + 真 workdir 三工具各一发）**

判门同上（`KB_IT=1` + fgv100 ready）。直连 InMemoryTransport + 真 deps（ds 连 dev 库 kb——**只读操作 + kind='mcp' 审计写入**；跑前记录 sync_events 计数供用例 4 断言）：
1. `kb_projects → 含 surveillance/fgv100 行`
2. `kb_explore project='surveillance/fgv100' mode=symbol query='picStore_DISK' → hits 非空、url 可解析`
3. `kb_svn_history action=log limit=3 → 行数 3、字段齐全`
4. `kb_svn_history action=diff rev=<fgv100 最新 revision> → unified diff 文本非空（svn URL 真连）`
5. `审计：explore/history 后 sync_events 新增 2 行 kind='mcp'`

- [x] **Step 3: 跑冒烟（允许环境性 skip，但 skip 必须输出原因）**

Run: `KB_IT=1 pnpm vitest run apps/api/test/qa-smoke.int.spec.ts apps/mcp/test/mcp-smoke.int.spec.ts --no-file-parallelism`
Expected: 若环境就绪则全绿；任何 skip 必须在输出中可见原因（判门同源杜绝静默跳过）。若 LLM 端点故障，据实记录到 T15 文档（「没看成」与「看过了没问题」分开记录）。

- [x] **Step 4: 全量回归（本 change 机器可验证验收基线）**

```bash
pnpm -r build
pnpm test:unit
KB_IT=1 pnpm test:int
```
Expected: 全部通过。把三行输出（通过数/文件数）原样记入 T15 文档。

- [x] **Step 5: 提交（勾选 1.1——llm-client 复用 + 冒烟验收确认在此闭合）**

```bash
git add apps/api/test/qa-smoke.int.spec.ts apps/mcp/test/mcp-smoke.int.spec.ts openspec/changes/ai-qa-and-mcp/tasks.md
# 勾选 tasks.md 1.1
git commit -m "$(cat <<'EOF'
test: 真实端点冒烟（QA 真 LLM 问答 + MCP 三工具，判门统一 loadPlatformConfig）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 15: Claude Code 实测接入 + E2E 记录 + 三份文档 + tasks.md 全量勾选

**Files:**
- Create: `docs/kb-platform/e2e-ai-qa-and-mcp.md`、`docs/kb-platform/qa-guide.md`、`docs/kb-platform/mcp-access-setup.md`、`docs/kb-platform/pat-management.md`
- Modify: `openspec/changes/ai-qa-and-mcp/tasks.md`（全量勾选）、`CLAUDE.md` 与 `AGENTS.md`（追加「问答与 MCP」速览段，复述 products/ 只读不变）

**Interfaces:**
- Consumes: T1–T14 全部产物；dev 环境（pg/redis/api/web/mcp）。
- Produces: 可复核的 E2E 记录 + 用户/管理员文档 + 全量勾选的 tasks.md。

- [x] **Step 1: 起服务并生成 PAT**

```bash
pnpm dev:pg && pnpm migrate
pnpm dev:api &  pnpm dev:web &
KB_MCP_PORT=3110 node apps/mcp/dist/main.js &
API_URL=http://127.0.0.1:3100 pnpm smoke          # 既有冒烟基线仍绿
# 登录 + 生成 PAT（curl 同 T12 Step 4），token 只在此处记录进 E2E 文档的脱敏形态（前 8 位 + ***）
```

- [x] **Step 2: Claude Code 实测接入（tasks 4.1，spec「Claude Code 查询」场景原文）**

```bash
claude mcp add -t http kb http://127.0.0.1:3110/mcp -H "Authorization: Bearer kbp_..."
```
在新 Claude Code 会话中依次：① 问「FGV100 的 picStore_DISK 在哪、被谁调用」触发 kb_explore；② 追问「这个文件最近的提交历史/这几次改动改了什么」触发 kb_svn_history log/diff；③ 问项目清单触发 kb_projects。记录：工具入参/返回摘要、absoluteUrl 是否可点、错误路径（无效 token 被拒一次作对照）。全程记录进 `e2e-ai-qa-and-mcp.md`（命令 + 输出片段 + 时间）。web `/qa` 页浏览器手测一轮（流式渲染/引用跳转/cached 徽标/degraded 横幅）并记录——浏览器 UI 不做机器验证（仓规），在「已知限制」中声明。

- [x] **Step 3: 写三份文档**

- `qa-guide.md`：问答页使用（会话/多轮/缓存徽标/降级横幅/剥离提示含义）；防幻觉三闸的通俗解释与「漏写标记不判失败」的边界（§5.3）；`KB_QA_*` 配置说明；「未找到」是正常应答。
- `mcp-access-setup.md`：MCP server 部署形态（HTTP streamable stateless、容器内 3100）；`claude mcp add` 接入示例（含 Bearer 头）；三工具入参/输出契约表（§6.3）；限流与 429 语义；「kb_projects 不写审计」「log 直读不补队（asOf 提示）」的已知边界；SDK 锁 1.30.0。
- `pat-management.md`：token 生成（一次性明文）/吊销/last_used_at 语义；安全设计（sha256 入库、401 不泄露存在性、前缀辨认）；与 Web 权限等同（无 admin 工具面）的边界。

- [x] **Step 4: CLAUDE.md / AGENTS.md 速览段 + tasks.md 全量勾选核对**

CLAUDE.md（及 AGENTS.md 同步）在「提交-通知-评审-AI 速览」后追加一段「问答与 MCP 速览」：kb-core 共享层、QA SSE 三闸与降级、MCP 三工具/PAT/限流、6 个新变量、**products/ 只读原则不变（MCP 挂载 :ro）**。
```bash
grep -c '\- \[ \]' openspec/changes/ai-qa-and-mcp/tasks.md    # 预期 0
grep -n '\- \[x\]' openspec/changes/ai-qa-and-mcp/tasks.md    # 预期 11 行
```
逐条对照映射表核对 11 项全部有交付与验证证据（测试输出 / E2E 文档）。有阻塞未完成项保持未勾选并写明原因。

- [x] **Step 5: 提交**

```bash
git add docs/kb-platform CLAUDE.md AGENTS.md openspec/changes/ai-qa-and-mcp/tasks.md
git commit -m "$(cat <<'EOF'
docs+test(e2e): Claude Code 实测接入与 E2E 记录；问答/MCP/token 三份文档；勾选 tasks.md 全量任务

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

## 回滚方案

- 本 change 全部工作在 `feature/20260918/svn-commit-notify-review` 的线性提交区间内。功能回滚：`git revert <T1 首个提交>^..<T15 末次提交>`。
- 新增目录/文件整体消失即可回到 base-ref 状态：`packages/kb-core/**`、`packages/shared/src/qa-events.ts`、`packages/db/src/migrations/1760000000003-AiQaMcp.ts` 与四个实体、`apps/api/src/{qa,tokens}/**`、`apps/web/src/views/{QaView,SettingsView,qa-view-model}.vue/.ts`、`apps/mcp/**`、四份 docs、两个冒烟 spec。
- 搬移源文件（九处）revert 后自动还原为搬移前形态；shim 删除后 api/worker 既有调用点回到直接引用（零调用点改动 ⇒ revert 零残留）。
- **数据库回滚**：`pnpm --filter @kb/db migration:revert` 一次回滚 1760000000003（`down()` 精确逆序）。注意会丢弃 qa_sessions/qa_messages/qa_cache/personal_access_tokens 全部数据（含已发 PAT——回滚后所有 MCP 客户端失联），生产回滚前先备份四表。既有迁移 1760000000000/1/2 一字未动，revert 不影响基座与上一 change 的库结构。
- **products/ 不受影响**：本 change 对工作副本全程只读（codegraph 查询/读 README）；svn log/diff 全走 URL；MCP 容器挂载 `:ro`。无任何 SVN 侧写动作需要撤销。
- **外部副作用**：Claude Code 的 `claude mcp add` 配置在用户工作站侧，回滚后需手工 `claude mcp remove kb`（记入 E2E 文档的回滚章节）。

## 计划自检记录（写计划时已核对）

- **两份 delta spec 覆盖**：
  - `code-qa-rag`：「检索先行问答」（符号+全文+源码片段取回、prompt 约束、定位链接）= T3 检索核 + T7 组装 + T9 编排 + T14 冒烟①；「代码定位类问题」= T14-1；「超出知识库范围不编造」= T8 引用校验 + T9 三级「未找到」（T14-3）；「上下文预算与缓存」（8k 可配、优先级截断、revision 窗口缓存）= T7 assembleQaContext + T8 缓存键 + T9 回放；「预算截断」= T9 int-8；「缓存命中（同一用户连续问同一问题）」= T9 重复短路（§5.5 专门补的字面场景）+ 缓存命中 int-1/3 + T14-2；「LLM 降级（纯检索列表 + 不影响其他功能）」= T9 二级降级（int-5）+ 三级（int-6），「不影响其他功能」由全量回归（T14 Step 4）兜底。
  - `mcp-access`：「MCP 工具面（三类工具、返回与 Web 一致的定位信息）」= T12 三工具（url 同 buildBrowseUrl 收口）；「Claude Code 查询」= T15 Step 2；「项目过滤（项目不存在 + 可用清单）」= T12 int-3；「MCP 鉴权（PAT 用户级生成/吊销、库存只 hash、无效拒绝）」= T5 + T11（401 语义 int）；「权限等同（user 不可触发管理操作——不注册或拒绝）」= T12 int-1 的工具清单机制断言（只注册三只读工具，「权限等同」以不注册达成，§6.3）。
- **Design Doc 覆盖**：§3 搬移清单 = T2（五件）+ T3（检索/历史核）；§4 数据模型 = T4；§5.1 提词 = T7/T9-4；§5.2 检索组装 = T7/T9-5..9；§5.3 引用校验 = T8/T9-10；§5.4 SSE 协议 = T1 事件类型 + T9 控制器；§5.5 缓存 = T8 键 + T9 回放/写入；§5.6 降级与护栏 = T9（含告警去重与 429）；§5.7 多轮会话 = T9 会话服务；§6.1 进程传输 = T11；§6.2 PAT = T5（kb-core）+ T11（鉴权/限流）；§6.3 三工具 = T12；§6.4 审计与零写副作用 = T12（kb_projects 不写审计钉死）+ T13（:ro）；§7 API 面 = T5/T9；§8 前端 = T6/T10；§9 安全语义 = T5（sha256/掩码）+ 全局约束；§10 测试策略 = 各任务单测/int + T14 冒烟 + T15 实测/E2E 映射；§11 配置面 = T1（读入）+ T13（白名单/deploy.md）；§12 风险 = 相应任务内联（锁版本/预算封闭/纯搬移先行/X-Accel-Buffering）；§13 六条偏差全部落位（1.1→T14 勾选语义；buildContext→检索面按实测；stdio→HTTP 单传输；会话持久化→T4/T9；不引入 markdown→T10 接线断言 3；kb_projects 审计边界→T12 int-9）。
- **tasks.md 11 项**全部有映射（见映射表）。
- **类型一致性**：`QaSseEvent`/`QaCitation`（T1 定义于 @kb/shared）贯穿 T8（构造）、T9（写出）、T10（web 消费与 re-export）；`ProjectRow`/`getProjectRowCore`（T2）被 T3（retrieval/history-core）、T5（resolveProject）、T12 消费；`Retrieval`（T3）被 T9（QA 编排）与 T12（kb_explore）共用；`RetrievedSymbol`/`QaHistoryTurn`（T7）贯穿 T8（指纹入参）与 T9；`PatIdentity`（T5）被 T11 鉴权与 T12 ToolContext 衔接（userId）；`ToolDeps`/`ToolOutput`（T12）三工具共用；`writeAudit` 的 kind 扩展（T2）是 T9（'qa'）与 T12（'mcp'）的写入前提。
- **签名一致性**：`createLlmClient`/`chatStream`/`LlmChatRequest` 按 `packages/llm-client/src/client.ts` 实测签名引用；`CodegraphQueryClient.query/callers/callees/impact`、`searchFullText`/`FtsRow`、`createProjectSemaphores`、`SvnClient.diff`、`buildBrowseUrl`、`toProjectRelativePath`、`parseUnifiedDiff` 均按既有源签名引用，未改签名；`writeAudit` 仅扩联合类型（设计 §3 明文）。
- **无占位符**：每个任务给出确切文件路径、关键接口签名、测试用例清单（含断言要点）、验收命令与预期结果；无 TBD/「类似 Task N」/「适当处理」表述。两处需执行者现场确认的点已显式标注：T11 Step 4（SDK 1.30 的实际 import 路径以 node_modules d.ts 为准）、T14 Step 3（LLM 端点波动时的记录口径）。
