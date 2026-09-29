# 验证报告：review-result-email-report

- Change: review-result-email-report（tweak 预设）
- 日期：2026-09-29
- verify_mode: **full**（有 delta spec：code-review-workflow MODIFIED + ADDED，走 OpenSpec 原生验证）
- 提交链：`73d3cda` → `7408d66` → `fbbbed6` → `09a6527` → `3600304` → `1d4d07d` → `49567b2`（全部 `tweak:` 前缀 + Co-Authored-By 尾注），验证时工作区 clean
- 无 Design Doc / Plan（tweak 精简产物，检查项 3 / 7 不适用）

## 验证证据（本 session 实跑）

| 命令 | 结果 |
| --- | --- |
| `pnpm -r build` | 全绿（Task 5.1 与 build guard 内两跑同绿） |
| `pnpm test:unit` | **1151/1151 通过**（113 文件；基线 1107 + 本 change 新增 44：shared review-report.spec 16 + api review-result.spec 5 + worker notify.processor 新 7 + 其余为 build 后补充断言） |
| `docker compose -f ops/docker-compose.yml --profile full config` | exit 0；`KB_SVN_AUTHOR_EMAIL_DOMAIN` 出现 3 处（api/worker/mcp 经 appenv 锚点继承，读取方仅 api） |
| 泄漏值扫描（本 change 全部改动文件） | 零命中（email auth code / p12 密码 / Basic 密码 / dev admin 口令均不在任何产物中） |
| 控制字节扫描（新写/大改的 4 个源文件） | CLEAN（`\uXXXX` 落盘坑复扫通过） |

## 维度 1：Completeness

### 任务完成

tasks.md **9/9 [x]**（grep 复核：9 勾选、0 未完成）。

### 需求覆盖（delta spec → 实现证据）

| Requirement | 实现位置 | 测试证据 |
| --- | --- | --- |
| 评审创建与状态机（MODIFIED 末句：送达分流） | `apps/api/src/reviews/review-result.ts`（`if (domain) { reportByEmail(...); return; }`——mapped 路径整体被取代）；未配置分支现状代码逐字保留 | api spec 用例①②（现状断言）+③（不查 `WHERE username=$1`） |
| 评审结果报告邮件（ADDED） | shared `renderReviewReport`/`deriveAuthorEmail` + api `reportByEmail` + worker `notifyEmail` | shared spec 16 例 + api spec 5 例 + worker spec 新 7 例 |

MODIFIED requirement 的 8 个既有 scenario（全票/一票否决/表态权限等）：本次改动**零触及**状态机（改动面全部在终态副作用 notifier 与 worker 投递层），由既有 multi-reviewer-consensus 测试面（含 `review-routes.int.spec.ts` 集成）继续覆盖；本 session 全量单测 1151/1151 绿即其回归证据。

## 维度 2：Correctness（ADDED requirement 逐 scenario）

| Scenario | 结论 | 证据 |
| --- | --- | --- |
| 规则邮箱直发 | ✅ | api spec③（`wangwenrong260601`+domain → email 载荷 `address='wangwenrong@four-faith.com'`、title/body 含全部字段与「通过」结论）+ worker spec（email 渠道 send 到载荷地址、审计 ok `{phase:'review-report', address}`） |
| 命中平台账号也只发规则邮箱 | ✅ | api spec③断言 `WHERE username=$1` 查询**零次**（连比对都不做，互斥在分流层保证）；worker 直发分支不写任何提交者站内信（spec 断言 inbox 空） |
| 未配置域名维持现状 | ✅ | api spec①②（mapped→direct / unmapped→admin 兜底逐字不变）+ 既有集成测试「评审结果回流」节（真实 AppModule 未设 env）+ worker 老载荷 40 例不变 |
| 推导为空兜底 | ✅ | shared spec（全数字/空串→null）+ api spec④⑤（`{reason:'author-email-empty', author}` 审计 detail JSON 断言 + admin 站内信 + 零 job） |
| 无渠道或发送失败兜底 | ✅ | worker spec 两例：no-email-channel（admin 站内信**附整份报告** + 审计 `{phase,address,reason}`）、send-failed（3 次重试耗尽 + message 进审计） |

## 维度 3：Coherence（design D1–D7 对照）

| 决策 | 结论 |
| --- | --- |
| D1 推导纯函数（剥 `[0-9]+$`/空→null/小写） | ✅ `deriveAuthorEmail` 逐字吻合 |
| D2 开关与读取点（module 工厂读 env 一次定格） | ✅ `reviews.module.ts` 工厂 `process.env.KB_SVN_AUTHOR_EMAIL_DOMAIN` 构造期一次 |
| D3 只发规则邮箱（两条路径互斥防双响） | ✅ 分流层 `return` 保证；api spec③零 users 查询 |
| D4 载荷契约 `{address,title,body}` | ✅ 契约成立；实现补充可选 `url`（见下方说明①） |
| D5 报告字段映射（10 行，含「备注→省略」） | ✅ `renderReviewReport` 逐行实现；shared spec 全字段/统计/unavailable/省略段各有用例 |
| D6 worker 直发（渠道缺失/耗尽→admin+审计；白名单 `{phase,address,reason?,message?}`；不受静默限制；level=info） | ✅ `notifyEmail`/`reportEmailFallback` 逐字落实；静默豁免有行为判据用例（全天 quiet_hours 下照发） |
| D7 compose 白名单（仅 api 追加） | ✅ 已入 appenv 锚点（见下方说明②） |

proposal 的 What Changes 7 条与 Impact 改动面逐项吻合（实现面 10 文件 = shared 4 + api 3 + worker 2 + compose 1 + docs 2，其中 shared/index.ts 与 api/reviews.module.ts 为既有文件小改）；文件数 tripwire（10 > 6）已过用户决策点，用户拍板继续 tweak（理由：与预估逐项吻合、无质变信号）。

## 偏差说明（均为良性，无 CRITICAL/IMPORTANT）

1. **SUGGESTION｜载荷契约补可选 `url`（超出 design D4 三字段清单）**：`renderReviewReport` 复用 `RenderedMessage` 形状，其 `url`（`KB_WEB_BASE_URL` 配置时的「查看详情」绝对链接）若不随载荷透传会在 worker 重建消息时丢失。实现为 `email` 载荷追加可选 `url` 字段并在三处（dto/api 投递/worker parseEmail）透传。delta spec 与 design D5 均未要求链接行（spec 字段清单无此项），实现不与任何条款矛盾，属「复用 RenderedMessage 形状」的自然结果，记录备查。
2. **SUGGESTION｜compose 用共享 appenv 锚点而非 api 专属段（design D7 措辞「仅 api 服务」）**：api/worker 共用 `environment: *appenv` 锚点，单独拆段会破坏结构。遵循仓库既有先例（`KB_QA_TERM_DICT`，读取方仅 api，注释写明「worker/mcp 继承到也无害」）加在锚点内。语义与 D7 一致（读取方仅 api），注入面更宽但各服务不读。

## 安全检查

- 凭据/口令零落点：报告正文、审计 detail（白名单 `{phase,address,reason?,message?}`，address 为规则推导工作邮箱）、兜底站内信、测试夹具、文档——泄漏值扫描零命中。
- 渠道解密纪律不变：api 只投队列载荷不碰密文（`review-result.ts` 文件头注释复述），SMTP 与解密全在 worker。
- products/ 只读不受影响（本 change 无 svn 操作面）。
- 审计 detail 无新增写面（沿用 `writeAudit` notify 域）。

## 结论

**PASS**——9/9 任务、5/5 ADDED scenario 全部有实现与测试证据、MODIFIED 送达分流语义落实、D1–D7 全部吻合；构建/测试/compose 冒烟/泄漏扫描全绿；2 条 SUGGESTION 级说明已记录，无需回 build。
