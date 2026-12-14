# Outcome

评审详情页完成 2026-11-13《代码评审系统修改建议》中的 5 项改造，使评审人看完代码后无需滚回页头即可表态，能在 diff 行上直接写意见，能对 AI 意见采纳/忽略并按等级过滤，并能看到本次提交对应的 svn 提交信息。

# Scope

- `apps/web/src/views/ReviewDetailView.vue`：把「通过 / 驳回」及不可表态原因移到页面底部操作条；新增本次提交信息展示。
- `apps/web/src/components/DiffViewer.vue`：新增可选的「行级添加」入口（默认关闭，历史 diff 页保持只读）。
- `apps/web/src/components/ReviewCommentList.vue`：AI 意见的「采纳 / 忽略」、AI 意见等级过滤、底部评审建议列表的呈现。
- `apps/web/src/views/review-view-model.ts`、`apps/web/src/api.ts`：视图模型与响应类型扩展。
- `apps/api/src/reviews/review-comments.service.ts`、`apps/api/src/reviews/reviews.controller.ts`：评审详情响应补充 `commits` 中的 author / commit_date / message。
- 视澄清结果可能新增评论反馈（采纳 / 忽略）的持久化表与迁移。

# Non-goals

- 不改变 AI 初审引擎、提示词、分批策略、`ai_state` 语义与「AI 只写评论」边界。
- 不改变评审状态机、表态权限（仅被指派评审人可表态）、评审人路由与超时升级。
- 不改变历史 diff 页（`CommitDiffView.vue`）与浏览页的既有交互；`DiffViewer` 必须在未开启新能力时逐字保持现行为。
- 不新增实时 svn 调用；提交信息只取库内 `commits` 缓存。
- 不为移动端单独设计新布局，沿用现有响应式行为。
- `products/` 数据区保持只读。

# Acceptance examples

- 被指派的评审人打开一笔 `pending` 评审并滚动到页面底部：能看到「通过」「驳回」按钮；点击后仍弹出可附整体评论的确认框；没有表态资格时在底部看到与页头同口径的原因文案。
- 在 diff 中某条**有新增侧行号**的行尾点击「＋」：该行下方插入内联编辑器，不遮挡被评论行；填写并确认后编辑器收起，页面底部「评审建议」区出现该条（路径 + 行号 + 正文 + 作者）。
- 每条 AI 意见右侧有「采纳」「忽略」：点击「采纳」后底部评审建议出现一条以当前用户为作者、正文以「采纳自 AI（引擎名）：」开头的评论，该按钮变为「已采纳」；点击「忽略」后该条只在当前页面隐藏，刷新后重新出现。
- AI 意见区顶部有等级过滤下拉：选择 `warn` 时只显示 `error` 与 `warn`，隐藏 `info`；选择「全部」时全部显示；过滤后显示「显示 X / 共 Y 条」。
- 评审详情页展示本次提交 `r<revision>` 的作者、提交时间与提交说明；`commits` 中查不到该修订时显示「暂无提交信息」，页面其余部分正常。
- 作者本人在评审未终态时可编辑或删除自己的评论，操作后底部列表同步；评审进入 `approved` / `rejected` 后服务端拒绝编辑与删除并返回原因；非作者（含管理员）无法操作他人评论。

# Constraints and invariants

- AI 意见无状态变更权：`reviews.status` 只能由人工流转写入。
- 人工评论写入仍走唯一出口（`ReviewDetailView` 的 `postComment`），作者、`source`、`engine` 由服务端决定，前端不得伪造。
- `DiffViewer` 同时被评审页与历史 diff 页共用，新能力必须通过显式开关启用，默认路径行为不变。
- AI 等级词表沿用 `FINDING_SEVERITIES = ['info','warn','error']`；正文前缀 `[severity] ` 是既有落库口径（`composeBody`），不得为前端过滤另行改写历史数据。
- 行级评论数据模型只有单个 `line`（无 left/right side）；纯删除行的锚点语义必须显式定义，不能默认取删除侧行号冒充新文件行号。
- 评审详情接口在 `commits` 缺行时不得 5xx；变更文件清单与影响面的现有降级语义不变。
- 评审页仍是登录可读；不新增管理员专属操作。

# Decisions

- D1（2026-11-18，用户确认）：底部「评审建议」采用**即时落库**。点「添加」或「采纳」立即写入 `review_comments`；底部列表展示的是已落库的人工意见/逐行评论，刷新不丢。已落库的本人评论**可编辑、可删除**。
- D2（2026-11-18，用户确认）：编辑 / 删除的权限主体为**仅作者本人**。平台管理员与项目管理员都不能编辑或删除他人的评论。
- D3（2026-11-18，用户确认）：编辑 / 删除的可操作时间窗为**评审未终态**（`pending` / `reviewing`）时可改可删；评审进入 `approved` / `rejected` 后冻结，服务端拒绝并返回原因。
- D4（2026-11-18，用户确认）：点击「采纳」生成的人工评论**标注 AI 来源**，正文以「采纳自 AI（引擎名）：」开头再附 AI 原文。
- D5（2026-11-18，用户确认）：「忽略」**不跨会话持久化**，只在当前页面隐藏；刷新页面后 AI 意见重新出现，不新增服务端存储。
- D6（2026-11-18，用户确认）：等级过滤沿用平台现有 **`error` / `warn` / `info` 三级**；文档中的「轻微」按 `info` 理解，不新增第四级。
- D7（2026-11-18，用户确认）：**纯删除行不提供「添加」入口**；只有具备新增侧行号的行可以写行级评论，避免锚点语义错位。
- D8（2026-11-18，用户确认）：点击行级「添加」后，评论输入框**在被评论行下方内联展开**，提交后自动收起；不使用顶部编辑条或居中模态框。行尾为 hover 出现或常驻的「＋」，填写完成点确认后加入底部评审建议。
- D9（2026-11-18，用户确认）：共享理解摘要已确认（目标、范围、D1–D8、非目标与验收方式），进入 Build。

# Open questions

（无未决事项）


# Verification expectations

- `pnpm test:unit`：web 视图模型/组件源码断言、api 服务单测。
- `pnpm --filter @kb/web build`：`vue-tsc --noEmit && vite build` 通过。
- `pnpm --filter @kb/api build`：服务端类型与构建通过。
- 若改动详情查询或新增持久化：`KB_IT=1 pnpm test:int` 中的评审相关集成用例通过。
- 逐条走查 5 条 Acceptance examples，并在 `verification.md` 记录真实命令输出与证据引用。
