# Outcome

评审详情页不再重复展示同一批评论：行级评论正文只在「评审建议」或「AI 意见」区出现一次；「逐行评论」区块收敛为锚点索引，只保留定位、条数与写评论入口。

# Scope

- `apps/web/src/components/ReviewCommentList.vue`：逐行评论区块只保留 `path#line`、条数与「在这一行写评论」，删除嵌套评论正文渲染及 `commentsAt_` 辅助函数。
- 更新 `review-detail-ux` 的完整目标规格（canonical 已存在，按 replace 处理）。

# Non-goals

- 不修改评论数据模型、API、权限与终态冻结规则。
- 不修改 AI 意见区、评审建议区的正文呈现与过滤/采纳/忽略逻辑。
- 不修改 diff 行尾「＋」内联编辑器。
- 不删除「文件 + 行号 + 正文」手输表单（二进制/无 diff 文件的兜底入口保留）。

# Acceptance examples

- 存在一条行级人工建议时，「评审建议」区显示其正文一次；「逐行评论」区只显示 `path#line`、评论条数与「在这一行写评论」，不显示正文。
- 存在一条行级 AI 意见时，正文只在「AI 意见」区显示一次；「逐行评论」区不重复展开该正文。
- 「逐行评论」的锚点行仍可点击「在这一行写评论」打开输入框；「文件 + 行号」表单仍可提交行级评论。

# Constraints and invariants

- 评论正文的唯一呈现处：「AI 意见」区（AI 评论）与「评审建议」区（人工评论，含采纳生成）。
- 「逐行评论」只是索引，不改变评论数据、不新增服务端请求。
- 锚点条数可以按该锚点下的评论总数展示，仅作索引信息。
- 本 change 不引入数据库迁移与新的 `KB_*` 变量。

# Decisions

- D1（2026-11-18，用户确认）：「逐行评论」改为锚点索引，不再展开评论正文；保留手输表单作为兜底。
- D2（2026-11-18，用户确认）：共享理解摘要已确认，进入实现。

# Open questions

（无未决事项）


# Verification expectations

- `pnpm test:unit`：全量通过；`review-detail-wiring.spec.ts` 的接线断言不回归。
- `pnpm --filter @kb/web build`：`vue-tsc --noEmit && vite build` 通过。
- 源码走查：逐行评论区块不再渲染评论正文，`commentsAt_` 已移除；锚点按钮与手输表单仍在。
