# TASK-039 变更文件面板的 diff 中，带评审建议的行下方直接展示对应评论（作者 + 时间 + 正文），评审人看代码时无需再到页面…

> 本页是历史归档的登记页；完整原文见 `../res/TASK-039/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-039 |
| 日期 | 2026-11-18 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `docs/comet/archive/2026-11-18-review-detail-inline-comments` |
| 证据 | `任务列表/res/TASK-039/` |

## 概要

变更文件面板的 diff 中，带评审建议的行下方直接展示对应评论（作者 + 时间 + 正文），评审人看代码时无需再到页面底部对照。

## 范围

- `apps/web/src/views/ReviewDetailView.vue`：把已加载的 `comments` 传给变更文件面板。
- `apps/web/src/components/ReviewFilesPanel.vue`：把评论数据透传给 `DiffViewer`。
- `apps/web/src/components/DiffViewer.vue`：按 `文件#新增侧行号` 在对应行下方渲染内联评论；未传评论时行为不变。
- `apps/web/src/components/ReviewCommentList.vue`：AI 等级过滤与忽略状态提升为 props + 事件，由详情页统一持有。
- `apps/web/src/views/ReviewDetailView.vue`：持有 AI 过滤/忽略状态，计算「人工全集 + 当前可见 AI」传给变更文件面板，并同步给 AI 意见区。
- `apps/web/src/views/review-view-model.ts`：新增 `commentsByAnchor` 与 `anchorKey`，把评论按锚点分组，避免逐行线性扫描。
- 更新 `review-detail-ux` 完整目标规格（replace）。

## 验证

验证记录随证据复制：`verification.md`。
