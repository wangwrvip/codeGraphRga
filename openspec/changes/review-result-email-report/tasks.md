# Tasks: review-result-email-report

## 1. shared 纯函数与契约

- [x] 1.1 新增 `packages/shared/src/notify/review-report.ts`：`deriveAuthorEmail(author, domain)`（剥尾部数字 `[0-9]+$`，剥后为空返回 null，结果小写）与 `renderReviewReport(input)`（design D5 字段映射：编号/项目/范围/审查人(+ai_engine)/时间/AI 统计与明细/人工意见与表态/风险/结论 approved=通过 rejected=需修改后通过；无数据段省略），含单测 spec（推导四态 + 渲染全字段/统计/unavailable/缺段）。
- [x] 1.2 扩展 `packages/shared/src/dto.ts` 的 `NotifyJobData`：可选 `email?: { address; title; body }`（老载荷逐字兼容，注释写明与 `direct` 互斥、email 优先）。

## 2. api 送达分流

- [x] 2.1 改 `apps/api/src/reviews/review-result.ts`：`createReviewResultNotifier` 增 domain 参数（`reviews.module.ts` 工厂读 `process.env.KB_SVN_AUTHOR_EMAIL_DOMAIN` 一次传入）；domain 存在时走报告路径（deriveAuthorEmail → 空=兜底；非空=汇总 review_comments（source/前缀统计）/review_verdicts/assignee 用户名/commits.changed_files → `renderReviewReport` → queue.add 带 `email` 载荷，**不查 users**）；domain 缺省时现状路径逐字不变。
- [x] 2.2 `review-result` 相关 spec 扩展：未配置 domain 现状断言不变；已配置 → 投 email 载荷且断言载荷字段；剥空 → admin 站内信 + 审计 `{reason:'author-email-empty'}`。

## 3. worker 直发分支

- [ ] 3.1 改 `apps/worker/src/notify/notify.processor.ts`：`dispatchNotifyJob` 校验并分流 `email` 载荷 → 新增 `notifyEmail(projectId, address, msg)`（channelsOf 取 email 渠道；无渠道 → `writeInboxToAdmins` + 审计 `notify/error {phase:'review-report', reason:'no-email-channel', address}`；有 → `push()` 复用重试，成功审计 ok，耗尽降级 reason:'send-failed'；不受静默时段限制）。
- [ ] 3.2 `notify.processor` spec 扩展：email 载荷直发到地址；无渠道兜底；send 失败重试耗尽兜底；老载荷（direct/批次）行为不变。

## 4. 配置与文档

- [ ] 4.1 `ops/docker-compose.yml` api 服务 env 追加 `KB_SVN_AUTHOR_EMAIL_DOMAIN=${KB_SVN_AUTHOR_EMAIL_DOMAIN:-}`（worker 不读）；`docker compose config` 冒烟。
- [ ] 4.2 文档：`docs/kb-platform/review-workflow-guide.md` 增「评审结果报告邮件」节（规则推导/开关/兜底/报告字段）；`docs/kb-platform/deploy.md` 变量表追加 `KB_SVN_AUTHOR_EMAIL_DOMAIN`（api 读，空=关闭）。

## 5. 收口

- [ ] 5.1 全量验证：`pnpm -r build` + `pnpm test:unit` 全绿；泄漏值纪律自查（报告/文档/测试零凭据材料）；升级判定复核（改动面与预估一致、无质变信号）。
