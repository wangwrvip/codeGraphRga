# Outcome

变更文件面板的 diff 中，行内评审建议默认收起，只在有建议的行下方显示一条提示；用户点击提示后才展开该行评论，避免整页被评论区块撑满。

# Scope

- `apps/web/src/components/DiffViewer.vue`：行内评论区默认折叠，有评论的行显示展开提示；点击展开/收起。
- `apps/web/src/views/review-detail-wiring.spec.ts`：补折叠默认态与展开交互的源码断言。
- 更新 `review-detail-ux` 完整目标规格（replace）：把「行内评论直接展示」改为「默认折叠、点击展开」。

# Non-goals

- 不改变底部「AI 意见」「评审建议」区的展示、过滤、采纳/忽略、编辑/删除。
- 不改变评论数据、接口、权限与终态冻结规则。
- 不改变定位（「定位」按钮）行为。
- 不改变历史 diff 页（`CommitDiffView`）与浏览页行为。

# Acceptance examples

- 某行有评审建议时：默认只在行下方显示「N 条评审建议」提示，不显示作者、时间、正文；点击提示后在该行下方展开全部评论，再点收起。
- 没有评论的行：不显示任何提示，行高与现状一致。

# Constraints and invariants

- 折叠只是展示层状态，不新增请求、不改数据。
- 展开后的评论内容、来源标签、作者编辑/删除、其他人「评论这一行」与现状一致。
- 历史 diff 页不传评论数据时行为逐字不变。

# Decisions

- D1（2026-11-18，用户确认）：按行折叠，人工与 AI 评论一起收起；有评论的行下方只显示「N 条评审建议 · 展开」提示，点击展开该行全部评论。
- D2（2026-11-18，由 D1 推导并在确认摘要中复核）：在新评论提交成功后自动展开该行，使刚写的评论立即可见；折叠状态不持久化，切换文件或重新加载后回到默认折叠。
- D3（2026-11-18，用户确认）：上述共享理解已确认，进入实现。

# Open questions

（无未决事项）

# Verification expectations

- `pnpm test:unit`：全量通过；`review-detail-wiring.spec.ts` 断言默认折叠与点击展开的接线。
- `pnpm --filter @kb/web build`：`vue-tsc --noEmit && vite build` 通过。
- `comet native check`：通过。
