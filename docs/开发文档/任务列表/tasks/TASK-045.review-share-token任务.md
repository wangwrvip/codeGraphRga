# TASK-045 评审终止后发给 SVN 提交人的结果邮件，其「查看详情」链接自带一个只对这条评审有效的 token

> 本页是历史归档的登记页；完整原文见 `../res/TASK-045/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-045 |
| 日期 | 2026-12-04 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `docs/comet/archive/2026-12-04-review-share-token` |
| 证据 | `任务列表/res/TASK-045/` |

## 概要

评审终止后发给 SVN 提交人的结果邮件，其「查看详情」链接自带一个只对这条评审有效的 token；收件人无需登录即可打开并**只读**浏览该评审页，其他页面与接口仍然不可用。同时结果邮件正文精简为六行（评审编号、仓库、变更范围、审查人、审查时间、审查结论），不再附带 AI/人工意见和风险明细。

## 范围

- 数据：`reviews` 表新增 `share_token_hash`、`share_token_created_at` 两列（可空），token 明文不落库。
- 后端：终态结果邮件入队前生成并落库 token；`renderReviewReport` 精简正文并接收带 token 的 `detailUrl`。
- 后端：`SessionsGuard` 增加只读分享分支；仅 `GET /reviews/:id`、`/reviews/:id/comments`、`/reviews/:id/files`、`/reviews/:id/file-diff` 四个接口接受分享 token。
- 后端：worker 的邮件兜底站内信补上「查看详情」链接。
- 前端：识别 URL 中的 token 进入分享只读模式；移除地址栏 token、按评审保存到 `sessionStorage`、请求自动带 token、401 不跳登录；隐藏侧边栏与全部操作入口。
- 测试与文档：token 工具/守卫/邮件正文/前端分享模式的单测与集成测试；更新评审通知渠道文档。

## 验证

验证记录随证据复制：`verification.md`。
