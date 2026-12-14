---
generated_from_state_version: 8
---

# 验证

## 当前结果

- 结果: **已归档**
- 验证情况: **已完成检查，验证结果已确认**
- 目标周期: 1
- 迭代: 1
- 验证器尝试次数: 1
- 完成时间: 2026-11-23T09:16:09.813Z
- 摘要: 独立核查当前候选（git diff + 5 个新增文件）并运行 Runtime 绑定检查：单元 4 文件/93 测试通过、集成 review-delegation.int 16/16 通过、api tsc 与 web vue-tsc 通过；另自行复跑全量单元 145 文件/1640 测试全绿。逐项核对 A1–A16 的实现与测试证据，全部满足 brief 与 spec 口径，判 pass。已记录与特性无关的工作树改动、A16 通知审计副作用等风险。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | 当前评审人 A 对 `pending` 评审 r100 转派给项目成员 C（未停用、非 `customizer`、有项目权限、未在名单）→ 成功；`assignee_ids` 由 `[A]` 变 `[C]`；A 失去表决权但可见；C 出现在「待我评审」并收到指派通知。 | ReviewDelegationService.delegate（apps/api/src/reviews/review-delegation.service.ts:92-124）在事务行锁内原位替换 assignee_ids（[A]→[C]）、写 review_delegations、提交后通知 toUser。集成 ①（apps/api/test/review-delegation.int.spec.ts:206-219）断言 200、assignees=[C]、delegations 恰一条、notices 恰一次且 toUser=C、status 仍 pending；集成 ⑧（:317-332）断言 A detail 200、A transition 403、C 的 mine=true 列表含该评审。 |
| A2 | passed | brief.md | 项目成员 B（非评审人）对同一评审调用转派 → 403；名单不变。 | 服务层只接受来自 session 的 actorId，且要求 assignee_ids.includes(actorId)，否则 403「仅被指派评审人可操作」（review-delegation.service.ts:104）；控制器 delegate 只传 req.session.userId。集成 ②（:221-233）对同项目成员 B、同项目成员 E、超级管理员均断言 403 同文案，名单与记录不变；无项目权限的 X 由可见性层 404「项目不存在」。 |
| A3 | passed | brief.md | A 已对该评审表态后转派 → 409；名单不变。 | delegate 在行锁读后查 review_verdicts WHERE review_id=$1 AND user_id=$2，命中即 409「已表态过，不可转派」（review-delegation.service.ts:106-110）；只判断发起人自己的票，他人已表态不影响。集成 ③（:235-242）先让 A 在 [A,B] 评审表态，再转派得 409，名单不变、无通知；单测同断言。 |
| A4 | passed | brief.md | 对 `approved` / `rejected` 评审转派 → 409；名单不变。 | isDecided(row.status) 在 assignee 校验之前，approved/rejected 一律 409「状态不允许该流转」（review-delegation.service.ts:101）；对非指派人与 admin 同文案。集成 ④（:244-251）对 approved 评审的 A/B/admin 断言 409 且名单不动；单测另覆盖 rejected → 409。 |
| A5 | passed | brief.md | 目标为停用用户 → 400；名单不变。 | assertTarget 读 users.disabled，为真即 400「目标用户已停用」（review-delegation.service.ts:143-150）；候选查询同样 WHERE u.disabled=false（:74-81）。集成 ⑤（:253-270）对停用用户 z 断言 400 且名单/记录/通知不变；集成 ⑬ 断言 z 不出现在候选列表。 |
| A6 | passed | brief.md | 目标为无项目访问权的用户 → 400；名单不变。 | assertTarget 用 canAccess(this.ds, {id,role}, projectId) 判定（project_user_access 命中或 admin 短路），否则 400「目标用户无该项目访问权限」（review-delegation.service.ts:151-153）。集成 ⑤ 对无项目权限的 x 断言 400 且名单不变；集成 ⑬ 断言 x 被候选过滤。 |
| A7 | passed | brief.md | 目标为自己或已在当前名单 → 400；名单不变。 | assertTarget 固定次序：targetId===actorId → 400「不能转派给自己」；assigneeIds.includes(targetId) → 400「该用户已是当前评审人」（review-delegation.service.ts:141-142）。集成 ⑤（:253-270）覆盖自己与已在名单（B），均为 400 且名单不变。 |
| A8 | passed | brief.md | 转派后，非参与人 B 在 `/reviews` 列表（含「待我评审」）看不到该评审；`GET /reviews/:id` 返回 404；评论、变更文件、表态、AI 接口同样不可用。 | 转派评审的可见性由 canViewReview 收紧为 is_assignee \|\| is_delegator（review-visibility.ts:17-32），控制器对 detail/comments GET+POST+PATCH+DELETE/diff/files/file-diff/transition/ai-review/delegation-candidates/delegate 全部先 assertReviewVisible（reviews.controller.ts 各方法）。集成 ⑦（:286-315）对同项目非参与人 B/E 逐一断言上述 12 个读/写面均 404「项目不存在」、列表不含该评审、评论未被写入。 |
| A9 | passed | brief.md | 转派后，A（转派人）、C（被转派人）与超级管理员可见；项目其他成员不可见。 | admin 在 canViewReview 短路为 true，转派评审对非 admin 走 assignee∪delegator（review-visibility.ts:18-30）。集成 ⑧（:317-332）断言 A（已移出名单）、C（新评审人）、超级管理员 detail 200 且名单为 [C]；集成 ⑦ 断言项目其他成员 B/E 详情 404、列表不可见。 |
| A10 | passed | brief.md | 多评审人 `[A,B]`，A 转派给 C → `[C,B]`；B 仍可见、仍可表决；聚合按 `[C,B]` 计票。 | delegate 用 map(id => id===actorId ? targetId : id) 原位替换，其他评审人位置与表决权不动（review-delegation.service.ts:113-115）。集成 ⑨（:334-344）[a,b] 经 A 转派得 [c,b]，B 仍能投首票、C 投末票后 approved 且 decidedBy=C；单测断言 [7,8]→[9,8] 且 status 不变。 |
| A11 | passed | brief.md | 链式转派 A→C、C→D → `assignee_ids=[D]`；A、C、D 与超级管理员可见；B 不可见。 | 每次转派追加一条 review_delegations；可见性取 from_user_id ∪ to_user_id ∪ 当前 assignee（review-visibility.ts:23-30）。集成 ⑩（:346-360）断言链式 a→c→d 后 assignee_ids=[d]、两条记录与两次通知，A/C/D/admin detail 200，B/E 404，D 可单人定稿。 |
| A12 | passed | brief.md | 转派后超时提醒任务不变，仍按原定时间触发并提醒当前评审人。 | delegate 全程不调用 REVIEW_TIMEOUT_REMOVER、不重排超时任务（review-delegation.service.ts 全文无 removeTimeout/队列操作），集成 ① 断言 timeoutRemoved=[]。超时消费端 apps/worker/src/review/timeout.processor.ts 在触发时读取当前 assignee_ids 并按 pendingRemindRecipients 通知未表态者，因此原定任务到点提醒的是新评审人 C。说明：此条以代码路径 + 「不撤任务」断言核实，未在集成中真实等待定时任务触发。 |
| A13 | passed | brief.md | 未转派评审的可见性不变：项目成员仍可见、可评论。 | 未转派评审（review_delegations 无行）仍走 canAccess/可见项目集原口径（review-visibility.ts:30-31、reviews.service.ts 列表片段 NOT delegated → 项目集）。集成 ⑫（:375-386）断言同项目成员 B 对未转派评审 detail 200、评论 201、表态 403（既有口径）、列表仍含；无项目权限 X 仍 404。 |
| A14 | passed | brief.md | 被转派人 C 被移出项目白名单后，仍可见、可评审该评审。 | 转派评审的可见性在 delegated 分支只查 assignee/转派人，不再调用 canAccess（review-visibility.ts:30），列表片段对 delegated 行也不叠加项目白名单（:67-70）。集成 ⑪（:362-373）把 C 移出 project_user_access 后，C 仍能 detail 200、mine 列表命中并完成 approved；同时项目历史页 404，证明项目级可见性未被放宽。 |
| A15 | passed | brief.md | 评审页仅对当前评审人、非终态、未表态显示「转派」入口。 | 「转派」按钮位于 <template v-if="detail && vote.canVote"> 分支（ReviewDetailView.vue:91-95）；vote 由 voteAvailability 计算 = 非终态 && isAssignee && myVerdict===null（review-view-model.ts:58-65，ReviewDetailView.vue:181-186），与「当前评审人、非终态、未表态」逐项一致。选人框远程调用 fetchDelegationCandidates、提交只发 userId 并在成功后 loadDetail。review-detail-wiring.spec.ts 新增 4 条接线断言，运行 49/49 通过；vue-tsc --noEmit 通过。 |
| A16 | passed | brief.md | 转派记录只写 `review_delegations`，项目 `sync_events` 时间线不出现转派事件。 | delegate 只 INSERT INTO review_delegations（review-delegation.service.ts:116-119），代码中无任何 sync_events 写入；集成 ①（:206-219）断言转派前后项目 sync_events 行数不变。补充说明：生产环境中本次转派会经既有指派通知链路投 notify direct，worker 的 notifyUsers 会写一条通用 kind='notify' 审计行（detail 仅 phase/subscribers/pushed/fallbackInbox/quiet，无 reviewId、无转派标识），与任何指派/结果通知同形，不构成评审身份泄露；该副作用因集成测试替换通知器而未被覆盖，已列入 risks。 |

## 检查

| 检查 | 命令 | 工作目录 | 状态 | 退出码 | 耗时 |
| --- | --- | --- | --- | ---: | ---: |
| 评审转派单元测试 | test:unit review-delegation review-visibility reviews.service review-detail-wiring | . | passed | 0 | 1516 ms |
| 评审转派集成测试 | vitest run review-delegation.int --no-file-parallelism | . | passed | 0 | 3030 ms |
| api 类型检查 | tsc --noEmit -p [REDACTED] | apps/api | passed | 0 | 2237 ms |
| web 类型检查 | vue-tsc --noEmit | apps/web | passed | 0 | 4898 ms |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- unit: passed — pnpm test:unit：145 个测试文件 / 1640 条用例全部通过；含新增 review-delegation.service.spec（17）、review-visibility.spec（10）、reviews.service.spec 可见性组（4）、review-detail-wiring.spec 转派接线组（4）
- integration: passed — KB_IT=1 npx vitest run review-delegation.int --no-file-parallelism：16/16 通过。全量 int 套件 470 通过 / 20 失败；该 20 条失败在改动前的基线（git stash 后）完全相同，属环境或既有差异（svn diff 202/503、cred_enc/mTLS、真实 LLM、diff-store 202、迁移清单陈旧）
- typecheck-api: passed — cd apps/api && npx tsc --noEmit -p tsconfig.json：退出码 0
- typecheck-web: passed — cd apps/web && npx vue-tsc --noEmit：退出码 0
- 已知限制: 本仓 .vue 组件无渲染单测基建（vitest environment=node），评审页转派入口与接线由 vue-tsc + 源码断言（review-detail-wiring.spec.ts）把守，未做浏览器级 E2E
- 已知限制: 集成套件需本地 PostgreSQL(127.0.0.1:5433)/Redis 与 KB_IT=1；全量 int 有 20 条与本 change 无关的既有失败（基线复现一致）
- 已知限制: 历史页对「不可见的既有评审」发起加入评审返回 202 {queued:true, reason} 且不入队（按设计不泄露存在性，也不为不可见评审建队列任务）
- 已知限制: 转派不重排超时任务：提醒依赖 worker 触发时读取当前 assignee_ids（既有机制），若任务已被终态撤销则不再提醒，符合预期

## 阻塞项

_无。_

## 风险与跳过的工作

- 工作树包含与 review-delegation 无关的 Comet 基础设施改动：.claude/skills/comet/scripts/comet-hook-router.mjs（约 1.05 万行重写）、.claude/rules/comet-workflow-guard.md、.gitignore，以及未跟踪的 docs/comet/runtime/。这些不应随本特性一起提交/归档，需主协调者在 Archive 前决定如何处理。
- A16 生产侧细节：转派通知复用既有 notify 链路，worker 会新增一条通用 kind='notify' 审计行到 sync_events（无评审/转派标识）；集成测试因替换 REVIEW_DELEGATION_NOTIFIER 而未观察到该行。不影响「转派记录只写 review_delegations」的判定，但项目时间线确实会多一条通用通知审计。
- A12 未做真实定时任务触发级验证，仅核实 delegate 不撤/不改超时任务 + timeout.processor 以实时 assignee_ids 计算收件人。
- 前端仅源码接线断言 + vue-tsc 类型检查，没有组件渲染/E2E；入口复用 vote.canVote 的显隐逻辑经代码核对，但未在浏览器中实际点击验证。
- assertTarget 使用 this.ds（事务外）执行 canAccess，与行锁事务之间存在理论上的 TOCTOU 窗口（目标用户项目权限在事务期间变化）；影响极小，属可接受实现选择。
- 集成测试依赖本机 PG(127.0.0.1:5433)/Redis；Runtime 绑定检查通过，另有独立直跑复核 16/16 通过（KB_IT=1）。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | pass | — | 独立核查当前候选（git diff + 5 个新增文件）并运行 Runtime 绑定检查：单元 4 文件/93 测试通过、集成 review-delegation.int 16/16 通过、api tsc 与 web vue-tsc 通过；另自行复跑全量单元 145 文件/1640 测试全绿。逐项核对 A1–A16 的实现与测试证据，全部满足 brief 与 spec 口径，判 pass。已记录与特性无关的工作树改动、A16 通知审计副作用等风险。 | 2026-11-23T09:16:09.813Z |



## 结论

独立核查当前候选（git diff + 5 个新增文件）并运行 Runtime 绑定检查：单元 4 文件/93 测试通过、集成 review-delegation.int 16/16 通过、api tsc 与 web vue-tsc 通过；另自行复跑全量单元 145 文件/1640 测试全绿。逐项核对 A1–A16 的实现与测试证据，全部满足 brief 与 spec 口径，判 pass。已记录与特性无关的工作树改动、A16 通知审计副作用等风险。
