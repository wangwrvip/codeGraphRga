# TASK-052 变更文件 diff 行内 AI 意见补齐「采纳」入口

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-052 |
| 档位 | tweak |
| 状态 | 已完成 |
| 模块 | web |
| 创建日期 | 2026-12-16 |
| 来源 | 用户需求：变更文件列表中的 AI 评审建议目前只有评论功能，应与 AI 意见区的采纳一致 |

## 目标

在变更文件面板的 diff 行内评论中，为 AI 来源的意见提供与「AI 意见」区一致的「采纳」入口：
点击后打开合并编辑框（只读引用 AI 原文 + 可选采纳评论输入），提交生成含 AI 引用的
本人人工评论，并沿用同锚点 + 来源前缀的「已采纳」判定。

## 范围

- `apps/web/src/components/DiffViewer.vue`：行内 AI 意见新增「采纳 / 已采纳」按钮、合并编辑框、
  与行内新增评论/编辑编辑器的互斥和草稿清理，以及 `.inline-quote` 只读引用样式。
- `apps/web/src/components/ReviewFilesPanel.vue`：透传 `adoptComment` prop。
- `apps/web/src/views/ReviewDetailView.vue`：把 `adoptAi` 传到变更文件面板。
- `apps/web/src/views/review-detail-wiring.spec.ts`：补行内采纳接线断言。
- 同步 `docs/kb-platform/{review-workflow-guide,user-guide,software-manual}.md` 说明。
- 不包含：移除既有「评论这一行」人工评论入口；新增忽略按钮；服务端或数据库变更。

## 验收

- [x] diff 行内 AI 意见显示「采纳 / 已采纳」，人工评论仍保留原有编辑/删除与「评论这一行」。
- [x] 点「采纳」打开合并编辑框：AI 原文只读引用（不可修改）+ 采纳评论输入框（可选）。
- [x] 提交调用详情页 `adoptAi`，生成 `采纳自 AI（引擎）：` + 原文 + 采纳评论的人工评论；「已采纳」状态正确更新。
- [x] 行内采纳框与行内新增评论、人工编辑互斥；评论列表变化或切换文件时关闭草稿。
- [x] 分享只读模式（`commentable=false`）不渲染采纳入口与编辑框。
- [x] 评审相关单测与 `pnpm --filter @kb/web build`、`python3 tools/doc_kit/doc_lint.py` 通过。
