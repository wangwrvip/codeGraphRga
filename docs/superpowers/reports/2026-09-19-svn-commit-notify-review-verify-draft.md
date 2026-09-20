# Verification Report（正确性 + 一致性）：svn-commit-notify-review

> 生成时间：2026-09-19 | 阶段：Comet Classic / verify | 验证者：verify 子代理（正确性 + 一致性两维）
> 输入：`specs/{ai-reviewer,code-review-workflow,commit-watch-notify}/spec.md`（8 需求 / 15 场景）、`design.md`、`proposal.md`、
> Design Doc `docs/superpowers/specs/2026-09-18-svn-commit-notify-review-design.md`、`tasks.md`。
> 完整性维已由协调者核过（tasks.md 20/20），本报告不重复。
> 结论计数：**CRITICAL 0 / WARNING 4 / SUGGESTION 11 / Spec 漂移 2 处（1 处已在 Design Doc 记录）**。

## Verification Report（正确性 + 一致性）

### Summary

| 维度 | 状态 |
|---|---|
| Correctness | **8/8 需求有实现证据**（落点均在生产路径上可达）；**15/15 场景有用例覆盖**，其中 **2 个场景为部分覆盖**（#13 headless 真实产出无端到端验证、#9 行级评论的「点击 diff 行」入口不存在） |
| Coherence | 遵循 Design Doc 的关键决策（降级矩阵 / 权限矩阵 / 静默语义 / AI 边界 / 凭据语义 / 游标唯一事实源 / jobId 3 段契约 / 站内信永远写入）**无实质偏离**；**1 处 delta spec ↔ 实现措辞冲突（已在 Design Doc §2.1 显式记录）**；另 1 处（「置信标注」）未记录 |
| 阻断项 | **无**（无构建失败、无测试失败、无安全问题、核心验收场景全部有通过的执行证据） |

**本轮独立执行的验收证据**（协调者只跑了单测 742 + `pnpm -r build`，未跑 int；本轮补跑）：

| 命令 | 结果 |
|---|---|
| `KB_IT=1 vitest run apps/worker/test/full-loop.int.spec.ts --no-file-parallelism` | **13/13 passed**（27.9s，含真实 llm-rag 调用 9.4s） |
| `KB_IT=1 vitest run int.spec --no-file-parallelism`（全套 int） | **27 files passed / 274 tests passed / 0 failed**；1 file（2 tests）skipped（70.5s） |

`full-loop.int.spec.ts` 单文件即覆盖场景 2/3/4/5/6/7/8/9/10/12/14/15 + 13(部分)，是本 change 唯一的端到端验收面——它绿了，核心验收场景就不是「纸面承诺」。

---

### 逐条需求映射

| # | 需求 | 实现落点（file:line） | 符合? | 覆盖该需求的用例 |
|---|---|---|---|---|
| ① | 评审创建与状态机 | 建评审 `apps/worker/src/review/review.processor.ts:104-160`（`ON CONFLICT` 幂等 `:125-138`、路由 `:115-123`、指派通知 `:187-199`）；状态机纯函数 `apps/api/src/reviews/state-machine.ts:25-35`；唯一出口 `apps/api/src/reviews/reviews.service.ts:61-112`（权限 `:74-76`、条件更新 `:84-90`）；结果回流 `apps/api/src/reviews/review-result.ts:38-81` + `reviews.service.ts:107-110` | ✅ | `apps/worker/test/review.int.spec.ts:163,187,205,221`；`apps/api/test/reviews-state.int.spec.ts:155-297`；`apps/api/test/review-routes.int.spec.ts:349-404`；`full-loop.int.spec.ts` 6/7/10 |
| ② | 行级评论与 diff 视图 | 评论 API `apps/api/src/reviews/reviews.controller.ts:72-80,89-93`；服务 `apps/api/src/reviews/review-comments.service.ts:116-139,302-312`；前端 `apps/web/src/views/ReviewDetailView.vue:37-41,53-54`（复用 `DiffViewer.vue`）、`apps/web/src/components/ReviewCommentList.vue:1-83` | ⚠️ 功能符合，**入口与场景字面不同**（详见 WARNING-1） | `apps/api/test/review-comments.int.spec.ts:170-260,373-430`；`apps/web/src/views/review-detail-wiring.spec.ts:18-92`；`review-view-model.spec.ts:45-124`；`full-loop.int.spec.ts` 8 |
| ③ | 评审人路由与超时提醒 | 路由引擎 `apps/worker/src/review/routing.ts:29-36`；装配 `review.processor.ts:303-310,328-334`；超时入队 `review.processor.ts:170-184,255-271`；提醒消费 `apps/worker/src/review/timeout.processor.ts:49-86`；终态撤销 `apps/api/src/reviews/review-timeout.ts` + `reviews.module.ts:148-152` | ✅ | `apps/worker/src/review/routing.spec.ts:22-72`；`review.int.spec.ts:238,258,274,301`；`apps/api/test/review-routes.int.spec.ts:406-440`；`full-loop.int.spec.ts` 6/9 |
| ④ | AI 初审引擎抽象 | 契约 `packages/shared/src/ai.ts:62-66`；引擎一 `apps/worker/src/ai/llm-rag.reviewer.ts`；引擎二 `apps/worker/src/ai/claude-headless.reviewer.ts`；选择与回退 `apps/worker/src/ai/engine-registry.ts:79-147`；配置面 `apps/api/src/projects/dto.ts`（`@IsIn(AI_ENGINES)`） | ✅ | `llm-rag.reviewer.spec.ts`、`claude-headless.reviewer.spec.ts`、`engine-registry.spec.ts`、`apps/api/test/projects-config.int.spec.ts:221,228`、`ai-review.int.spec.ts:410,720-773` |
| ⑤ | AI 意见的边界 | 落库 `apps/worker/src/ai/ai-review.processor.ts:187-207`（`source='ai'`、`author_id=NULL`、`engine` 标注）；落点只有 `ai_state/ai_error`，**全文件无 `status` 写语句**（`:264-273`）；降级 `:219-262`；页面标注 `ReviewCommentList.vue:9-21,73-79` + `ReviewDetailView.vue:98-105` | ✅ | `apps/worker/test/ai-review.int.spec.ts:252`（无状态变更权）、`:359`（引擎抛错降级）、`:457`（告警去重）、`full-loop.int.spec.ts` 11b |
| ⑥ | 提交轮询监听 | 调度 `apps/worker/src/watch/watch-scheduler.service.ts:121-212`；单项目一轮 `apps/worker/src/watch/watch.processor.ts:151-213`（租约接管 `:164-173`、`pg_advisory_lock` `:175-212`、批次发现 `:275-352`）；游标纯函数 `apps/worker/src/watch/cursor.ts:24-32`；`svn log -r {last+1}:HEAD` 落点 `apps/worker/src/sync/svn-sync.processor.ts:89,103`；hook 端点 `apps/api/src/hooks/hooks.controller.ts:49-80` | ✅ | `apps/worker/test/watch.int.spec.ts:177,196,205,218,232,322,374,406`；`apps/api/test/hooks.int.spec.ts:92-179`；`apps/worker/src/watch/watch-scheduler.spec.ts:118-470`；`cursor.spec.ts`；`full-loop.int.spec.ts` 1 |
| ⑦ | 影响面摘要 | 编排 `apps/worker/src/impact/impact.processor.ts:89-205`；算法与三级降级 `apps/worker/src/impact/compute.ts:30-62,104-127`；索引查询 `apps/worker/src/impact/node-lookup.ts`；落地 `commits.impact`（`impact.processor.ts:109-113`）；API `apps/api/src/impact/impact.controller.ts:19-22`；渲染 `packages/shared/src/render-batch.ts:116-124` + `apps/web/src/components/ImpactPanel.vue` | ✅ | `apps/worker/src/impact/compute.spec.ts:76-289`、`node-lookup.spec.ts:37-66`；`apps/worker/test/impact.int.spec.ts:227-275`；`apps/api/test/impact.int.spec.ts:131-190`；`full-loop.int.spec.ts` 4/5 |
| ⑧ | 聚合通知与订阅 | 编排 `apps/worker/src/notify/notify.processor.ts:191-324`；聚合渲染 `packages/shared/src/render-batch.ts:155-185`；订阅过滤 `apps/worker/src/notify/filter.ts:20-34` + `packages/shared/src/glob.ts`；静默 `packages/shared/src/quiet-hours.ts`；三渠道 `packages/shared/src/notify/channels/{wecom,dingtalk,email}.channel.ts`；偏好 `apps/api/src/subscriptions/*`；LLM 摘要降级 `apps/worker/src/notify/summary.ts` | ✅ | `apps/worker/test/notify.int.spec.ts:122,156,171`；`render-batch.spec.ts:66-319`；`quiet-hours.spec.ts:8-93`；`glob.spec.ts:4-190`；`filter.spec.ts:6-36`；`summary.spec.ts:31-118`；`channels.int.spec.ts`；`subscriptions.int.spec.ts`；`full-loop.int.spec.ts` 2/3/12 |

---

### 逐场景覆盖

| # | 场景（spec） | 实现 file:line | 测试文件:用例名 | 覆盖? |
|---|---|---|---|---|
| 1 | 新提交被发现 | `watch.processor.ts:275-352` | `apps/worker/test/watch.int.spec.ts:205: '第三轮有新提交 → 游标推进且只把新 revision 交给 impact（旧的不重复）'`；`full-loop.int.spec.ts:823` | ✅ |
| 2 | hook 提前唤醒（幂等） | `hooks.controller.ts:78`；`watch.processor.ts:219-272` | `apps/api/test/hooks.int.spec.ts:103: '重复调用 5 次 → 每次都 202，仍是同一个键、TTL 被刷新、只有 1 个匹配键（幂等无副作用）'`；`watch.int.spec.ts:218,232`；`full-loop.int.spec.ts:823` | ✅ |
| 3 | 通知携带影响面 | `render-batch.ts:116-143`；`impact.processor.ts:226-269`（先算 impact 再投 notify） | `apps/worker/test/impact.int.spec.ts:286: 'runBatch 末尾：入队 1 个 notify job 与 1 个 review job'`；`render-batch.spec.ts:82: '影响面摘要：复用符号自带 url，最多 3 个符号 + 3 个调用方'`；`full-loop.int.spec.ts:925: '4. 影响面：通知/评审页的 impact 含改动符号与调用方，且全部 url 形如 /browse/...'` | ✅ |
| 4 | 降级（行区间映射不到符号 → 文件级） | `compute.ts:38-43,49-53` | `apps/worker/src/impact/compute.spec.ts:127: 'level=file 且带回该文件的全部符号'`；`compute.spec.ts:138: '文件级也取不到符号 → 该文件 level=file + symbols:[]，不抛错'`；`node-lookup.spec.ts:42`（`kind<>'file'` 防「永远有命中」） | ✅ |
| 5 | 聚合防轰炸（5 rev → 1 条） | `render-batch.ts:155-185`；`notify.processor.ts:222-232` | `apps/worker/test/notify.int.spec.ts:122: '端到端：5 条 commits + 2 个订阅者…'`；`full-loop.int.spec.ts:874: '2. 聚合防轰炸：一次同步拉到 5 个 revision → fake 渠道的 send 恰好被调用 1 次，站内信恰好 1 条'`；`render-batch.spec.ts:67` | ✅（`send` 调用次数断言是真防线） |
| 6 | 路径订阅（`app/video/`） | `filter.ts:20-34`；`notify.processor.ts:114-116`（读侧路径归一）；`subscriptions.service.ts:93-100` | `apps/worker/src/notify/filter.spec.ts:13,18`；`full-loop.int.spec.ts:905: "3. 路径订阅：只订阅 'src/other/**' 的用户在只改 'src/util.c' 的批次里不发通知"`；`notify.processor.spec.ts`（「路径订阅吃的是**项目相对**路径」用例）；`apps/api/test/subscriptions.int.spec.ts:111,128` | ✅（含 T20 抓到的坐标系缺陷回归） |
| 7 | 自动建评审 | `review.processor.ts:104-160` | `apps/worker/test/review.int.spec.ts:163: 'auto_review=true + 路由命中 → 建 pending 评审、assignee_ids 为规则指定人、评审人收到站内信'`；`full-loop.int.spec.ts:999` | ✅ |
| 8 | 状态流转（+ 提交人收到结果） | `reviews.service.ts:61-112`；`state-machine.ts:25-35`；`review-result.ts:38-81` | `apps/api/test/reviews-state.int.spec.ts:165: '指派人 pending → approved：200，decided_at/decided_by 落库…'`；`review-routes.int.spec.ts:350: 'author 可映射 → 投出含 direct.userIds=[提交人] 的 notify job'`；`full-loop.int.spec.ts:1023`（权限矩阵）、`:1125`（结果回流） | ✅ |
| 9 | 行级评论 | `review-comments.service.ts:133-139,302-312`；`ReviewDetailView.vue:45-54`；`ReviewCommentList.vue:49-81` | `apps/api/test/review-comments.int.spec.ts:192: 'POST 行级评论：path+line → 201，DB 落库，authorName 为当前用户'`；`full-loop.int.spec.ts:1061: '8. 行级评论：对 diff 某文件某行评论 → 落库、GET 可见'` | ⚠️ **部分**：THEN（锚定到行、他人可见）✅；**WHEN 的「点击 diff 中某行」未实现**（见 WARNING-1） |
| 10 | 路由命中 | `routing.ts:29-36`；`review.processor.ts:115-123` | `routing.spec.ts:23: '单条规则命中：driver/** + [driver/a.c] → 该规则的人'`；`full-loop.int.spec.ts:999: '6. 自动建评审 + 路由命中/未命中两例…'` | ✅（`review.processor.spec.ts` 另有路径归一的回归用例） |
| 11 | 超时提醒（24h 示例） | `review.processor.ts:170-184`；`timeout.processor.ts:49-86` | `apps/worker/test/review.int.spec.ts:274: '超时提醒不改状态：remind → 评审人收到提醒；escalate → admin 收到升级提醒（最多一次）'`；`full-loop.int.spec.ts:1088` | ✅ |
| 12 | 默认引擎初审 | `ai-review.processor.ts:121-155`；`llm-rag.reviewer.ts` | `full-loop.int.spec.ts:1160: '11a. 真实 llm-rag 初审：ai_state=done 且存在 source=ai 的评论（评审状态仍是 pending）'`（**真调外部端点，本轮实测通过，9.4s**）；`ai-review.int.spec.ts:218` | ✅ |
| 13 | 切换 headless 引擎 | `engine-registry.ts:87,95-118`；`claude-headless.reviewer.ts`；`apps/api/src/projects/dto.ts`（`@IsIn`） | `apps/worker/src/ai/claude-headless.reviewer.spec.ts`（`codegraph serve --mcp` 参数硬断言）；`engine-registry.spec.ts`；`ai-review.int.spec.ts:410,742`；`apps/api/test/projects-config.int.spec.ts:221,228` | ⚠️ **部分**：装配/配置/回退有用例，**「以 codegraph MCP 自主检索后产出」无端到端验证**（设计 §10 已自认不作验收依据，见 WARNING-3） |
| 14 | AI 无状态变更权 | `ai-review.processor.ts:264-273`（无 `status` 写语句） | `apps/worker/test/ai-review.int.spec.ts:252: "AI 无状态变更权：跑完初审后 status 仍为 'pending'，决策人/决策时间不被碰"`；`full-loop.int.spec.ts` 11a/11b | ✅（**集成级**断言，非仅纯函数） |
| 15 | 引擎故障降级 | `ai-review.processor.ts:156-158,219-262`；`engine-registry.ts:126-147` | `apps/worker/test/ai-review.int.spec.ts:359: '引擎抛错 → ai_state=unavailable + ai_error 带原因 + admin 收到 level=alert 站内信 + 审计 ai/error；status 仍 pending'`；`:391`（无路可退）、`:410`（自动回退）、`:457`（告警只发一次） | ✅ |

---

### CRITICAL（必须修）

**无。**

依据：无构建失败（协作前提交 `pnpm -r build` 8 包 Done）、无测试失败（本轮独立复跑 `full-loop.int.spec.ts` **13/13 passed**、全 `int` 套件见文末）、未发现安全缺陷（凭据仍 AES-256-GCM 三元组、hook token 定时安全比较且统一 404 不泄露存在性、API 只回掩码、`products/` 未被写入）、核心验收场景（聚合防轰炸 / 路径订阅 / 影响面 / 降级 / 建评审 / 权限矩阵 / 行级评论 / 超时 / 结果回流 / AI 初审与降级）**均有通过的真实执行证据**。

---

### WARNING（应当修）

**W-1（正确性/需求 ② 场景 9 部分未达）：「点 diff 中某行 → 输入评论」的入口不存在。**
场景 `code-review-workflow`「行级评论」的 WHEN 字面是「评审人**点击 diff 中某行**并输入评论」。实现退化为「变更文件下拉 + 行号输入框 + 写评论」表单（`ReviewCommentList.vue:49-64`）与「已存在的行级锚点上的『在这一行写评论』按钮」（`:66-72`）；`DiffViewer.vue` 的行号是无 DOM 锚点的 `<span class="ln">`，无法在不改 `DiffViewer` 的前提下接点击。**已在 `tasks.md` 6.3 ② 显式记账**（含「需另开任务允许改 `DiffViewer`」的修法），并在 `ReviewCommentList.vue:42-48` 的注释里写明了原因与现状。功能本身（行级锚定评论、他人可见）是通的，故不升 CRITICAL；但场景字面**未达成**，须由用户裁决是「接受降级口径」还是「另开任务补齐」。

**W-2（一致性/需求 ④ 场景 13 措辞不对应）：delta spec 的「置信标注」在实现里没有对应字段。**
`ai-reviewer` spec 场景「默认引擎初审」的 THEN 写作「内网 LLM 引擎产出结构化意见（**问题点/建议/置信标注**）」。实现的 `Finding` 是 `{ path, line, severity, message, evidence }`（`packages/shared/src/ai.ts:45-51`，与 Design Doc §5.2 一致）——**有严重度（severity），没有置信度（confidence）**。`design.md` 的 Risks 段也写着「Finding 与 impact 均标注**置信**/来源」。Design Doc 未记录这一处收窄。属「需求措辞 vs 实现」的漂移，须由用户确认是接受 severity 作为替代，还是补一个 confidence 字段。

**W-3（一致性/场景 13 只到装配层）：`claude-headless` 的「自主检索代码后产出」无端到端证据。**
现有用例钉住的是**参数与回退**（`codegraph serve --mcp` 逐字 `toEqual`、workdir 走 `cwd` 而非 `--path`、连续 2 次探测失败降级、`diffBudget/impactBudget` 透传），没有任何用例让 claude CLI 真跑一次并断言产出 Finding。设计 §10 与 tasks.md 5.2 都自认「仅冒烟、不作验收依据」——**口径自洽**，但场景 13 的验收力因此只到「配置切换 + 引擎来源标注」这一层，不应在归档时被读成「headless 链路已验证」。须确保该限制进入归档结论。

**W-4（一致性/场景 13 只到装配层）：`claude-headless` 的「自主检索代码后产出」无端到端证据。**
现有用例钉住的是**参数与回退**（`codegraph serve --mcp` 逐字 `toEqual`、workdir 走 `cwd` 而非 `--path`、连续 2 次探测失败降级、`diffBudget/impactBudget` 透传），没有任何用例让 claude CLI 真跑一次并断言产出 Finding。**本轮也未做**（设计 §10 与 tasks.md 5.2 自认「仅冒烟、不作验收依据」）。与 W-3 是同一件事的两个面：W-3 是「spec 措辞」，本条是「验收覆盖面」。**口径自洽**，但场景 13 的验收力因此只到「配置切换 + 引擎来源标注」这一层，不应在归档时被读成「headless 链路已验证」。须确保该限制进入归档结论。

---

### SUGGESTION

- **S-1（交付物无生产调用方）**：`ReviewCommentsService.addAi`（`apps/api/src/reviews/review-comments.service.ts:152-180`）**在生产上没有任何调用方**——全仓 grep 只有 `review-comments.int.spec.ts` 与 dist 产物。AI 评论的真实写入路径是 worker 的 `AiReviewProcessor.writeComments`（worker 不能调 api，这是设计所限）。两条路径的正文拼装（`composeAiBody` / `composeBody`）**必须逐字一致**却分处两个包，**漂移不会被任何生产路径或类型检查发现**（`Finding` 与 `ReviewFindingInput` 是两处独立声明，仅单向可赋值）。建议：要么删掉 api 侧这条（改由 int 用例直接断言 worker 产物形状），要么把它抽到 `@kb/shared` 只留一份。
- **S-2（配置面一跳无断言）**：`config → 装配面` 这一跳（如 `cfg.ai.impactBudget` → `EngineContext.impactBudget`、`cfg.notify.maxRevsPerMessage` → `RenderCtx.maxRevs`）仍无断言覆盖。tasks.md 6.2 记账 ② 已自述「与 `diffBudget` 同处境，**同类第二次**」——建议把「env 覆盖真的生效」做成一条显式用例族，而不是逐条靠事后发现。
- **S-3（前端路由按钮比设计窄）**：`ReviewDetailView.vue:13-15` 只在 `status==='reviewing'` 时给出「通过/驳回」，`pending` 时只给「开始评审」。Design Doc §4.2 明确允许 `pending → approved|rejected` 的**直接终审**（服务端 `state-machine.ts:26` 也放行）。UI 比设计多一次点击，不是缺陷，但「看 diff 后直接判定」这条被设计点名的路径在前端不可达，建议在 UI 上补一个直接终审入口或在文档里记明。
- **S-4（`ai_state` 词表与前端空态文案不同源）**：`ReviewDetailView.vue:98-105` 的 `aiEmptyText` 分支里有 `'running'` 与 `'failed'`，而 `reviews.ai_state` 的实际取值只有 `pending|done|unavailable`（迁移 `1760000000002:73` **无 CHECK 约束**）。两段死分支；同时 DB 侧对 `ai_state` 无约束（对比 `review_comments` 的两条 CHECK），建议补 CHECK 以钉住词表。
- **S-5（`review_comments` 的 `engine` 列宽）**：`engine VARCHAR(32)`，而引擎名由平台配置值决定；当前 `AI_ENGINES` 只有两个短值，风险低，未列入 WARNING，仅提示。
- **S-6（影响面混入 `kind='import'` 节点）**：tasks.md 6.2 记账 ② 已述——`SqliteNodeLookup` 只过滤 `kind<>'file'`，`#include <stdio.h>` 这类 import 节点会被当作「改动符号」进通知与评审页。属既有语义，无断言锁。
- **S-7（`toProjectRelativePath` 非幂等、读侧修法的固有面）**：tasks.md 6.1 记账 ① 已实测（`/trunk/…/<项目>/a/<项目>/b.c` 两次归一会过度剥离）。读侧归一（`notify.processor.ts:114-116`、`review.processor.ts:328-334`）是**必须**的，但写侧未归一 ⇒ **库里历史行仍是仓库根锚定**，`GET /reviews/:id` 的 `changedFiles` 仍回仓库根锚定（评审页只当文本标签渲染，无断言锁）。根治需「写侧归一 + 历史回填」，建议另立任务。
- **S-8（`reviews.ai_engine` 语义被改写）**：T13 定义是「建评审时的快照」，运行后变成「最后一次请求的引擎」（`ai-review.processor.ts:125`），实际干活的引擎只记在 `review_comments.engine`。当前用户可见面无错（web 不渲染 `review.ai_engine`），但字段名与语义已不符，建议注释或重命名。
- **S-9（tasks.md 记账已过期，勿再传播）**：tasks.md 5.1「记账 ⑥ / T19 必办」称 `contextProvider` 失败时「只发 `console.warn`（无 Logger、无聚合、无告警钩子）⇒ 生产上是否被看到完全取决于部署侧是否收集 worker stdout」。**实测已被 T19 解决**：`apps/worker/src/ai/context-provider.ts:79,111-117` 在 `failed + drift > 0` 时写 `ai/info{reason:'context-unavailable', symbols, failed, drift}` 审计，且 `drift`（格式漂移）与 `failed`（命令失败）**分开计数**（正是该记账要求的「可观测」落点）。该记账条目应标注为「已由 T19 关闭」，否则归档后会被当成一个仍然存在的缺口。**残留（轻微）**：审计之外仍无 `level='alert'` 告警/站内信通道，「有人看」依赖 `sync_events` 的读取面（`SyncEventTimeline.vue`）。
- **S-10（真实端点冒烟在文档化的跑法下会被静默跳过）**：同一次 `KB_IT=1 npx vitest run int.spec --no-file-parallelism` 下，`full-loop.int.spec.ts` 的真实 LLM 用例（`LLM_READY`）**跑了并通过**，而同为真实端点冒烟的 `apps/worker/test/llm-smoke.int.spec.ts` **整组被跳过**（`describe.skipIf(!RUN || !process.env.KB_LLM_BASE_URL)`，`RUN = KB_IT === '1'`）。两个门用的是**不同的判据**（一个看 `process.env`，另一个在同一命令下取到了值）⇒ 「`pnpm test:int` 全绿」这句话里可能含一个**没跑过的真实端点冒烟**。建议统一门判据（都走 `loadPlatformConfig`），并在报告里显式打印跳过原因。
- **S-11（「提前唤醒」的时延上界未写进 spec）**：场景 2 的 THEN 写「轮询被提前唤醒**立即**处理」。实现是 hook 只写 Redis 唤醒键（`hooks.controller.ts:78`），由 `wake-scan` 定时任务（`KB_WATCH_WAKE_TICK_SEC`，默认 **10s**）提升为 `watch-now` job 后才跑（`watch.processor.ts:219-272`）⇒ 成功路径的时延上界是 **10s**，不是「立即」。Design Doc §1.3 的表述（「watch 任务下一轮或即时轮询读该键」）与实现一致，但 spec 的「立即」会让人误以为是零延迟。属措辞问题，归档前建议一并校准。

---

### Spec 漂移（delta spec vs Design Doc）

| # | 漂移点 | 判断 |
|---|---|---|
| D-1 | **`commit-watch-notify` spec 第 ⑦ 需求写「经 codegraph（`getImpactRadius`/affected）得出」**，而实现走的是 **`codegraph impact <symbol>`**（`packages/codegraph-client/src/query-client.ts` 的 `impact()`）。 | **已在 Design Doc 显式记录**（§2.1「两条实测事实」第 1 条：`affected` 的语义是「被改动源文件影响的测试文件」，与影响半径无关；「上游 design.md 的 getImpactRadius/affected 表述不准确，以本条为准」）。**口径有据、非静默偏离**，但 **delta spec 文本未回改** → 归档后会成为一条错误的需求陈述。建议归档前把 spec 措辞改为 `codegraph impact`。 |
| D-2 | **`ai-reviewer` spec 写成「置信标注」，实现是 `severity`（无 confidence）** | Design Doc §5.2 的 `Finding` 定义即为 `severity`，**未在 Design Doc 里记录与 spec 的这处收窄**（D-1 有记录、D-2 没有）→ 见 WARNING-2。 |
| D-3 | `design.md`（OpenSpec）Risks 段「Finding 与 impact 均标注**置信**/来源」 | 同 D-2。 |
| D-4 | `commit-watch-notify` spec 第 ⑤ 需求「降级 … **标注**"文件级"」 vs 实现 `ImpactFile.level='file'` + `reason` 字符串（`compute.ts:28`） | 已达成（有标注），**非漂移**。 |
| D-5 | `design.md` §4.2「允许 `pending → approved|rejected` 的直接终审」 vs spec 第 ①「状态机为 pending → reviewing → approved/rejected」 | 两者不冲突（spec 描述主路径，未禁止直达），实现两者都满足。**非漂移**。 |

**关联设计文档可定位性**：`docs/superpowers/specs/2026-09-18-svn-commit-notify-review-design.md` **存在**，front-matter `comet_change: svn-commit-notify-review` 与本 change 一致，且 `.comet.yaml` 的 `design_doc` 指向它；`.comet.yaml` 的 `plan`（`docs/superpowers/plans/2026-09-18-svn-commit-notify-review.md`）亦存在。E2E 记录 `docs/kb-platform/e2e-commit-notify-review.md`、手册三件套（`review-workflow-guide` / `notify-channels-setup` / `ai-engine-setup`）均已落库（tasks.md 6.3 所述）。**一致性维的文档面完整。**

---

### 结论

**实现与 8 条需求、15 个场景整体对齐，可交归档**——但需用户对 **W-1（「点 diff 行」入口缺失）** 与 **W-2（spec 写「置信标注」、实现为 severity）** 两处**决策点**给出裁决，并把 **W-3（spec 措辞不对应）**、**W-4（claude-headless 只到装配层，无端到端验证）** 作为已知限制写入归档结论。**无 CRITICAL。**

本轮独立复跑的证据：
- `full-loop.int.spec.ts` **13/13 passed**（含真实 llm-rag 调用，9.4s）——核心验收场景（聚合防轰炸 / 路径订阅 / 影响面 / 三级降级 / 自动建评审 + 路由 / 权限矩阵 / 行级评论 / 超时提醒 / 结果回流 / AI 初审与降级 / 静默时段）**逐条有通过的执行证据**，不是纸面承诺；
- 全量 `int` 套件 **274 passed / 0 failed**（1 个真实端点冒烟文件被静默跳过，见 S-10）。

**四项「前科」逐条设防结果**：

| 前科 | 本 change 的设防 | 本轮核查结论 |
|---|---|---|
| 交付物无调用方 | `review-detail-wiring.spec.ts` 6 条源码断言把 ImpactPanel / fetchCommitImpact 钉在详情页；`watch.processor.spec.ts` / `review-worker.service.spec.ts` 有「接线」专题用例 | **通过**：需求 ①–⑧ 的落点全部在生产路径上可达（含 `watch-scheduler` 的 `syncProjectSchedule`、`aiQueue` 等曾出事的接缝）。**唯一残留**：api 侧 `addAi` 无生产调用方（S-1，设计所限） |
| 假通过 | T22 已把「非法值 → 400」三条用例从「只看状态码」改强为「断言 `message` 是数组 + 报错点名该字段」 | **通过**：抽查 `projects-config.int.spec.ts:228`、`glob.spec.ts:135`（性能回归）、`reviews-state.int.spec.ts:260`（并发 200/409）、`review.int.spec.ts:404`（补齐副作用）——都不是「因为别的原因变绿」 |
| 声称与事实不符 | tasks.md 22 个任务的记账条目均可逐条复核 | **通过但需订正 1 处**：5.1 记账 ⑥ 已被 T19 关闭而条目未更新（S-9）；「路由顺序是守卫」的错误因果已更正（tasks.md 6.3 ③） |
| 静默失效 | 读侧路径归一（`toProjectRelativePath`）已进生产读路径，并有「路径订阅吃的是项目相对路径」用例；降级链每一级都留 `level`/`reason`/审计 | **通过**：`notify.processor.ts:114-116`、`review.processor.ts:328-334` 均归一；遗留的写侧未归一 + 历史行仍错已在 S-7 记账 |
