# Outcome

评审终止后发给 SVN 提交人的结果邮件，其「查看详情」链接自带一个只对这条评审有效的 token；收件人无需登录即可打开并**只读**浏览该评审页，其他页面与接口仍然不可用。同时结果邮件正文精简为六行（评审编号、仓库、变更范围、审查人、审查时间、审查结论），不再附带 AI/人工意见和风险明细。

# Scope

- 数据：`reviews` 表新增 `share_token_hash`、`share_token_created_at` 两列（可空），token 明文不落库。
- 后端：终态结果邮件入队前生成并落库 token；`renderReviewReport` 精简正文并接收带 token 的 `detailUrl`。
- 后端：`SessionsGuard` 增加只读分享分支；仅 `GET /reviews/:id`、`/reviews/:id/comments`、`/reviews/:id/files`、`/reviews/:id/file-diff` 四个接口接受分享 token。
- 后端：worker 的邮件兜底站内信补上「查看详情」链接。
- 前端：识别 URL 中的 token 进入分享只读模式；移除地址栏 token、按评审保存到 `sessionStorage`、请求自动带 token、401 不跳登录；隐藏侧边栏与全部操作入口。
- 测试与文档：token 工具/守卫/邮件正文/前端分享模式的单测与集成测试；更新评审通知渠道文档。

## 目录结构

### 新建

- `docs/comet/changes/review-share-token/specs/review-share-token/spec.md`（完整目标规格）
- `packages/db/src/migrations/1760000000021-ReviewShareToken.ts`
- `packages/kb-core/src/review-share-token.ts`（生成、哈希、校验、落库）
- `apps/api/src/auth/review-share.decorator.ts`
- `apps/web/src/share-token.ts`

### 修改

- `packages/db/src/entities/review.entity.ts`
- `packages/shared/src/notify/review-report.ts`
- `apps/api/src/reviews/review-result.ts`
- `apps/api/src/auth/sessions.guard.ts`
- `apps/api/src/reviews/reviews.controller.ts`
- `apps/worker/src/notify/notify.processor.ts`
- `apps/web/src/api.ts`、`apps/web/src/router.ts`、`apps/web/src/App.vue`
- `apps/web/src/views/ReviewDetailView.vue`、`apps/web/src/components/ReviewFilesPanel.vue`、`apps/web/src/components/ReviewCommentList.vue`
- 相关 `*.spec.ts` 与 `docs/kb-platform/review-workflow-guide.md`

### 删除

无。

### 明确不建

- 不建按收件人区分的 token、不建访问审计/统计。
- 不建 token 管理或吊销 UI。
- 不新增环境变量（有效期永久，无需配置）。
- 不把 token 放到 URL fragment。
- 不改评审可见性规则、状态机、AI 边界。

# Non-goals

- 不改变未带 token 的登录用户行为。
- 不改变评审结果邮件的收件人推导规则（仍由 `KB_SVN_AUTHOR_EMAIL_DOMAIN` 决定）。
- 不改指派、超时提醒、转派、批次通知等其它通知的链接与正文。
- 不开放评审列表、项目详情、代码浏览、通知、问答等任何其它页面或接口。
- 不允许分享访客发表/编辑/删除评论、表决、转派、重跑 AI 或触发同步。
- 不做 token 过期、吊销 UI、按人回收、访问计数。
- 不改变 `KB_WEB_BASE_URL` 未配置时「邮件无链接」的现状。

# Acceptance examples

- 项目配置了 email 渠道与 `KB_SVN_AUTHOR_EMAIL_DOMAIN`，一笔评审进入终态 → 邮件正文恰好为六行：`评审编号：#<id>（r<rev>）`、`仓库：项目「<名>」（<svn_url>）`、`变更范围：1 个提交 / <n> 个变更文件`、`审查人：<名单>[、AI 初审（<engine>）]`、`审查时间：<createdAt>[ → <decidedAt>]`、`审查结论：通过|需修改后通过`；末尾空行后是 `查看详情：<KB_WEB_BASE_URL>/reviews/<id>?token=<token>`。
- 同一封邮件不包含「【AI 审查意见】」「【人工审查意见】」「【风险与阻塞项】」任何一段。
- 无痕窗口打开邮件链接 → 直接渲染评审详情页：评审状态、变更文件清单、单文件 diff、AI/人工评论、影响面可见；不跳登录页；不显示侧边栏、返回列表、评论框、表决、转派、重新初审、编辑/删除、采纳、浏览源码入口。
- 无 cookie，携带该评审的 `X-Review-Share-Token` 请求 `GET /reviews/<id>`、`/comments`、`/files`、`/file-diff?path=` → 200。
- 同一 token 请求 `/reviews/<另一个 id>` 及其子接口 → 404「项目不存在」。
- 同一 token 请求 `POST /reviews/<id>/comments`、`/transition`、`/delegate`、`/ai-review`，或 `GET /reviews`、`GET /projects`、`GET /browse...`、`GET /auth/me` → 401（未登录）。
- 已登录但不在项目白名单的用户打开该邮件链接 → 读接口 200，页面为分享只读模式；不影响其站内正常权限。
- 伪造/篡改 token 打开页面 → 页面显示「链接无效或已失效」，不跳转登录页；对应接口 401。
- 打开链接后地址栏中的 `token` 被移除；同一标签页刷新仍能查看；关闭标签页后链接仍可从原邮件重新打开。
- 同一浏览器同一标签页先后打开两条评审的分享链接 → 两次各自只看对应评审，互不串用 token。
- 项目未配 email 渠道或发送失败 → admin 兜底站内信正文包含同样的「查看详情」链接。
- 未配 `KB_SVN_AUTHOR_EMAIL_DOMAIN` 时行为与现状一致（走平台用户映射，不生成 token）。
- 未配 `KB_WEB_BASE_URL` 时结果邮件与现状一致（不生成绝对链接）。

# Constraints and invariants

- token 形态 `kbr_` + 43 位 base64url（32 字节随机）；库内只存 `sha256(token)`，任何日志/审计不回显明文。
  明文只出现在邮件载荷与 admin 兜底站内信（仅 admin 可见，供人工转达，D6 的显式例外）。
- 一笔评审最多一个有效 token；终态唯一，结果邮件正常只发送一次。
- 分享 token 是这四个只读接口的权威凭据：有效 token + 路径 id 匹配即放行，不叠加项目白名单/转派参与人判定；路径 id 不匹配一律 404。
- token 对任何写接口、列表、项目/浏览/通知/问答/`/auth/me` 均无效。
- 分享页与登录页共用同一读 DTO，不改可见字段；DTO 本就不含邮件、凭据、内部备注。
- 入口只来自「评审结果报告邮件」；其它通知不生成 token。
- `products/` 只读原则不变。
- 现有登录用户的评审页行为逐字不变。

# Decisions

- D1（已确认）：采用评审级不透明 token（方案一），库内只存 sha256。
- D2（已确认）：token 永久有效，不设过期；重新生成或删除评审才失效。
- D3（已确认）：匿名访客可看完整只读页（状态、评论、变更文件、diff、影响面）。
- D4（已确认）：token 对上述四个只读接口是权威凭据，即使请求带平台会话也生效；前端带 token 打开一律进入分享只读模式。
- D5（已确认）：邮件正文只保留用户指定的六行；删除 AI 意见、人工意见、风险与阻塞项三段；AI 引擎名仍并入「审查人」。
- D6（已确认）：邮件兜底（无渠道/发送失败）给 admin 的站内信补「查看详情」链接。
- D7（已确认）：地址栏 token 读取后移除，按评审存入 `sessionStorage`；axios 按请求 URL 中的 `/reviews/<id>` 匹配 token，多个分享链接互不覆盖。
- D8（已确认）：分享模式隐藏侧边栏与全部写操作/站内跳转；401 不跳登录，显示链接无效提示。
- D9（已确认）：影响面使用详情接口返回的 `impact`；为 null 时显示「尚未计算」，不额外放行 `/projects/.../impact`。

- D10（最终确认，2026-12-03）：用户确认目标、范围、关键决定 D1–D9、验收示例与非目标，进入 Build。

# Open questions

无。

# Verification expectations

- 单测：token 生成/哈希/校验、报告正文六行与无意见段、结果通知载荷 URL、守卫矩阵（有效/无效 token、id 不匹配、写接口拒绝、会话无权限 + token 通过）、worker 兜底站内信含链接、前端 share-token 匹配与路由旁路。
- 集成测试：迁移落列与索引；匿名 curl 四接口 200、换 id 404、无 token 401、写接口 401。
- 前端走查：无痕窗口打开分享链接的只读渲染、地址栏 token 移除、刷新保持、401 不跳登录、操作按钮全隐藏。
- 回归：现有登录用户进入评审页的读写路径不变。
