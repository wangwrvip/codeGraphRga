# Design: review-result-email-report

## 总体方案

评审终态的既有回流点不动（`createReviewResultNotifier`，条件更新赢家的那一次），在其内部做**送达分流**：

```
终态流转 → createReviewResultNotifier(review)
  ├─ KB_SVN_AUTHOR_EMAIL_DOMAIN 未配置 → 现状路径（users.username 精确匹配 → direct job；映射不到 → admin 兜底）
  └─ 已配置 domain
       ├─ deriveAuthorEmail(author) 为空（author 全数字/剥后为空）→ admin 站内信 + 审计 {reason:'author-email-empty'}
       └─ 推导出地址 → 汇总报告数据 → queue.add({ ..., email: { address, title, body } })
                                    → worker dispatchNotifyJob 新分支 → 项目 email 渠道直发
                                         ├─ 成功 → 审计 ok {phase:'review-report', address}
                                         └─ 无 email 渠道 / 重试耗尽 → admin 站内信 + 审计 error（不静默丢）
```

职责边界沿用现状：api 只回答「通知谁、说什么」（含报告数据汇总），渠道凭据解密与 SMTP 发送全在 worker（design §3.2 解密收口纪律不变）。

## 决策

### D1 邮箱推导纯函数（shared）

`deriveAuthorEmail(author: string, domain: string): string | null`：
- `author.replace(/[0-9]+$/, '')` 为空（author 全数字或空串）→ `null`；
- 否则 `<剥后小写>@<domain>`（svn author 侧无大写惯例，统一小写防大小写拼写偏差）。
- `wangwenrong260601` + `four-faith.com` → `wangwenrong@four-faith.com`。

### D2 开关与读取点

- `KB_SVN_AUTHOR_EMAIL_DOMAIN`：空/未配置 = 功能整体关闭（现状行为逐字不变）；非空即启用。
- 读取点：`reviews.module.ts` 的 `REVIEW_RESULT_NOTIFIER` 工厂读 `process.env` 一次传入 `createReviewResultNotifier`（构造期定格，与其它处理器「配置构造期读一次」同款），不在每次终态流转时读 env。

### D3 「只发规则邮箱」（用户拍板）

domain 已配置时：**不再**走 `users.username` 匹配（命中也不写提交者站内信/偏好渠道），提交者的唯一通知 = 报告邮件。未配置时现状路径逐字保留（含 author-unmapped 兜底）。两条路径互斥，避免「邮件+站内信」双响。

### D4 报告载荷契约（NotifyJobData 扩展）

```ts
/** 评审结果报告邮件：存在时 worker 直发到 address（不经用户/偏好/订阅） */
email?: { address: string; title: string; body: string };
```

- 与 `direct` 同级的可选字段，老载荷逐字兼容；`dispatchNotifyJob` 校验顺序：`email` 存在走直发分支（`direct` 与 `email` 互斥，`email` 优先并对其余字段照常校验）。
- 不设 jobId（沿用现状——能到这里的只有终态赢家那一次；4 段冒号 bullmq 抛错的教训不重蹈）。

### D5 报告模板（用户模板字段 → 数据源映射）

| 模板字段 | 数据源 | 处理 |
| --- | --- | --- |
| PR 编号 | `reviews.id` / `revision` | `评审 #<id>（r<revision>）` |
| 仓库/分支 | `projects.name` + `projects.svn_url` | svn 无分支概念，展示 `项目「name」` + svn_url |
| 变更范围 | `commits.changed_files` | `1 个提交 / N 个文件`（N=changed_files 长度） |
| 审查人 | `reviews.assignee_ids` → `users.username`；`reviews.ai_engine`（`ai_state='done'` 时附 `（AI 初审：<engine>）`） | 逗号并列 |
| 审查时间 | `created_at` → `decided_at` | ISO 本地串，`decided_at` 为空（防御）只写 created_at |
| AI 审查意见 | `review_comments source='ai'`，按 body 前缀 `[error]/[warn]/[info]` 统计 | `共 N 条（严重 X / 一般 Y / 建议 Z）` + 明细列表（`[severity] message` + `path:line` 锚点，evidence 略） |
| 人工审查意见 | `review_comments source='human'`（join 作者名）+ `review_verdicts`（join 用户名 → 通过/驳回） | 明细列表：`用户名：<body 首行>`；无评论时仅列各人表态 |
| 风险与阻塞项 | AI `[error]` 类意见逐条；`ai_state='unavailable'` 时 `AI 初审不可用：<ai_error>` | 无则写「无」 |
| 审查结论 | `reviews.status` | approved=`通过`；rejected=**`需修改后通过`**（用户拍板，不用「不通过」） |
| 备注 | 平台无终态流转评论实体（`review_verdicts` 无 comment 列） | 省略该段（与删「已采纳 M 条」同理：平台无此状态就不硬造） |

渲染为纯函数 `renderReviewReport(input): { title, markdown }`（packages/shared，复用 `RenderedMessage` 形状）；title = `代码 Review 报告：项目「name」r<revision> <结论>`。正文上限按站内信口径防御截断（INBOX_MAX_BODY）不必套用——邮件正文无落点预算，但明细列表限制每条意见一行（evidence 剥离天然控制长度）。

### D6 worker 直发分支

`dispatchNotifyJob` 新增 `email` 分支 → `processor.notifyEmail(projectId, address, msg)`：
- `channelsOf(projectId)` 取不到 `email` 渠道（未配置/解密失败/enabled=false）→ 降级：`writeInboxToAdmins`（`评审报告邮件未发出：<title>`，含原因）+ 审计 `notify/error {phase:'review-report', reason:'no-email-channel', address}`。
- 有渠道 → `push()`（复用既有 3 次指数退避重试）；成功 → 审计 `notify/ok {phase:'review-report', address}`；重试耗尽 → 同上降级（reason:'send-failed', message）。
- **不受静默时段限制**：报告是终态一次性事件（低频、单人单封），且收件人非平台用户没有站内信可落；`level` 固定 `info`。
- 审计 detail 白名单：`{phase, address, reason?, message?}`——address 是规则推导地址（非凭据），message 来自渠道固定中文文案（email.channel 错误不含远端原文与凭据，既有纪律）。

### D7 compose 白名单

`ops/docker-compose.yml` **仅 api 服务**追加 `KB_SVN_AUTHOR_EMAIL_DOMAIN=${KB_SVN_AUTHOR_EMAIL_DOMAIN:-}`（worker 不读该变量；compose 显式白名单、无 env_file）。

## 测试策略

- shared 纯函数 spec：`deriveAuthorEmail`（正常/全数字/空串/大小写）、`renderReviewReport`（全字段映射、severity 统计、unavailable 风险段、rejected=需修改后通过、无 AI/人工意见时省略段）。
- api `review-result` spec：未配置 domain → 现状断言不变；已配置 → 不查 users、投 `email` 载荷（含报告数据）；剥空 → admin 兜底 + 审计 reason。
- worker `notify.processor` spec：`email` 载荷 → email 渠道 send 到指定地址；无渠道 → admin 站内信 + 审计；send 抛错重试耗尽 → 同款兜底；老载荷（无 email）行为不变。
- compose `config` 冒烟 + `pnpm -r build` + 全量单测。

## 非目标

- 不做平台账号命中的双通道并发（用户拍板只发规则邮箱）。
- 不改 author-unmapped 现状兜底文案（domain 未配置时逐字保留）。
- 不做报告邮件的 HTML 模板/附件 diff（text/plain，逐条意见一行）。
- 不新增管理端 UI（域名是环境变量级配置）。
