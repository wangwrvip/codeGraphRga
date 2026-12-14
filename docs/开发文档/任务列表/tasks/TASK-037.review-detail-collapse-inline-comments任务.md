# TASK-037 变更文件面板的 diff 中，行内评审建议默认收起，只在有建议的行下方显示一条提示

> 本页是历史归档的登记页；完整原文见 `../res/TASK-037/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-037 |
| 日期 | 2026-11-18 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `docs/comet/archive/2026-11-18-review-detail-collapse-inline-comments` |
| 证据 | `任务列表/res/TASK-037/` |

## 概要

变更文件面板的 diff 中，行内评审建议默认收起，只在有建议的行下方显示一条提示；用户点击提示后才展开该行评论，避免整页被评论区块撑满。

## 范围

- `apps/web/src/components/DiffViewer.vue`：行内评论区默认折叠，有评论的行显示展开提示；点击展开/收起。
- `apps/web/src/views/review-detail-wiring.spec.ts`：补折叠默认态与展开交互的源码断言。
- 更新 `review-detail-ux` 完整目标规格（replace）：把「行内评论直接展示」改为「默认折叠、点击展开」。

## 验证

验证记录随证据复制：`verification.md`。
