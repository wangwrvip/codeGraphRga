# Outcome

变更文件面板的 diff 中，带评审建议的行下方直接展示对应评论（作者 + 时间 + 正文），评审人看代码时无需再到页面底部对照。

# Scope

- `apps/web/src/views/ReviewDetailView.vue`：把已加载的 `comments` 传给变更文件面板。
- `apps/web/src/components/ReviewFilesPanel.vue`：把评论数据透传给 `DiffViewer`。
- `apps/web/src/components/DiffViewer.vue`：按 `文件#新增侧行号` 在对应行下方渲染内联评论；未传评论时行为不变。
- `apps/web/src/components/ReviewCommentList.vue`：AI 等级过滤与忽略状态提升为 props + 事件，由详情页统一持有。
- `apps/web/src/views/ReviewDetailView.vue`：持有 AI 过滤/忽略状态，计算「人工全集 + 当前可见 AI」传给变更文件面板，并同步给 AI 意见区。
- `apps/web/src/views/review-view-model.ts`：新增 `commentsByAnchor` 与 `anchorKey`，把评论按锚点分组，避免逐行线性扫描。
- 更新 `review-detail-ux` 完整目标规格（replace）。

# Non-goals

- 不改变底部「评审建议」「AI 意见」区的展示、过滤、采纳/忽略、编辑/删除。
- 不引入线程/父子评论模型：行内「评论这一行」只是在该锚点新增一条普通人工评论。
- 不修改评论数据模型、API、权限与终态冻结规则。
- 不改变历史 diff 页与浏览页行为（它们不传评论数据）。
- 不为无评论的行渲染任何占位。

# Acceptance examples

- 某文件某行有一条人工评审建议时：该行下方展示作者、时间与正文；底部「评审建议」区仍保留汇总（两处用途不同：行内看位置，底部看全局）。
- 同一行有多条评论（人工 + AI）时：按写入顺序（id 升序）在原行下方全部展示；AI 条目带「AI 生成（引擎名）」标签。
- 在 AI 意见区切换等级过滤或点击「忽略」后，diff 行内对应的 AI 条目同步隐藏/恢复（与 AI 意见区同一状态）。
- 整体评论（无 `path`/`line`）与其它文件的评论不出现在当前文件的 diff 行内。
- 没有评论的行不渲染内联区块，diff 行高与现有行为一致。
- 作者本人在行内看到「编辑 / 删除」：编辑保存后正文更新；删除后该条从行内与底部区消失；评审终态后不显示这两个按钮。
- 非作者（其他可访问人员）在行内看到「评论这一行」：点击后在原行下方打开输入框，提交后评论出现在行内与底部「评审建议」区；非作者看不到编辑/删除。
- 历史 diff 页（`CommitDiffView`）不传评论数据时，`DiffViewer` 行为逐字不变。

# Constraints and invariants

- 评论数据只来自详情页已经加载的 `comments`，不新增请求。
- 内联锚点使用新增侧行号（`lnAdd`），与行级「＋」、评论定位使用同一口径。
- 内联操作复用既有接口：新增评论 `POST /reviews/:id/comments`、编辑 `PATCH`、删除 `DELETE`；不新增 API 与数据模型。
- 行内「编辑 / 删除」的显隐与服务端同口径：仅作者本人、且评审未终态；非作者与服务端拒绝时只显示原因。
- 行内「评论这一行」对任何能打开该评审页的用户可见；提交后成为该锚点下的一条普通人工评论（无父子/线程结构）。
- 评论正文不得因内联展示而改写或截断（服务端已限 4000 字符）。
- `DiffViewer` 被历史 diff 页复用，内联评论与行内操作必须通过可选 props 启用。

# Decisions

- D1（2026-11-18，用户确认）：diff 行内展示**人工评审建议 + AI 意见**；AI 条目带来源标签。
- D2（2026-11-18，用户确认）：AI 的等级过滤与「忽略」状态提升到详情页统一持有，diff 行内与 AI 意见区保持同一可见集合。
- D3（2026-11-18，用户补充确认）：行内**作者本人可编辑/删除**；其他可访问人员可在行内「评论这一行」。编辑/删除仍受「作者本人 + 评审未终态」约束，服务端照旧兜底。
- D4（2026-11-18，用户确认）：该选择与原需求共同构成共享理解确认，进入实现。

# Open questions

（无未决事项）

# Verification expectations

- `pnpm test:unit`：全量通过；新增 `commentsByAnchor` 纯函数用例与内联渲染源码断言。
- `pnpm --filter @kb/web build`：`vue-tsc --noEmit && vite build` 通过。
- 源码走查：详情页 → 面板 → DiffViewer 的 comments 接线完整；未传 comments 时无内联区块。
