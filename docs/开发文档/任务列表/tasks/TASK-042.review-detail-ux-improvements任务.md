# TASK-042 评审详情页完成 2026-11-13《代码评审系统修改建议》中的 5 项改造，使评审人看完代码后无需滚回页头即可表态，能…

> 本页是历史归档的登记页；完整原文见 `../res/TASK-042/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-042 |
| 日期 | 2026-11-18 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `docs/comet/archive/2026-11-18-review-detail-ux-improvements` |
| 证据 | `任务列表/res/TASK-042/` |

## 概要

评审详情页完成 2026-11-13《代码评审系统修改建议》中的 5 项改造，使评审人看完代码后无需滚回页头即可表态，能在 diff 行上直接写意见，能对 AI 意见采纳/忽略并按等级过滤，并能看到本次提交对应的 svn 提交信息。

## 范围

- `apps/web/src/views/ReviewDetailView.vue`：把「通过 / 驳回」及不可表态原因移到页面底部操作条；新增本次提交信息展示。
- `apps/web/src/components/DiffViewer.vue`：新增可选的「行级添加」入口（默认关闭，历史 diff 页保持只读）。
- `apps/web/src/components/ReviewCommentList.vue`：AI 意见的「采纳 / 忽略」、AI 意见等级过滤、底部评审建议列表的呈现。
- `apps/web/src/views/review-view-model.ts`、`apps/web/src/api.ts`：视图模型与响应类型扩展。
- `apps/api/src/reviews/review-comments.service.ts`、`apps/api/src/reviews/reviews.controller.ts`：评审详情响应补充 `commits` 中的 author / commit_date / message。
- 视澄清结果可能新增评论反馈（采纳 / 忽略）的持久化表与迁移。

## 验证

验证记录随证据复制：`verification.md`。
