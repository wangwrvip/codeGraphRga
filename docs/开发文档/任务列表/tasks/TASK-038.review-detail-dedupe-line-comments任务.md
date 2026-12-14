# TASK-038 评审详情页不再重复展示同一批评论：行级评论正文只在「评审建议」或「AI 意见」区出现一次

> 本页是历史归档的登记页；完整原文见 `../res/TASK-038/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-038 |
| 日期 | 2026-11-18 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `docs/comet/archive/2026-11-18-review-detail-dedupe-line-comments` |
| 证据 | `任务列表/res/TASK-038/` |

## 概要

评审详情页不再重复展示同一批评论：行级评论正文只在「评审建议」或「AI 意见」区出现一次；「逐行评论」区块收敛为锚点索引，只保留定位、条数与写评论入口。

## 范围

- `apps/web/src/components/ReviewCommentList.vue`：逐行评论区块只保留 `path#line`、条数与「在这一行写评论」，删除嵌套评论正文渲染及 `commentsAt_` 辅助函数。
- 更新 `review-detail-ux` 的完整目标规格（canonical 已存在，按 replace 处理）。

## 验证

验证记录随证据复制：`verification.md`。
