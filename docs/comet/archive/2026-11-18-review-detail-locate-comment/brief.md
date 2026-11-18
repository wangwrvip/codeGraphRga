# Outcome

评审详情页的 AI 意见与评审建议中，带 `path#line` 锚点的条目提供「定位」入口：点击后页面回到最上面，变更文件面板打开对应文件，并在 diff 内滚动到该行、短暂高亮。

# Scope

- `apps/web/src/components/ReviewCommentList.vue`：AI 意见与评审建议的行级条目增加「定位」按钮，发出 `locate` 事件；整体意见（无锚点）不显示。
- `apps/web/src/views/ReviewDetailView.vue`：接收 `locate`，记录定位目标（含 nonce 以支持重复点击），将页面滚动到顶部，并把目标传给变更文件面板。
- `apps/web/src/components/ReviewFilesPanel.vue`：接收定位目标，在文件清单中查找并打开对应文件；找不到时给出提示。
- `apps/web/src/components/DiffViewer.vue`：接收可选的定位目标，在 diff 容器内滚动到目标行并短暂高亮；未传目标时行为不变。
- `apps/web/src/utils/diff-rows.ts`：新增「该新增侧行号是否在默认可显示 diff 内」的纯函数，用于定位前预检。
- 更新 `review-detail-ux` 完整目标规格（replace）。

# Non-goals

- 不修改评论数据模型、API、权限与终态冻结规则。
- 不修改 diff 的加载接口与截断策略。
- 不修改「手动写行级评论」表单与行内「＋」编辑器。
- 不改变历史 diff 页与浏览页的行为（`DiffViewer` 只在收到定位目标时生效）。

# Acceptance examples

- AI 意见与评审建议中，带 `path#line` 的条目显示「定位」按钮；整体意见（无路径/行号）不显示。
- 点击「定位」后，页面滚动到最上面；变更文件面板选中并加载对应文件；diff 容器内滚动到该行并短暂高亮。
- 同一锚点连续点击「定位」时，每次都重新滚动并高亮（不因状态未变而无反应）。
- 目标文件不在变更文件清单、文件无文本差异，或目标行不在当前可显示 diff 中时：只提示原因，**不改变当前文件选择、不滚动页面、不滚动 diff**。

# Constraints and invariants

- 定位只滚动 diff 容器，不把页面从顶部拉回 diff 区；页面滚动到顶部由详情页在**定位成功后**显式执行。
- 定位失败（文件缺失/无文本差异/行不可见）时不落任何状态变更，只给出提示。
- `DiffViewer` 被历史 diff 页复用，定位能力必须通过可选 prop 启用，未传目标时逐字保持现行为。
- 定位是纯前端导航，不新增服务端请求与数据变更。
- 行锚点使用新增侧行号（`lnAdd`）；纯删除行不存在可定位锚点。
- 不改变评论正文的展示位置与去重规则。

# Decisions

- D1（2026-11-18，用户确认）：目标行不在当前 diff 中（二进制/截断/行号不存在）时**只提示不跳转**——不改变当前文件选择、不滚动页面、不滚动 diff。
- D2（2026-11-18，用户确认）：该选择与原需求共同构成共享理解确认，进入实现。

# Open questions

（无未决事项）

# Verification expectations

- `pnpm test:unit`：全量通过；`review-detail-wiring.spec.ts` 增加定位接线断言。
- `pnpm --filter @kb/web build`：`vue-tsc --noEmit && vite build` 通过。
- 源码走查：定位按钮、`locate` 事件、页面滚顶、面板打开文件、diff 容器滚动与高亮、未找到提示均有接线。
