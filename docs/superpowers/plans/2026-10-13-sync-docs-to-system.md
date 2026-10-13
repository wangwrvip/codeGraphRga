---
change: sync-docs-to-system
design-doc: docs/superpowers/specs/2026-10-13-sync-docs-to-system-design.md
base-ref: c0f97ba12f1cacdd586a42b1be9e5aa2ada973f0
archived-with: 2026-10-13-sync-docs-to-system
---

# sync-docs-to-system 实施计划（纯文档同步）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `docs/kb-platform` 7 篇 + `CLAUDE.md` + `AGENTS.md` 共 9 个文件的过期声明修正到 2026-10-13 采集的事实基准，并补三个已交付功能（历史页「加入评审/查看评审」两态按钮、「查看 diff」跳 diff 详情页、单文件历史模式 `?path=`）的文档覆盖。

**Architecture:** 纯文档修订，零代码、零测试、零 compose、零迁移。改写规则遵循 Design Doc §1（只删排他、保留 REST 等效口径），新增覆盖遵循 §2 三层落点分工（每功能只在一层写全量，其余层一句＋互链）。验证手段为 grep 断言 + `git diff --stat` 触碰面检查（Design Doc §4），不安排单测/构建。

**Tech Stack:** Markdown 文档；bash grep/git 作为验证工具。

**Spec:** `docs/superpowers/specs/2026-10-13-sync-docs-to-system-design.md`（本计划的一切改写文案以其 §1–§5 为准）；任务边界见 `openspec/changes/sync-docs-to-system/tasks.md`（13 个修改任务 + 2 个验证任务，本计划 Task 1–13 一一对应修改任务、Task 14 对应 5.1+5.2）。

## Global Constraints

- **零代码零测试**：禁止触碰 `apps/`、`packages/`、`ops/` 与任何测试/迁移文件；计划不含单测、构建、vue-tsc 步骤。验证只允许 grep 断言与 `git diff --stat`。
- **产物语言 zh-CN**（`comet state get sync-docs-to-system language` 已确认）。
- **就地改写**：不写「2026-10 更新：」时间戳段落，历史由 git 承担（Design Doc 高层设计决策 1）。
- **不改 `e2e-*.md`**：历史测试记录按当时事实写，一律不动（Design Doc §5 e2e 例外）。
- **不动新鲜文档**：deploy.md、qa-guide.md、mcp-access-setup.md、pat-management.md、project-access-guide.md、logging.md、server-deploy-runbook.md 不在文件面。
- **只改错、只补缺**：不顺带润色、不重组结构、不扩写。
- **事实基准（2026-10-13，全部经代码核实）**：
  - DB **22 张业务表**（21 个 entity 文件 + `project_user_access`，后者仅迁移 `1760000000009-ProjectUserAccess.ts` 建表、无 entity 文件）
  - 迁移 **12 个文件**：`packages/db/src/migrations/` 0000–0010＋0012（**无 0011**）：InitFoundation / ProjectsSlugComposite / CommitNotifyReview / AiQaMcp / SvnMtlsCred / ReviewFiles / CommitDiffs / CommitDiffPath / UserAdmin / ProjectUserAccess / ReviewerConsensus(0010) / AiReviewBatch(0012)
  - **8 条队列**（`packages/shared/src/constants.ts`）：svn-sync、svn-watch、commit-impact、commit-notify、commit-review、ai-review、review-timeout、**commit-diff**
  - worker **7 组处理器**（`apps/worker/src/` 目录）：sync、watch、impact、notify、review、ai、**commitdiff**，全部 concurrency=1
  - `ai_state` 枚举（`AI_STATES`）：`pending / done / partial / unavailable`；web 列表列文案（`ReviewListView.vue:72`）：待初判/初判中/已初判/**部分完成**/不可用/失败
  - 项目详情页（`ProjectDetailView.vue`，`canManage` 门控，admin 与项目管理员可见）**五张管理卡/管理段**：同步与重建索引按钮、**AI 初审**（开关＋引擎）、**可访问用户**（整体替换）、**自动评审**（开关＋评审/升级时限）、**评审人设置**（默认名单＋路由规则）
  - 加入评审两态（`history.service.ts` requestReview）：已有评审 `200 {reviewId, existed:true}` 短路；未有评审 `202 {queued:true}` 投 manual 批次（**跳过 auto_review 开关闸**，关闭自动评审也能手动加入）；单文件历史模式不提供按钮
  - diff 详情页（`CommitDiffView.vue`）：左侧文件树点击选中、右侧 DiffViewer 新旧对比；202 轮询 2s×45 次≈90s；error 行冷却窗内 503 带因、窗口外自动重新入队
- **术语统一（跨任务一致性，禁同义漂移）**：「diff 详情页」「单文件历史模式」「加入评审／查看评审」「AI 初审」卡、「自动评审」卡、「评审人设置」卡、「可访问用户」卡、「按需落库」。
- **每任务一次 commit**，message 用 `docs:` 前缀（与仓库既有 `tweak:`/`chore:` 风格一致）。
- **Comet 阶段约束**：本 change 处于 classic Build 阶段（允许普通实现写入）；执行中被 Hook 拒绝时按拒绝信息恢复 workflow，不得绕过。

---

### Task 1: architecture.md §2.1/§2.2/§3.2/§6 队列口径（tasks.md 1.1）

**Files:**
- Modify: `docs/kb-platform/architecture.md` §2.1 运行拓扑（L37–42）、§2.2 apps/worker 行（L67）、§3.2 链路图（L111–139）、§6 队列与并发（L253–264）

**Interfaces:**
- Produces: 「八条队列」「七组处理器」「commit-diff 队列」「按需落库」表述，Task 2/3/14 的 grep 断言依赖这些精确用词。

- [x] **Step 1: 修订 §2.1 拓扑图数字与处理器列表**

原图三处（L37、L39、L42）：

```
     ▼               ▼                             │ 投递 job（7 条队列）
 PostgreSQL        Redis（BullMQ 专职）             ▼
 dev 127.0.0.1:5433 └────────── apps/worker（六组处理器，全部 concurrency=1）
 库名 kb                       sync → 同步管线（update→index→commits upsert）
                              watch → 提交轮询（游标＝projects.last_synced_rev）
                              impact / notify / review / ai
```

改为（7 条→8 条、六组→七组、处理器行补 commitdiff）：

```
     ▼               ▼                             │ 投递 job（8 条队列）
 PostgreSQL        Redis（BullMQ 专职）             ▼
 dev 127.0.0.1:5433 └────────── apps/worker（七组处理器，全部 concurrency=1）
 库名 kb                       sync → 同步管线（update→index→commits upsert）
                              watch → 提交轮询（游标＝projects.last_synced_rev）
                              impact / notify / review / ai / commitdiff
```

- [x] **Step 2: 修订 §2.2 apps/worker 职责行（处理器清单同步——该行「watch/impact/notify/review/ai 处理器」隐含旧六组口径，属同一过期事实）**

原文（L67）：

```markdown
| `apps/worker` | BullMQ 消费者：svn-sync 同步管线 + watch/impact/notify/review/ai 处理器（全部 concurrency=1） |
```

改为：

```markdown
| `apps/worker` | BullMQ 消费者：svn-sync 同步管线 + watch/impact/notify/review/ai/commitdiff 处理器（七组，全部 concurrency=1） |
```

- [x] **Step 3: §3.2 链路图——ai-review 块补分批一句，图末补历史 diff 按需落库支路**

ai-review 块原文（L135–138）：

```
           ai-review：llm-rag（默认）/ claude-headless（可选）；
               Findings 落 review_comments(source='ai')；
               ai_state 与 status 相互独立——AI 无状态变更权；
               引擎失败 → ai_state='unavailable'，评审照常流转
```

改为（末行补分号与新两行）：

```
           ai-review：llm-rag（默认）/ claude-headless（可选）；
               Findings 落 review_comments(source='ai')；
               ai_state 与 status 相互独立——AI 无状态变更权；
               引擎失败 → ai_state='unavailable'，评审照常流转；
               摊平 diff 超单批阈值（KB_AI_DIFF_BUDGET）→ 分批评审逐批合并，
               部分批次失败 → ai_state='partial'（成功批意见保留＋批次摘要）
```

紧接 ai-review 块之后、代码块收尾 ``` 之前，插入并行支路：

```
           （并行支路）历史页「查看 diff / 对比」：api 未命中 commit_diffs
               即投 commit-diff 队列并回 202，worker 拉 svn diff 按需落库，
               前端轮询至落库完成；拉取失败行带冷却窗（503 带因、窗口外自动重试）
```

- [x] **Step 4: §6 队列口径**

原文（L253–254）：

```markdown
BullMQ 七条队列（`packages/shared/src/constants.ts`），**全部 concurrency=1**（串行化理由见各
worker 服务的代码注释——同项目 svn 互抢带宽、codegraph 进程互抢索引库、批次内互抢唯一约束等）：
```

改为：

```markdown
BullMQ 八条队列（`packages/shared/src/constants.ts`），**全部 concurrency=1**（串行化理由见各
worker 服务的代码注释——同项目 svn 互抢带宽、codegraph 进程互抢索引库、批次内互抢唯一约束等）：
```

§6 队列表在 `ai-review` 行（L264）之后追加一行：

```markdown
| `commit-diff` | 历史 diff/对比按需落库（`commit_diffs`；未命中入队回 202、前端轮询；error 行冷却窗） | api（历史页请求）→ worker commitdiff |
```

- [x] **Step 5: grep 验证**

```bash
grep -n "八条队列\|七组处理器\|ai / commitdiff\|commit-diff" docs/kb-platform/architecture.md
# 期望：§2.1/§2.2/§3.2/§6 各有命中
grep -n "七条队列\|六组处理器" docs/kb-platform/architecture.md
# 期望：零命中（grep 退出码 1）
```

- [x] **Step 6: Commit**

```bash
git add docs/kb-platform/architecture.md
git commit -m "docs: architecture 队列口径 7→8、处理器 6→7 组并补 commit-diff 支路"
```

---

### Task 2: architecture.md §2.2 packages/db 行（tasks.md 1.2）

**Files:**
- Modify: `docs/kb-platform/architecture.md` §2.2 表 `packages/db` 行（L71）

**Interfaces:**
- Produces: 「22 表」「12 个 migration」数字，Task 14 断言 1 依赖。

- [x] **Step 1: 修订 packages/db 行**

原文（L71）：

```markdown
| `packages/db` | TypeORM 实体（17 表）与迁移（4 个 migration），api/worker/mcp 三方共用 |
```

改为：

```markdown
| `packages/db` | TypeORM 实体（22 表）与迁移（12 个 migration），api/worker/mcp 三方共用 |
```

- [x] **Step 2: grep 验证**

```bash
grep -n "22 表）与迁移（12 个 migration" docs/kb-platform/architecture.md   # 期望 1 处命中
grep -n "17 表\|4 个 migration" docs/kb-platform/architecture.md            # 期望零命中
```

- [x] **Step 3: Commit**

```bash
git add docs/kb-platform/architecture.md
git commit -m "docs: architecture packages/db 行对齐 22 表/12 迁移"
```

---

### Task 3: architecture.md §4 数据模型补 5 表与 ai partial/ai_batch（tasks.md 1.3）

**Files:**
- Modify: `docs/kb-platform/architecture.md` §4（标题 L188、表 L190–208、迁移清单 L210–212）

**Interfaces:**
- Consumes: Task 1/2 已改的数字口径。
- Produces: 5 张新表行与 `partial` 枚举，Task 14 断言 1/2 依赖。

- [x] **Step 1: 标题 17→22（project_user_access 仅存在于迁移，括注同步修正）**

原文（L188）：

```markdown
## 4. 数据模型（17 表，表名以 packages/db 实体为准）
```

改为：

```markdown
## 4. 数据模型（22 表，表名以 packages/db 实体与迁移为准）
```

- [x] **Step 2: 表内新增 5 行＋修订 reviews 行**

(a) `products` 行（L195）之后、`sync_events` 行（L197）之前，插入（产品与项目域）：

```markdown
| | `project_user_access` | 项目访问白名单（(project_id,user_id) 唯一，PUT 整体替换）；名单内用户＝项目管理员；移除用户级联删其对该项目的订阅 |
```

(b) `commits` 行（L198）之后插入（同步与审计域）：

```markdown
| | `commit_diffs` | 历史页 diff/对比按需落库（(project,kind,from,to) 唯一）；api 只读、worker 经 `commit-diff` 队列拉取；未命中 202 前端轮询；error 行带冷却窗 |
```

(c) `reviews` 行（L203）原文：

```markdown
| 评审 | `reviews` | (project_id,revision) 唯一；status（pending→reviewing→approved/rejected）与 ai_state（pending/done/unavailable）**相互独立** |
```

改为：

```markdown
| 评审 | `reviews` | (project_id,revision) 唯一；status（pending→reviewing→approved/rejected）与 ai_state（pending/done/partial/unavailable）**相互独立**；ai_batch jsonb＝分批评审批次摘要、ai_error＝失败原因（页面不展示，排障查库） |
```

(d) `review_routes` 行（L205）之后插入三行（评审域）：

```markdown
| | `review_files` | 评审×文件一行（(review_id,path) 唯一）；hunks jsonb、path 项目相对；is_truncated/skipped 标注截尾与超预算跳过 |
| | `review_verdicts` | (review,user) 唯一；approved/rejected 个人结论（一人一票，多票共识聚合） |
| | `reviewer_subscription_links` | 评审人自动订阅「系统代建」映射（source=list/route）；owns_subscription 决定移出名单/路由时是否连订阅一起删 |
```

- [x] **Step 3: 迁移清单更新为 12 个**

原文（L210–212）：

```markdown
迁移 4 个文件：`1760000000000-InitFoundation` → `…0001-ProjectsSlugComposite` →
`…0002-CommitNotifyReview` → `…0003-AiQaMcp`；生产建表一律走迁移，
`KB_DB_SYNCHRONIZE` 仅 dev 首启逃生门（生产强制 false）。
```

改为（文件名逐个与 `packages/db/src/migrations/` 一致）：

```markdown
迁移 12 个文件（0000–0010＋0012，**无 0011**）：`1760000000000-InitFoundation` →
`…0001-ProjectsSlugComposite` → `…0002-CommitNotifyReview` → `…0003-AiQaMcp` →
`…0004-SvnMtlsCred` → `…0005-ReviewFiles` → `…0006-CommitDiffs` → `…0007-CommitDiffPath` →
`…0008-UserAdmin` → `…0009-ProjectUserAccess` → `…0010-ReviewerConsensus` →
`…0012-AiReviewBatch`；生产建表一律走迁移，
`KB_DB_SYNCHRONIZE` 仅 dev 首启逃生门（生产强制 false）。
```

- [x] **Step 4: grep 验证**

```bash
grep -n "project_user_access\|commit_diffs\|review_files\|review_verdicts\|reviewer_subscription_links" docs/kb-platform/architecture.md
# 期望：5 表各至少 1 处（表行）＋commit_diffs 另见 §3.2/§6
grep -n "ai_state（pending/done/partial/unavailable）\|ai_batch" docs/kb-platform/architecture.md   # 期望命中
grep -n "迁移 12 个文件" docs/kb-platform/architecture.md                                            # 期望 1 处
grep -n "迁移 4 个文件" docs/kb-platform/architecture.md                                             # 期望零命中
```

- [x] **Step 5: Commit**

```bash
git add docs/kb-platform/architecture.md
git commit -m "docs: architecture §4 补 5 表行、ai_state 含 partial 与 ai_batch、迁移清单 12 个"
```

---

### Task 4: user-guide.md §3.4/§3.5 卡片口径与 REST-only 收敛（tasks.md 2.1）

**Files:**
- Modify: `docs/kb-platform/user-guide.md` §3.4（L80）、§3.5（L90、L92）、§3.7（L115）

**Interfaces:**
- Consumes: 五张管理卡名称（Global Constraints 术语表）。
- Produces: 「仍 REST-only 四项」口径，Task 6/7/14 互证依赖。

- [x] **Step 1: §3.4 autoReview 入口改卡片**

原文（L80）：

```markdown
- 项目开启 `autoReview`（admin REST）后，每笔新提交**自动建评审**——一次提交最多一笔（数据库唯一约束保证），并按路由规则指派评审人；路由不命中时回落项目默认评审人。
```

改为：

```markdown
- 项目开启 `autoReview`（项目详情「自动评审」卡片，或 `PATCH /admin/projects/:id`——卡片与 REST 等效，同一后端）后，每笔新提交**自动建评审**——一次提交最多一笔（数据库唯一约束保证），并按路由规则指派评审人；路由不命中时回落项目默认评审人。
```

- [x] **Step 2: §3.5 AI 开关/引擎入口改卡片，ai_state 补 partial**

L90 原文：

```markdown
- 项目级开关 + 引擎选择（admin REST）：`llm-rag` 为**默认引擎**（内网 OpenAI 兼容端点做单轮 RAG）；`claude-headless` 可选（委托本机 claude CLI 自行查码，目前仅冒烟、不作验收依据）。
```

改为：

```markdown
- 项目级开关 + 引擎选择（项目详情「AI 初审」卡片，或 `PATCH /admin/projects/:id`——卡片与 REST 等效）：`llm-rag` 为**默认引擎**（内网 OpenAI 兼容端点做单轮 RAG）；`claude-headless` 可选（委托本机 claude CLI 自行查码，目前仅冒烟、不作验收依据）。
```

L92 原文：

```markdown
- 评审行的 `ai_state` 要会读：`done`＝跑完了（意见为空＝看过且没问题）；`unavailable`＝**没看成**（未配置/引擎故障/失败）；`pending`＝尚未开始。
```

改为：

```markdown
- 评审行的 `ai_state` 要会读：`done`＝跑完了（意见为空＝看过且没问题）；`partial`＝**部分完成**（分批评审有批次失败，成功批次意见已照常挂出）；`unavailable`＝**没看成**（未配置/引擎故障/失败）；`pending`＝尚未开始。
```

- [x] **Step 3: §3.7 REST-only 清单收敛为四项仍真者**

原文（L115）：

```markdown
- 项目级设置（渠道凭据、AI 引擎、静默时段、watch 间隔、hook token 等）统一走 `PATCH /admin/projects/:id` 等 admin REST——**这些配置目前都没有管理端 UI**，需带管理员会话用 HTTP 客户端操作（例外：默认评审名单与评审路由已在项目详情「评审人设置」卡片开放，见 3.4）。
```

改为：

```markdown
- 项目级配置入口两分：**已有管理端 UI**（项目详情 `/projects/:id` 管理卡，与 REST 等效、同一后端）——自动评审开关与评审/升级时限（「自动评审」卡）、默认评审人与评审路由（「评审人设置」卡）、AI 初审开关与引擎（「AI 初审」卡）、可访问用户（「可访问用户」卡）；**仍 REST-only**——渠道凭据（`PUT /admin/projects/:id/channels/:kind`）、静默时段、watch 间隔、hook token（后三类走 `PATCH /admin/projects/:id`），需带管理员会话用 HTTP 客户端操作。
```

- [x] **Step 4: grep 验证**

```bash
grep -n "「自动评审」卡片\|「AI 初审」卡片\|仍 REST-only\|partial" docs/kb-platform/user-guide.md   # 期望各命中
grep -n "这些配置目前都没有管理端 UI\|（admin REST）" docs/kb-platform/user-guide.md                # 期望零命中
```

- [x] **Step 5: Commit**

```bash
git add docs/kb-platform/user-guide.md
git commit -m "docs: user-guide 管理卡口径、ai_state 补 partial、REST-only 清单收敛四项"
```

---

### Task 5: software-manual.md §6.7/§6.8 前置口径与「部分完成」（tasks.md 2.2）

**Files:**
- Modify: `docs/kb-platform/software-manual.md` §6.7 前置条件（L236）、§6.8 前置条件（L252）与操作步骤 1（L256）

**Interfaces:**
- Consumes: 五张管理卡名称；`ReviewListView.vue:72` 的列文案顺序。

- [x] **Step 1: §6.7 前置条件改卡片入口**

原文（L236）：

```markdown
**前置条件**：管理员已开启项目 `autoReview` 并配置评审路由或默认评审人（`autoReview` 仅 API；评审路由与默认名单也可在项目详情「评审人设置」卡片维护，见 [`review-workflow-guide.md`](./review-workflow-guide.md)）。
```

改为：

```markdown
**前置条件**：管理员已开启项目 `autoReview` 并配置评审路由或默认评审人——在项目详情页「自动评审」卡片（开关＋评审/升级时限）与「评审人设置」卡片（默认名单＋路由规则）维护即可，REST 形态为 `PATCH /admin/projects/:id` 与 `PUT /admin/projects/:id/review-routes`（卡片与 REST 等效，同一后端），见 [`review-workflow-guide.md`](./review-workflow-guide.md)。
```

- [x] **Step 2: §6.8 前置条件改卡片入口**

原文（L252）：

```markdown
**前置条件**：管理员已开启 AI 初审并配置引擎（仅 API，见 [`ai-engine-setup.md`](./ai-engine-setup.md)）。
```

改为：

```markdown
**前置条件**：管理员已开启 AI 初审并配置引擎（项目详情「AI 初审」卡片，或 `PATCH /admin/projects/:id`——两者等效，见 [`ai-engine-setup.md`](./ai-engine-setup.md)）。
```

- [x] **Step 3: §6.8 AI 状态列补「部分完成」**

原文（L256）：

```markdown
1. 在评审列表页看「AI 状态」列：待初判／初判中／已初判／不可用／失败。
```

改为：

```markdown
1. 在评审列表页看「AI 状态」列：待初判／初判中／已初判／部分完成／不可用／失败。
```

- [x] **Step 4: grep 验证**

```bash
grep -n "部分完成" docs/kb-platform/software-manual.md                       # 期望 §6.8 命中
grep -n "autoReview\` 仅 API\|并配置引擎（仅 API" docs/kb-platform/software-manual.md  # 期望零命中（精确匹配被删的两处；§6.6 渠道语境的「仅 API」为真，保留不判失败）
grep -n "「自动评审」卡片\|「AI 初审」卡片" docs/kb-platform/software-manual.md # 期望 §6.7/§6.8 各命中
```

- [x] **Step 5: Commit**

```bash
git add docs/kb-platform/software-manual.md
git commit -m "docs: software-manual §6.7/6.8 前置改项目详情卡片入口、AI 状态列补部分完成"
```

---

### Task 6: ai-engine-setup.md §一 UI 入口口径（tasks.md 2.3）

**Files:**
- Modify: `docs/kb-platform/ai-engine-setup.md` §一「引擎选择是项目级配置」列表第 3 项（L35）

**Interfaces:**
- Consumes: Task 4 的「仍 REST-only 仅渠道」口径（互证）。
- Produces: 「没有 UI 配置入口」清零（Task 14 断言 1）。

- [x] **Step 1: 改写 UI 入口声明**

原文（L35）：

```markdown
- 项目**没有 UI 配置入口**（同渠道配置与路由规则），只能用 REST。
```

改为：

```markdown
- 配置入口：项目详情「AI 初审」卡片（开关＋引擎选择，admin 与项目管理员可用），与上方 REST 等效（同一后端）；评审路由在项目详情「评审人设置」卡片维护；渠道配置仍 **REST-only**（见 [`notify-channels-setup.md`](./notify-channels-setup.md)）。
```

（§一的 `PATCH /admin/projects/:id` 代码块与 §八自检清单第 2 条保留不动——REST 形态本身仍真，按 Design Doc §1.1 只删排他、不删 REST。）

- [x] **Step 2: grep 验证**

```bash
grep -n "没有 UI 配置入口" docs/kb-platform/ai-engine-setup.md   # 期望零命中
grep -n "「AI 初审」卡片" docs/kb-platform/ai-engine-setup.md     # 期望命中
```

- [x] **Step 3: Commit**

```bash
git add docs/kb-platform/ai-engine-setup.md
git commit -m "docs: ai-engine-setup §一 AI 初审卡有 UI、渠道配置仍 REST-only"
```

---

### Task 7: notify-channels-setup.md §二 页面列举与仅邮箱口径（tasks.md 2.4）

**Files:**
- Modify: `docs/kb-platform/notify-channels-setup.md` §二 开头段（L29–33）

**Interfaces:**
- Consumes: Task 4/6 的「渠道仍 REST-only」口径（三文档互证）。
- 注：§二 标题「目前是 REST，没有管理端页面」**保留**——对渠道配置而言该声明为真（Design Doc §5 语境判定）。

- [x] **Step 1: 更新 web 页面列举**

原文（L31–33）：

```markdown
本 change 交付了渠道配置的完整 REST 面，但**没有交付管理端 UI**（web 端只有评审页、订阅设置页、
通知中心与项目列表/详情）。因此下面的操作目前用 `curl`（或任意 HTTP 客户端）完成，
**必须带管理员会话 cookie**（整类 `@Roles('admin')`）。
```

改为：

```markdown
渠道配置至今**没有管理端 UI**（web 端已有项目列表/详情、检索/浏览/历史、问答、评审、
订阅设置、通知中心与个人设置等页面，均不含渠道凭据配置）。因此下面的操作目前用 `curl`
（或任意 HTTP 客户端）完成，**必须带管理员会话 cookie**（整类 `@Roles('admin')`）。
```

- [x] **Step 2: 补「投递地址仅邮箱」口径**

紧接上段之后新增一段：

```markdown
另：用户侧的**投递地址**在「订阅设置」页（`/settings/subscriptions`）自助填写，**当前仅提供
邮箱输入**（企微/钉钉渠道暂屏蔽、后端实现保留，恢复启用后输入框重新可见）——那属于第一节
第二层的用户地址，与本节的渠道凭据是两张表、两个接口。
```

- [x] **Step 3: grep 验证**

```bash
grep -n "仅提供邮箱输入\|订阅设置」页" docs/kb-platform/notify-channels-setup.md   # 期望命中
grep -n "web 端只有评审页" docs/kb-platform/notify-channels-setup.md               # 期望零命中
```

- [x] **Step 4: Commit**

```bash
git add docs/kb-platform/notify-channels-setup.md
git commit -m "docs: notify-channels-setup §二 页面列举更新并补订阅页仅邮箱口径"
```

---

### Task 8: review-workflow-guide.md §2.1/§5.1 自动评审卡入口（tasks.md 2.5）

**Files:**
- Modify: `docs/kb-platform/review-workflow-guide.md` §2.1（L37–39）、§5.1 配置入口（L241）

**Interfaces:**
- Consumes: 五张管理卡名称（「自动评审」卡含开关＋评审/升级时限）。

- [x] **Step 1: §2.1 开关入口补卡片**

原文（L37–39）：

```markdown
项目级开关 `autoReview`（`projects.auto_review`，默认 `false`），入口：
`PATCH /admin/projects/:id { "autoReview": true }`。
```

改为：

```markdown
项目级开关 `autoReview`（`projects.auto_review`，默认 `false`），入口：项目详情
「自动评审」卡片（触发开关＋评审/升级时限，admin 与项目管理员可用，管理端入口见 2.4）
或 `PATCH /admin/projects/:id { "autoReview": true }`——卡片与 REST 等效，同一后端。
```

- [x] **Step 2: §5.1 时限配置入口补卡片**

原文（L241）：

```markdown
配置入口：`PATCH /admin/projects/:id { "reviewTimeoutHours": 24, "reviewEscalateHours": 24 }`。
```

改为：

```markdown
配置入口：项目详情「自动评审」卡片（评审/升级时限），或 `PATCH /admin/projects/:id { "reviewTimeoutHours": 24, "reviewEscalateHours": 24 }`（两者等效，同一后端）。
```

- [x] **Step 3: grep 验证**

```bash
grep -n "「自动评审」卡片" docs/kb-platform/review-workflow-guide.md   # 期望 §2.1 与 §5.1 各 1 处
```

- [x] **Step 4: Commit**

```bash
git add docs/kb-platform/review-workflow-guide.md
git commit -m "docs: review-workflow-guide §2.1/§5.1 开关与时限入口补自动评审卡"
```

---

### Task 9: software-manual.md §6.4 diff 详情页/加入评审/单文件历史（tasks.md 3.1）

**Files:**
- Modify: `docs/kb-platform/software-manual.md` §6.4 操作步骤（L188–194）、预期结果（L195）、注意事项（L197）

**Interfaces:**
- Consumes: Global Constraints 事实基准（diff 详情页 202 轮询/error 冷却窗、加入评审两态、单文件 `?path=`）。
- Produces: 「diff 详情页」「加入评审」「单文件历史」操作层全量描述；Task 10/11 写用户层/语义层时一句＋互链，不复制。

- [x] **Step 1: 操作步骤 3–4 改写，新增 5–6**

原文（L188–194）：

```markdown
**操作步骤**：

1. 浏览器访问 `/history/<产品slug>/<项目slug>`（该页无导航入口，直接输 URL 或用分享链接）。
2. 顶部过滤栏填作者、日期区间或提交说明关键字，点「查询」。
3. 行右侧点「查看 diff」展开该 revision 的并排差异；再点「收起 diff」关闭。
4. 需要区间对比时，在「对比」区填两个 revision（起始→结束），点「对比」。
```

改为：

```markdown
**操作步骤**：

1. 浏览器访问 `/history/<产品slug>/<项目slug>`（该页无导航入口，直接输 URL 或用分享链接）。
2. 顶部过滤栏填作者、日期区间或提交说明关键字，点「查询」。
3. 行右侧点「查看 diff」进入该 revision 的 **diff 详情页**（`/diff/<产品slug>/<项目slug>?rev=<revision>`）：左侧文件树列出改动文件，点文件行在右侧查看该文件的新旧并排差异；「返回」回到历史页时保留原过滤条件。
4. 需要区间对比时，在「对比」区填两个 revision（起始→结束），点「对比」，同样进入 diff 详情页查看区间累积差异。
5. **单文件历史**：在浏览页打开某文件后点右上「History」按钮，跳到历史页并只显示该文件的提交（地址带 `?path=<项目相对路径>`，列表顶部路径标签可点 × 清除，回到全项目历史）。
6. **加入评审**：整工程历史模式下，行右侧的评审按钮两态——该 revision 尚无评审时为「加入评审」（点击把这笔提交挂进评审流程，稍候评审建好后按钮变为「查看评审」）；已有评审时为「查看评审」链接，直达评审详情页。项目是否开启自动评审不影响手动加入；单文件历史模式不提供该按钮。
```

- [x] **Step 2: 预期结果与注意事项同步**

原文（L195）：

```markdown
**预期结果**：列表按 revision 倒序分页（每页 50 条）；diff 中新增／删除行着色区分，多文件默认展开第一个。
```

改为：

```markdown
**预期结果**：列表按 revision 倒序分页（每页 50 条）；diff 详情页新增／删除行着色区分；diff 数据按需落库，首次打开某修订若尚未拉取，页面显示「正在从 SVN 拉取 diff」并自动轮询（通常几秒到几十秒）。
```

原文（L197）：

```markdown
**注意事项**：列表顶部的「数据截止于 …」表示缓存新鲜度；出现「正在回源同步」提示条时页面每 5 秒自动刷新直至追上。SVN 不可达时**列表照常、仅 diff／对比返回 503** 并给出重试入口。详见 [`user-guide-search-browse.md`](./user-guide-search-browse.md)。
```

改为：

```markdown
**注意事项**：列表顶部的「数据截止于 …」表示缓存新鲜度；出现「正在回源同步」提示条时页面每 5 秒自动刷新直至追上。SVN 不可达时**列表照常**，diff 详情页显示拉取失败原因与「重试」入口（失败行带冷却窗，窗口外自动重试）。评审语义见 [`review-workflow-guide.md`](./review-workflow-guide.md)；详见 [`user-guide-search-browse.md`](./user-guide-search-browse.md)。
```

- [x] **Step 3: grep 验证**

```bash
grep -n "diff 详情页\|加入评审\|单文件历史" docs/kb-platform/software-manual.md   # 期望 §6.4 命中
grep -n "收起 diff\|默认展开第一个\|LRU" docs/kb-platform/software-manual.md      # 期望零命中（旧行内展开描述清除）
```

- [x] **Step 4: Commit**

```bash
git add docs/kb-platform/software-manual.md
git commit -m "docs: software-manual §6.4 改 diff 详情页并补加入评审/单文件历史步骤"
```

---

### Task 10: user-guide-search-browse.md §二/§三 用户视角覆盖（tasks.md 3.2）

**Files:**
- Modify: `docs/kb-platform/user-guide-search-browse.md` §二（L58–61 后插入）、§三 列表与过滤（L90–95）、查看单次提交的 diff（L109–116）、两版本对比（L117–119）、SVN 不可达（L122–127）
- Modify: `docs/kb-platform/user-guide.md` §3.1 速览行（L52）——「展开单提交 side-by-side diff」描述的是已下线的行内展开行为，与本任务确立的 diff 详情页行为矛盾，属同一过期事实，顺带就地修正一个短语。

**Interfaces:**
- Consumes: Task 9 已确立的操作层术语（「diff 详情页」）。
- Produces: 用户层描述；「加入评审」一句＋链到 review-workflow-guide（不展开语义）。

- [x] **Step 0: user-guide.md §3.1 速览行短语修正**

原文（L52）：

```markdown
- 历史页按 revision 倒序展示提交，可按作者/时间段/关键字过滤、展开单提交 side-by-side diff、做两版本对比；数据来自缓存表，页面标注「数据截止」并会在滞后时自动回源同步。
```

改为：

```markdown
- 历史页按 revision 倒序展示提交，可按作者/时间段/关键字过滤、点「查看 diff」进 diff 详情页、做两版本对比；数据来自缓存表，页面标注「数据截止」并会在滞后时自动回源同步。
```

- [x] **Step 1: §二「打开文件」之后插入单文件历史小节**

在 `### 打开文件` 小节（L57–60）之后、`### 行定位与链接分享` 之前插入：

```markdown
### 单文件历史（History 按钮）

文件打开后右上角有「History」按钮：点击跳到历史页并带上 `?path=<项目相对路径>` 过滤，
只列出这个文件的提交（服务端按 changed_files 后缀反查）。列表顶部的路径标签可点 × 清除，
回到全项目历史。
```

- [x] **Step 2: §三 列表与过滤补单文件模式行**

在「**分页**：每页 50 条（服务端上限 100）」之后追加一行：

```markdown
- **单文件模式**：从浏览页「History」按钮进入时地址带 `?path=<项目相对路径>`，只列该文件的提交；列表顶部路径标签可清除，回到全项目历史
```

- [x] **Step 3: 替换「查看单次提交的 diff」为详情页行为（删 LRU 缓存句）**

原文（L109–116）：

```markdown
### 查看单次提交的 diff

每行右侧「查看 diff」展开该 revision 的改动，**side-by-side** 并排展示，新增/删除行着色区分：

- 多个文件时**默认只展开第一个**，其余折叠，点文件标题行可展开/收起
- 单文件超过 2000 行时截断，并提供「展开」继续查看完整内容
- 同一个 revision 重复打开会走缓存，第二次打开明显更快（LRU 50 条 × 60 秒）
```

改为：

```markdown
### 查看单次提交的 diff

每行右侧「查看 diff」进入 **diff 详情页**（`/diff/<产品>/<项目>?rev=<revision>`）：
左侧是本次改动的**文件树**，点文件行在右侧查看该文件的新旧 **side-by-side** 并排对比，
新增/删除行着色区分；「返回」回到历史页时保留原过滤条件。

- diff 数据**按需落库**：首次打开某修订若尚未拉取，页面提示「正在从 SVN 拉取 diff」
  并自动轮询（服务端回 202，由同步 worker 代拉落库，通常几秒到几十秒）
- 单文件超过 2000 行时截断，并提供「展开」继续查看完整内容
```

- [x] **Step 4: 两版本对比改详情页入口**

原文（L119）：

```markdown
过滤栏右侧填入两个 revision（`起始 → 结束`）点「对比」，得到该区间内的**累积 diff**。
起始必须小于结束，否则报 400。
```

改为：

```markdown
过滤栏右侧填入两个 revision（`起始 → 结束`）点「对比」，进入 diff 详情页查看该区间内的
**累积 diff**。起始必须小于结束，否则报 400。
```

- [x] **Step 5: 新增「加入评审 / 查看评审」小节**

在「### 两版本对比」小节之后插入：

```markdown
### 加入评审 / 查看评审

整工程历史模式下，每行右侧还有一个评审按钮，两态：

- 该 revision **尚无评审** → 「加入评审」：把这笔提交手动挂进评审流程，与自动建评审
  **同款**（路由指派、超时提醒、AI 初审都照常）；提交后稍候片刻评审建好，
  按钮即变为「查看评审」。
- 该 revision **已有评审** → 「查看评审」链接，直达评审详情页。

项目关闭自动评审**不影响**手动加入；**单文件历史模式（`?path=`）不提供**该按钮。
语义与边界详见 [`review-workflow-guide.md`](./review-workflow-guide.md)。
```

- [x] **Step 6: SVN 不可达小节更新 diff 行为**

原文（L127）：

```markdown
- **查看 diff / 两版本对比**返回「svn 不可达」的友好错误（503）与重试入口，不会白屏或报栈
```

改为：

```markdown
- **查看 diff / 两版本对比**：diff 详情页显示拉取失败原因与「重试」按钮（worker 代拉失败回 503，失败行带冷却窗、窗口外自动重试），不会白屏或报栈
```

- [x] **Step 7: grep 验证**

```bash
grep -n "diff 详情页\|加入评审\|单文件\|History 按钮" docs/kb-platform/user-guide-search-browse.md  # 期望各命中
grep -n "LRU\|默认只展开第一个" docs/kb-platform/user-guide-search-browse.md                        # 期望零命中
```

- [x] **Step 8: Commit**

```bash
git add docs/kb-platform/user-guide-search-browse.md docs/kb-platform/user-guide.md
git commit -m "docs: user-guide-search-browse 补 diff 详情页/单文件历史/加入评审；§3.1 速览短语对齐"
```

---

### Task 11: review-workflow-guide.md §2.6 手动加入评审语义 + user-guide §3.4 一句（tasks.md 3.3 + Design Doc §2 末句）

**Files:**
- Modify: `docs/kb-platform/review-workflow-guide.md` §2.5 之后插入 §2.6（L128 与 L130 的 `---` 之间）
- Modify: `docs/kb-platform/user-guide.md` §3.4 列表末尾（L84 之后）

**Interfaces:**
- Consumes: Task 9/10 的操作/用户层互链。
- Produces: 「手动加入评审」语义层全量（200/202 两态、同款 worker 流程、autoReview 无关、单文件不提供）。

- [x] **Step 1: review-workflow-guide §2.5 小节末尾（「坐标系纪律」引文块之后）、`---` 分隔线之前插入 §2.6**

```markdown
### 2.6 手动加入评审（历史页「加入评审」按钮）

历史页（整工程模式）每行右侧有「加入评审」按钮——把该 revision 手动挂进评审，**不依赖
`autoReview` 开关**（manual 批次跳过开关闸，关闭自动评审也能手动加入）；**单文件历史模式
（`?path=`）不提供**该按钮。

- **响应两态**（`POST /projects/:id/commits/:rev/review`）：该 revision 已有评审 →
  `200 {reviewId, existed:true}`（短路不入队）；未有评审 → `202 {queued:true}`，
  api 投 manual 批次给 `commit-review` 队列，前端轮询等 `reviewId` 出现。
- **与自动评审完全同款**：建评审的整套副作用都在 worker（路由指派、变更文件落库、
  超时提醒/升级、AI 初审入队——若项目开启），`(project,revision)` 唯一约束同样兜底
  （重复点击、与自动建评审撞车都只建一条）。
- 操作步骤见 [`software-manual.md`](./software-manual.md) 6.4。
```

- [x] **Step 2: user-guide.md §3.4 列表末尾补一句（Design Doc §2 指定）**

在 §3.4 最后一条「定稿后结果通知提交人……」之后追加：

```markdown
- 也可以在历史页对单笔提交手动「加入评审」——与自动评审同款流程（含 AI 初审），项目关闭自动评审也能用；见 [`review-workflow-guide.md`](./review-workflow-guide.md)。
```

- [x] **Step 3: grep 验证**

```bash
grep -n "手动加入评审\|202 {queued:true}" docs/kb-platform/review-workflow-guide.md   # 期望 §2.6 命中
grep -n "手动「加入评审」" docs/kb-platform/user-guide.md                              # 期望 1 处命中
```

- [x] **Step 4: Commit**

```bash
git add docs/kb-platform/review-workflow-guide.md docs/kb-platform/user-guide.md
git commit -m "docs: review-workflow-guide §2.6 手动加入评审语义；user-guide §3.4 补一句"
```

---

### Task 12: CLAUDE.md 速览行整句替换（tasks.md 4.1）

**Files:**
- Modify: `CLAUDE.md` 「提交-通知-评审-AI 速览」配置面条目（L79）

**Interfaces:**
- Consumes: Design Doc §3 的精确新旧文案（逐字使用）。
- 边界（Design Doc §5）：**整句替换**防「后两者」指代悬空；只改这一处事实短语，不动指令结构与 products/ 只读等约束句。

- [x] **Step 1: 整句替换**

在 L79 的配置面条目内，将：

```markdown
渠道配置走 `PUT /admin/projects/:id/channels/:kind`（含 `POST …/:kind/test`），评审人路由走 `PUT /admin/projects/:id/review-routes`（**整体替换**）——后两者 `@Roles('admin')` 且**暂无管理端 UI**。
```

替换为（Design Doc §3 原文）：

```markdown
渠道配置走 `PUT /admin/projects/:id/channels/:kind`（含 `POST …/:kind/test`，**REST-only 无管理端 UI**）；评审人路由走 `PUT /admin/projects/:id/review-routes`（**整体替换**，项目详情「评审人设置」卡片可维护，GET/PUT 对 admin 与项目管理员开放）。
```

- [x] **Step 2: grep 验证**

```bash
grep -n "暂无管理端 UI\|后两者" CLAUDE.md    # 期望零命中
grep -n "评审人设置」卡片可维护" CLAUDE.md    # 期望 1 处命中
```

- [x] **Step 3: Commit**

```bash
git add CLAUDE.md
git commit -m "docs: CLAUDE.md 速览行渠道 REST-only、评审人设置卡口径"
```

---

### Task 13: AGENTS.md 速览行同步（tasks.md 4.2）

**Files:**
- Modify: `AGENTS.md` 「提交-通知-评审-AI 速览」配置面条目（L33）

**Interfaces:**
- Consumes: Task 12 的同一替换文案（两文件同句重复承载同一事实，只改一份会留第二套过期口径）。

- [x] **Step 1: 与 CLAUDE.md 完全相同的整句替换**

在 L33 的配置面条目内，将：

```markdown
渠道配置走 `PUT /admin/projects/:id/channels/:kind`（含 `POST …/:kind/test`），评审人路由走 `PUT /admin/projects/:id/review-routes`（**整体替换**）——后两者 `@Roles('admin')` 且**暂无管理端 UI**。
```

替换为（与 Task 12 逐字一致）：

```markdown
渠道配置走 `PUT /admin/projects/:id/channels/:kind`（含 `POST …/:kind/test`，**REST-only 无管理端 UI**）；评审人路由走 `PUT /admin/projects/:id/review-routes`（**整体替换**，项目详情「评审人设置」卡片可维护，GET/PUT 对 admin 与项目管理员开放）。
```

- [x] **Step 2: grep 验证**

```bash
grep -n "暂无管理端 UI\|后两者" AGENTS.md    # 期望零命中
grep -n "评审人设置」卡片可维护" AGENTS.md    # 期望 1 处命中
# 与 CLAUDE.md 逐字一致（两行 diff 应完全相同）：
diff <(grep "渠道配置走" CLAUDE.md) <(grep "渠道配置走" AGENTS.md)   # 期望无输出
```

- [x] **Step 3: Commit**

```bash
git add AGENTS.md
git commit -m "docs: AGENTS.md 速览行与 CLAUDE.md 同步"
```

---

### Task 14: 全量断言验证（tasks.md 5.1 + 5.2，verify 阶段复跑）

**Files:**
- 无修改（只读断言；结论记入验证报告，产物落点按 workflow 阶段要求）。

**Interfaces:**
- Consumes: Task 1–13 全部产出。

- [x] **Step 1: 断言 1——过期标记清零（排除 e2e-*.md，历史记录不追改）**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
grep -rn "17 表\|4 个 migration\|七条队列\|没有 UI 配置入口" docs/kb-platform CLAUDE.md AGENTS.md --include="*.md" | grep -v "e2e-"
# 期望：零输出（注意 ugrep 零匹配退出码 1；若系统 grep 为 ugrep 别名，以输出为空为准）
grep -rn "暂无管理端 UI" docs/kb-platform CLAUDE.md AGENTS.md | grep -v e2e
# 期望：零命中或仅渠道配置语境命中（逐条人工判读命中行上下文）
grep -rn "ai_state" docs/kb-platform/architecture.md docs/kb-platform/user-guide.md docs/kb-platform/software-manual.md | grep -v e2e
# 期望：枚举列举处均含 partial
```

- [x] **Step 2: 断言 2——新覆盖可检索（三个落点文档）**

```bash
grep -l "加入评审" docs/kb-platform/software-manual.md docs/kb-platform/user-guide-search-browse.md docs/kb-platform/review-workflow-guide.md
# 期望：三文件全部列出
grep -l "单文件" docs/kb-platform/software-manual.md docs/kb-platform/user-guide-search-browse.md docs/kb-platform/review-workflow-guide.md
# 期望：三文件全部列出（review-workflow-guide 为「单文件历史模式不提供」语境）
grep -l "diff 详情" docs/kb-platform/software-manual.md docs/kb-platform/user-guide-search-browse.md
# 期望：两文件列出（review-workflow-guide 不写 diff 详情，走既有评审 diff 章节）
grep -n "22 表\|12 个\|八条队列" docs/kb-platform/architecture.md   # 数字与事实基准一致
```

- [x] **Step 3: 断言 3——零代码触碰面**

```bash
git diff --stat c0f97ba12f1cacdd586a42b1be9e5aa2ada973f0...HEAD -- apps packages ops
# 期望：空输出（零触碰）
git diff --stat c0f97ba12f1cacdd586a42b1be9e5aa2ada973f0...HEAD
# 期望触碰面仅：docs/kb-platform 7 篇（architecture/user-guide/software-manual/
# user-guide-search-browse/ai-engine-setup/notify-channels-setup/review-workflow-guide）
# + CLAUDE.md + AGENTS.md + openspec/changes/sync-docs-to-system/ +
# docs/superpowers/{specs,plans}/ + 验证报告产物。任何 apps/packages/ops/测试文件出现即失败。
```

- [x] **Step 4: 断言 4——交叉引用一致**

```bash
# UI 口径互证：三文档对「渠道 REST-only」的表述应同时成立且不矛盾
grep -n "REST-only" docs/kb-platform/user-guide.md docs/kb-platform/ai-engine-setup.md docs/kb-platform/notify-channels-setup.md CLAUDE.md AGENTS.md
# 相对链接有效性：7 篇文档内引用的本目录 md 文件必须存在
cd docs/kb-platform
for f in architecture user-guide software-manual user-guide-search-browse ai-engine-setup notify-channels-setup review-workflow-guide; do
  grep -o '\](\./[A-Za-z0-9._-]*\.md)' "$f.md" | sed 's/](\.\///;s/)//' | sort -u | while read -r t; do
    [ -f "$t" ] || echo "BROKEN LINK: $f.md -> $t"
  done
done
# 期望：无 BROKEN LINK 输出
```

- [x] **Step 5: 汇总**

四类断言全部通过后，按 Classic Verify 阶段要求记录证据；任一失败则回到对应 Task 修正后重跑（不得放宽断言）。归档后 1012 deploy bundle 需重打（其内含 docs/kb-platform，属后续交付动作，不在本 change 文件面）。

---

## 附：任务 ↔ tasks.md 对照

| Plan Task | tasks.md | 文件 |
|---|---|---|
| 1 | 1.1 | architecture.md §2.1/§2.2/§3.2/§6 |
| 2 | 1.2 | architecture.md §2.2 |
| 3 | 1.3 | architecture.md §4 |
| 4 | 2.1 | user-guide.md §3.4/§3.5/§3.7 |
| 5 | 2.2 | software-manual.md §6.7/§6.8 |
| 6 | 2.3 | ai-engine-setup.md §一 |
| 7 | 2.4 | notify-channels-setup.md §二 |
| 8 | 2.5 | review-workflow-guide.md §2.1/§5.1 |
| 9 | 3.1 | software-manual.md §6.4 |
| 10 | 3.2（＋user-guide §3.1 速览短语一致性） | user-guide-search-browse.md §二/§三、user-guide.md §3.1 |
| 11 | 3.3（＋Design Doc §2 user-guide §3.4 一句） | review-workflow-guide.md §2.6、user-guide.md §3.4 |
| 12 | 4.1 | CLAUDE.md 速览行 |
| 13 | 4.2 | AGENTS.md 速览行 |
| 14 | 5.1 + 5.2 | 全量 grep/git 断言 |
