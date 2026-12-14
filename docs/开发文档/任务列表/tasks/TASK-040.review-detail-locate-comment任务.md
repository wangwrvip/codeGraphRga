# TASK-040 评审详情页的 AI 意见与评审建议中，带 `path#line` 锚点的条目提供「定位」入口：点击后页面回到最上面，变更…

> 本页是历史归档的登记页；完整原文见 `../res/TASK-040/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-040 |
| 日期 | 2026-11-18 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `docs/comet/archive/2026-11-18-review-detail-locate-comment` |
| 证据 | `任务列表/res/TASK-040/` |

## 概要

评审详情页的 AI 意见与评审建议中，带 `path#line` 锚点的条目提供「定位」入口：点击后页面回到最上面，变更文件面板打开对应文件，并在 diff 内滚动到该行、短暂高亮。

## 范围

- `apps/web/src/components/ReviewCommentList.vue`：AI 意见与评审建议的行级条目增加「定位」按钮，发出 `locate` 事件；整体意见（无锚点）不显示。
- `apps/web/src/views/ReviewDetailView.vue`：接收 `locate`，记录定位目标（含 nonce 以支持重复点击），将页面滚动到顶部，并把目标传给变更文件面板。
- `apps/web/src/components/ReviewFilesPanel.vue`：接收定位目标，在文件清单中查找并打开对应文件；找不到时给出提示。
- `apps/web/src/components/DiffViewer.vue`：接收可选的定位目标，在 diff 容器内滚动到目标行并短暂高亮；未传目标时行为不变。
- `apps/web/src/utils/diff-rows.ts`：新增「该新增侧行号是否在默认可显示 diff 内」的纯函数，用于定位前预检。
- 更新 `review-detail-ux` 完整目标规格（replace）。

## 验证

验证记录随证据复制：`verification.md`。
