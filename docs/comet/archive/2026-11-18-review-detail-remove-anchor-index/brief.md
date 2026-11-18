# Outcome

移除评审详情页已失去作用的「逐行评论」锚点索引和顶部锚点输入框；行级评论统一通过 diff 行尾「＋」或「手动写行级评论」表单产生，正文只在「评审建议」区展示一次。

# Scope

- `apps/web/src/components/ReviewCommentList.vue`：删除锚点索引列表、「还没有行级评论」空态与 `anchor` 事件；把原「逐行评论」区块收敛为「手动写行级评论」表单。
- `apps/web/src/views/ReviewDetailView.vue`：删除顶部 `anchor` 输入框、`openComposer` / `submitComment` 及 `@anchor` 接线。
- 更新 `review-detail-ux` 完整目标规格（canonical 已存在，按 replace 处理）。

# Non-goals

- 不修改评论数据模型、API、权限与终态冻结规则。
- 不修改 diff 行尾「＋」与行内编辑器。
- 不修改 AI 意见区、评审建议区的正文呈现、过滤、采纳/忽略逻辑。
- 不删除「文件 + 行号 + 正文」手输表单。

# Acceptance examples

- 页面不再出现「逐行评论」锚点列表或「在这一行写评论」按钮；原先渲染在页面顶部的锚点输入框也不再出现。
- 「手动写行级评论」表单（文件 + 行号 + 正文）仍可提交，成功后评论立即出现在底部「评审建议」区。
- diff 行尾「＋」与行内编辑器保持可用；行级人工评论正文只在「评审建议」区显示一次，AI 意见只在「AI 意见」区显示一次。

# Constraints and invariants

- 行级评论的写入口收敛为两处：diff 行尾「＋」（主）与手输表单（二进制/无 diff/存量评审的兜底）。
- 评论正文的唯一呈现处：「AI 意见」区（AI 评论）与「评审建议」区（人工评论）。
- 不新增服务端请求、迁移或环境变量。
- 手输表单仍走 `parseAnchorInput` 与 `emit('comment')`，作者由服务端按 session 决定。

# Decisions

- D1（2026-11-18，用户确认）：「逐行评论」锚点索引与顶部锚点输入框移除；保留手输表单作为兜底。
- D2（2026-11-18，用户确认）：该选择即共享理解确认，进入实现。

# Open questions

（无未决事项）

# Verification expectations

- `pnpm test:unit`：全量通过；更新 `review-detail-wiring.spec.ts` 的源码断言（索引与 `anchor` 事件已移除、手输表单仍在）。
- `pnpm --filter @kb/web build`：`vue-tsc --noEmit && vite build` 通过。
- 源码走查：`ReviewDetailView.vue` 不再有 `openComposer` / 顶部 composer；`ReviewCommentList.vue` 不再有「在这一行写评论」。
