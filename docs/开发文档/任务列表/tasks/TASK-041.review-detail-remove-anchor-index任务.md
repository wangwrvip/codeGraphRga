# TASK-041 移除评审详情页已失去作用的「逐行评论」锚点索引和顶部锚点输入框

> 本页是历史归档的登记页；完整原文见 `../res/TASK-041/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-041 |
| 日期 | 2026-11-18 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `docs/comet/archive/2026-11-18-review-detail-remove-anchor-index` |
| 证据 | `任务列表/res/TASK-041/` |

## 概要

移除评审详情页已失去作用的「逐行评论」锚点索引和顶部锚点输入框；行级评论统一通过 diff 行尾「＋」或「手动写行级评论」表单产生，正文只在「评审建议」区展示一次。

## 范围

- `apps/web/src/components/ReviewCommentList.vue`：删除锚点索引列表、「还没有行级评论」空态与 `anchor` 事件；把原「逐行评论」区块收敛为「手动写行级评论」表单。
- `apps/web/src/views/ReviewDetailView.vue`：删除顶部 `anchor` 输入框、`openComposer` / `submitComment` 及 `@anchor` 接线。
- 更新 `review-detail-ux` 完整目标规格（canonical 已存在，按 replace 处理）。

## 验证

验证记录随证据复制：`verification.md`。
