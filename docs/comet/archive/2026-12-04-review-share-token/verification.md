---
generated_from_state_version: 14
---

# 验证

## 当前结果

- 结果: **已归档**
- 验证情况: **已完成检查，验证结果已确认**
- 目标周期: 2
- 迭代: 1
- 验证器尝试次数: 1
- 完成时间: 2026-12-04T00:06:36.948Z
- 摘要: 本轮只读复核确认 A3 已修复（DiffViewer 行内回复/编辑器门控 + postComment 分享模式拦截），spec/brief 已明确 admin 兜底站内信为 token 明文例外，实体字段 select:false 与名单排序已落地。pnpm test:unit 150 文件/1669 用例全绿，pnpm -r build 与 web vue-tsc 构建通过；A1–A13 全部成立，未发现新的真实缺陷。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | 项目配置了 email 渠道与 `KB_SVN_AUTHOR_EMAIL_DOMAIN`，一笔评审进入终态 → 邮件正文恰好为六行：`评审编号：#<id>（r<rev>）`、`仓库：项目「<名>」（<svn_url>）`、`变更范围：1 个提交 / <n> 个变更文件`、`审查人：<名单>[、AI 初审（<engine>）]`、`审查时间：<createdAt>[ → <decidedAt>]`、`审查结论：通过\|需修改后通过`；末尾空行后是 `查看详情：<KB_WEB_BASE_URL>/reviews/<id>?token=<token>`。 | renderReviewReport 只产出固定六行；review-result 生成 kbr_ token 并拼 /reviews/<id>?token=；邮件渠道追加空行+查看详情；单测逐字断言六行与链接形态，pnpm test:unit 150 文件/1669 用例全绿。 |
| A2 | passed | brief.md | 同一封邮件不包含「【AI 审查意见】」「【人工审查意见】」「【风险与阻塞项】」任何一段。 | renderReviewReport 已删除 AI/人工/风险三段，reportByEmail 不再查询 review_comments/review_verdicts；单测断言三个段标题均不存在且正文按换行恰为 6 段。 |
| A3 | passed | brief.md | 无痕窗口打开邮件链接 → 直接渲染评审详情页：评审状态、变更文件清单、单文件 diff、AI/人工评论、影响面可见；不跳登录页；不显示侧边栏、返回列表、评论框、表决、转派、重新初审、编辑/删除、采纳、浏览源码入口。 | 上轮缺陷已修复：DiffViewer 在 commentable=false 时不渲染「评论这一行」与内联编辑器行，openEditor/submitEditor/canInlineEdit 直接拒绝；ReviewDetailView.postComment 在 shareMode 下不发写请求。新增接线断言覆盖五处门控；其余入口（侧栏/返回/表决/转派/重跑/采纳/编辑删除/浏览源码/影响面跳转）均隐藏。 |
| A4 | passed | brief.md | 无 cookie，携带该评审的 `X-Review-Share-Token` 请求 `GET /reviews/<id>`、`/comments`、`/files`、`/file-diff?path=` → 200。 | 四个 GET 标 @ReviewShareAccess，SessionsGuard 先验 x-review-share-token，命中且 id 匹配即挂 reviewGuest 放行；assertReviewReadable 对 guest 只校验绑定 id；守卫单测覆盖有效 token + id 匹配 → 200/true。 |
| A5 | passed | brief.md | 同一 token 请求 `/reviews/<另一个 id>` 及其子接口 → 404「项目不存在」。 | 守卫在 token 有效但路径 id 不等时抛 404「项目不存在」；控制器再兜一层同形 404；单测对应用例通过。 |
| A6 | passed | brief.md | 同一 token 请求 `POST /reviews/<id>/comments`、`/transition`、`/delegate`、`/ai-review`，或 `GET /reviews`、`GET /projects`、`GET /browse...`、`GET /auth/me` → 401（未登录）。 | 只有四个只读 GET 带分享元数据；写接口、列表、/projects、/browse、/auth/me 无该元数据，无会话即 401；单测覆盖「未标 @ReviewShareAccess 时 token 无效 → 401」。 |
| A7 | passed | brief.md | 已登录但不在项目白名单的用户打开该邮件链接 → 读接口 200，页面为分享只读模式；不影响其站内正常权限。 | token 分支在会话/用户查询之前返回，已登录但无项目白名单的用户带有效 token 时按 guest 放行四个读接口；前端 shareMode 跳过 /auth/me；A3 修复后页面不再存在写入口。 |
| A8 | passed | brief.md | 伪造/篡改 token 打开页面 → 页面显示「链接无效或已失效」，不跳转登录页；对应接口 401。 | 伪造 token 查无 → 无会话 401；api.ts 在分享模式 401 不跳登录；详情加载失败显示「链接无效或已失效」；接线测试对 401 旁路与文案做源码断言。 |
| A9 | passed | brief.md | 打开链接后地址栏中的 `token` 被移除；同一标签页刷新仍能查看；关闭标签页后链接仍可从原邮件重新打开。 | onMounted 的 stripShareTokenQuery 用 router.replace 删除 token；路由守卫按 reviewId 存 sessionStorage，刷新时读取放行；接线测试断言 delete query.token 与 router.replace。 |
| A10 | passed | brief.md | 同一浏览器同一标签页先后打开两条评审的分享链接 → 两次各自只看对应评审，互不串用 token。 | token 以 kb.reviewShareToken.<id> 分键存 sessionStorage + 内存 Map；shareTokenForRequest 按 URL 的 /reviews/(\d+) 精确匹配；单测断言 125/126 互不覆盖、列表/项目接口不带 token。 |
| A11 | passed | brief.md | 项目未配 email 渠道或发送失败 → admin 兜底站内信正文包含同样的「查看详情」链接。 | reportEmailFallback 在 msg.url 存在时追加「查看详情」；单测断言 admin 兜底 body 含带 token 链接。spec/brief 已把明文进入 admin-only 站内信写成 D6 显式例外。 |
| A12 | passed | brief.md | 未配 `KB_SVN_AUTHOR_EMAIL_DOMAIN` 时行为与现状一致（走平台用户映射，不生成 token）。 | 未配 KB_SVN_AUTHOR_EMAIL_DOMAIN 时仍走原平台用户映射 direct 路径，不生成 token；原有分流与 author-unmapped 单测通过。 |
| A13 | passed | brief.md | 未配 `KB_WEB_BASE_URL` 时结果邮件与现状一致（不生成绝对链接）。 | 未配 KB_WEB_BASE_URL 时不生成 token、不落库、邮件载荷无 url；单测断言无 UPDATE reviews 且 url 为 undefined。 |

## 检查

_没有记录 Runtime 检查。_

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- pnpm test:unit: passed — 150 个测试文件 / 1669 条用例全部通过
- pnpm -r build: passed — shared/kb-core/db/api/worker/mcp/web 全部构建与类型检查通过
- pnpm migrate: passed — 迁移 1760000000021-ReviewShareToken 在本地 PG 成功执行（两列 + 部分唯一索引）
- 真实 API curl 矩阵: passed — 四只读接口 200；换评审 404；无/坏 token 401；列表/auth-me/写接口 401；登录无权限用户无 token 404、带 token 200
- 已知限制: 本机无 headless 浏览器，分享页未做真实浏览器渲染走查；由 vue-tsc 构建与源码接线测试覆盖，人工浏览器走查留待部署后确认。
- 已知限制: 首次带 token 的 URL 可能出现在反代访问日志（已接受），前端读取后即从地址栏移除。
- 已知限制: SPA 内直接切换 /reviews/:id 会复用详情组件（邮件链接均为整页加载，不触发）；已在风险中记录。
- 已知限制: 邮件兜底 admin 站内信正文会含明文 token（仅 admin 可见，spec 已列为 D6 的显式例外）。

## 阻塞项

_无。_

## 风险与跳过的工作

- SPA 内直接切换 /reviews/:id 会复用详情组件（reviewId/shareMode 在 setup 期固化），可能沿用上一条评审状态；邮件链接实际为整页加载，不触发验收路径。
- A4–A7 本轮依赖守卫/控制器代码审查 + sessions.guard.spec.ts，未启动真实 API/DB 做匿名 curl；仓库内没有针对分享 token 的 *.int.spec.ts。
- 无效 token 若同时存在可访问该评审的有效会话，会回落到会话正常打开而非显示「链接无效或已失效」；符合既定设计。
- admin 兜底站内信 body 含明文 token（GET /notifications 仅 admin 可见）；已在 spec/brief 写成 D6 显式例外。
- 兜底信先按 INBOX_MAX_BODY 裁剪正文再追加「查看详情」，极端超长报告可能把链接裁掉；常规六行摘要远低于上限。
- 已登录评审人在某标签页打开分享链接后，该评审 token 会留在 sessionStorage 并持续呈现只读分享模式（同标签页无退出入口），属既定设计取舍。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | recovery | — | Observed implementation write before apps/web/src/components/DiffViewer.vue | 2026-12-03T09:53:18.230Z |
| 1 | 2 | 0 | recovery | — | Native Shape artifacts changed | 2026-12-03T09:56:08.477Z |
| 2 | 1 | 1 | pass | — | 本轮只读复核确认 A3 已修复（DiffViewer 行内回复/编辑器门控 + postComment 分享模式拦截），spec/brief 已明确 admin 兜底站内信为 token 明文例外，实体字段 select:false 与名单排序已落地。pnpm test:unit 150 文件/1669 用例全绿，pnpm -r build 与 web vue-tsc 构建通过；A1–A13 全部成立，未发现新的真实缺陷。 | 2026-12-04T00:06:36.948Z |



## 结论

本轮只读复核确认 A3 已修复（DiffViewer 行内回复/编辑器门控 + postComment 分享模式拦截），spec/brief 已明确 admin 兜底站内信为 token 明文例外，实体字段 select:false 与名单排序已落地。pnpm test:unit 150 文件/1669 用例全绿，pnpm -r build 与 web vue-tsc 构建通过；A1–A13 全部成立，未发现新的真实缺陷。
