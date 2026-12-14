# TASK-017 review-result-email-report

> 本页是历史归档的登记页；完整原文见 `../res/TASK-017/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-017 |
| 日期 | 2026-09-29 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `openspec/changes/archive/2026-09-29-review-result-email-report` |
| 证据 | `任务列表/res/TASK-017/` |

## 概要

评审终态后平台会把结果回流给提交人，但收件人依赖 `commits.author` 与平台账号 `users.username` 的**精确匹配**——现实中 svn 用户名是「姓名拼音+年月日」（如 `wangwenrong260601`），永远匹配不上平台账号，于是 r4156 的评审通过通知落进了「请人工转达」的 admin 兜底站内信，提交人本人收不到任何结构化结果。需求是：按公司的 svn 用户名↔邮箱规则（姓名拼音 + `@four-faith.com`）**直接推导收件邮箱**，给提交者发一封结构化「代码 Review 报告」邮件，不依赖平台账号。

## 范围

- 新增环境变量 `KB_SVN_AUTHOR_EMAIL_DOMAIN`（如 `four-faith.com`）：**未配置 = 功能关闭**，评审结果回流维持现状（平台账号精确匹配 + admin 兜底）；配置后启用规则邮箱直发。
- 规则邮箱推导：svn author 剥尾部数字（`[0-9]+$`）+ `@${KB_SVN_AUTHOR_EMAIL_DOMAIN}`（`wangwenrong260601` → `wangwenrong@four-faith.com`）。
- **只发规则邮箱**：域名配置后，即使 author 恰好命中平台账号，也不再给提交者写站内信/偏好渠道（现 mapped 路径整体被规则邮箱取代）；提交者通知 = 这封报告邮件。
- 报告邮件为结构化「代码 Review 报告」（字段映射见 design.md）：评审编号/项目与 svn 地址/变更范围/审查人（人工+AI）/审查时间/AI 意见统计与明细（严重/一般/建议按 `[error]/[warn]/[info]` 前缀统计）/人工意见与各人表态/风险与阻塞项/审查结论（approved=通过、rejected=**需修改后通过**）/备注。
- 邮件经**该项目的 email 渠道**（`notification_channels` kind='email'，凭据解密收口在 worker）直发到规则推导地址；api 只投队列载荷，不碰密文。
- 兜底纪律（绝不静默丢）：剥完数字为空 / 项目未配 email 渠道 / SMTP 发送失败（重试耗尽）→ admin 站内信 + 审计留痕。
- `ops/docker-compose.yml` 显式白名单追加 `KB_SVN_AUTHOR_EMAIL_DOMAIN`（api 服务；compose 无 env_file，不追加就收不到）。

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
