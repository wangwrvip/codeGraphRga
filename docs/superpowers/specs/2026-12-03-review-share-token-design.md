# 评审邮件免登录查看（review-share-token）设计

日期：2026-12-03

## 背景与目标

评审进入终态后，平台会把结果邮件发给 SVN 提交人（`KB_SVN_AUTHOR_EMAIL_DOMAIN` 规则推导邮箱）。
当前邮件里的「查看详情」是裸链接 `KB_WEB_BASE_URL/reviews/<id>`，收件人没有平台账号，点开只会被
前端路由守卫和 API 的 `SessionsGuard` 一起踢到登录页。

目标：**邮件里的链接自带 token，收件人无需登录即可查看该评审页的完整只读内容；token 只能访问它
绑定的那一条评审，其他所有页面和接口仍然不可用。**同时把结果邮件正文精简为用户指定的六行
（评审编号、仓库、变更范围、审查人、审查时间、审查结论），不再附带 AI/人工意见和风险明细。

## 已定决策

- 方案一：**评审级不透明 token**（`kbr_` + 256 位随机数），库内只存 sha256。
- **永久有效**：不设过期时间；失效只能靠重新生成（轮换 hash）或删除评审。
- 匿名访客可看**完整只读页**：评审状态、变更文件清单、单文件 diff、AI/人工意见、影响面；所有
  写操作与站内导航隐藏且接口拒绝。
- 每笔评审一个 token；终态只发生一次，因此在发信时生成一次即可（不保存明文，无法重发同一 token）。
- 只有「评审结果报告邮件」带 token；指派、超时提醒、转派、批次通知等站内信/邮件维持原样。
- **token 对 4 个只读接口是权威凭据**：即使浏览器带着平台会话，只要请求带了该评审的有效 token，
  就按 guest 只读放行，不再叠加项目白名单/转派参与人判定。收件人恰好是「有账号但无权访问该项目」
  的人时，邮件链接仍然可用；从前端看，带 token 打开一律是分享只读模式。
- 分享页 DTO 与登录用户完全一致（含审查人用户名等展示字段）；接受数值用户 id 一并可见，
  但邮件、凭据、内部备注本就不在 DTO 中。

## 非目标

- 不做按收件人区分的 token、不做访问审计与「谁看过」统计。
- 不做管理端 token 吊销 UI；需要吊销时重新发信（轮换）即可。
- 不把评审页变成真正公开页面：无 token 时行为与今天完全一致。
- 不改评审可见性规则（转派评审、项目白名单）对登录用户的语义。

## 总体设计

### 1. 数据

迁移 `packages/db/src/migrations/1760000000021-ReviewShareToken.ts`，在 `reviews` 上追加两列
（additive、nullable，存量行天然 NULL = 无分享链接）：

```sql
ALTER TABLE reviews ADD COLUMN share_token_hash TEXT;
ALTER TABLE reviews ADD COLUMN share_token_created_at TIMESTAMPTZ;
CREATE UNIQUE INDEX ux_reviews_share_token_hash ON reviews(share_token_hash)
  WHERE share_token_hash IS NOT NULL;
```

`packages/db/src/entities/review.entity.ts` 同步两个字段（`shareTokenHash`、`shareTokenCreatedAt`）。
回滚 = 删索引、删两列。

### 2. token 生成与邮件

新增 `packages/kb-core/src/review-share-token.ts`（沿用 `pat.ts` 的形态，避免在 api/worker 各写一份）：

```ts
export function generateShareToken(): string;            // 'kbr_' + randomBytes(32).base64url
export function hashShareToken(token: string): string;   // sha256 hex
export async function verifyShareToken(ds, token): Promise<number | null>; // → reviewId
```

`apps/api/src/reviews/review-result.ts` 的 `reportByEmail` 在拼报告前生成并落库：

```ts
const token = await rotateShareToken(ds, review.id); // UPDATE reviews SET share_token_hash=..., share_token_created_at=now()
const msg = renderReviewReport(input, { detailUrl: `${webBaseUrl}/reviews/${review.id}?token=${token}` });
```

`renderReviewReport`（`packages/shared/src/notify/review-report.ts`）：

- 删除「AI 审查意见」「人工审查意见」「风险与阻塞项」三段及其统计/明细函数；
- 正文只保留六行，顺序与措辞按用户给定样例（`审查结论` 沿用现有术语：通过 / 需修改后通过）；
- `ReviewReportOpts` 由 `webBaseUrl` 改为可选的 `detailUrl`（api 侧负责拼绝对链接；纯函数不碰
  token 生成），`url` 仍是邮件渠道追加「查看详情：…」的那一行。

结果：邮件正文为

```
代码 Review 报告：项目「X」r15412 通过            ← 标题（Subject）

评审编号：#125（r15412）
仓库：项目「X」（https://…/svn/…/X）
变更范围：1 个提交 / 49 个变更文件
审查人：wushichuan、AI 初审（llm-rag）
审查时间：2026-12-03T03:45:05.715Z → 2026-12-03T07:00:10.946Z
审查结论：通过

查看详情：http://…/reviews/125?token=kbr_…
```

邮件渠道缺失或发送失败时，worker 会退化为给 admin 写站内信（`reportEmailFallback`）。该兜底信
原本只带 `markdown`，这里补上 `msg.url`（`查看详情：…`），否则 token 在兜底路径上丢失。

### 3. API：token 只放行 4 个只读接口

新增装饰器 `apps/api/src/auth/review-share.decorator.ts`：

```ts
export const REVIEW_SHARE_KEY = 'reviewShareAccess';
export const ReviewShareAccess = () => SetMetadata(REVIEW_SHARE_KEY, true);
```

`SessionsGuard` 增加一个受控例外（**token 优先于会话**，不论请求是否带 `session.userId`）：

1. 路由带 `@ReviewShareAccess()` 元数据；
2. 读请求头 `x-review-share-token`，`verifyShareToken` 命中且评审行存在；
3. 从路由参数取 `id`（`req.params.id`，`Number()` 后比较），不等则 404「项目不存在」；
4. 通过则挂 `req.reviewGuest = { reviewId }` 并放行；会话存在时仍按原逻辑挂 `req.user`（写接口
   与页面其它逻辑不受影响），但读接口的可见性判定以 guest 为准；
5. 无 token 时完全走原有会话逻辑，行为不变。

只有以下 4 个 GET 处理器加 `@ReviewShareAccess()`：

| 接口 | 用途 |
|---|---|
| `GET /reviews/:id` | 评审详情（含 changedFiles、impact、表态） |
| `GET /reviews/:id/comments` | AI/人工意见 |
| `GET /reviews/:id/files` | 变更文件清单 |
| `GET /reviews/:id/file-diff?path=` | 单文件 diff |

`reviews.controller.ts` 中这 4 处把 `assertReviewVisible(id, req.user)` 换成
`assertReviewReadable(req, id)`：`req.reviewGuest` 存在时只校验 `reviewId === id`，否则沿用现有
`assertReviewVisible`。**写接口、列表、`GET /reviews/:id/diff`（旧端点）、影响面、项目/浏览/通知
一律不加元数据**，guest 无会话即 401。`GET /auth/me` 也不放行（分享模式前端不调用）。

### 4. 前端：分享模式

- 新增 `apps/web/src/share-token.ts`：从 `route.query.token` 读取、按 reviewId 存
  `sessionStorage`（try/catch），并暴露 `tokenForReview(reviewId)`；读取后用
  `history.replaceState` 或 `router.replace` 去掉地址栏里的 token。不同评审的 token 各自独立，
  同一标签页先后打开多条分享链接互不覆盖。
- `apps/web/src/api.ts`：请求拦截器从 `config.url` 解析 `/reviews/(\d+)`，命中已存 token 时加
  `X-Review-Share-Token`（只对评审读接口带，列表等其他请求不带）；响应拦截器在分享模式下
  **401 不跳 `/login`**，改为把错误交给页面显示「链接无效或已失效」。
- `apps/web/src/router.ts`：`/reviews/:id` 带 token（或该 id 已存 token）时跳过 `/auth/me`；
  其他路由不变。`/reviews` 列表仍要求登录。
- `apps/web/src/App.vue`：分享模式下不渲染侧边栏、不调用 `ensureAuthState`，只留页面主体
  （可加一条「通过邮件链接查看，仅限本评审」提示）。
- `ReviewDetailView.vue`：识别分享模式后跳过 `loadMe`、`loadImpact`（详情接口已带 `impact`；
  为 null 时按「尚未计算」展示，与当前首屏表现一致），并隐藏全部操作入口：评论表单/行内评论、
  采纳 AI、表决、转派、重新初审、编辑/删除评论、返回列表。`PageHeader` 的返回按钮改为不导航。
- `ReviewFilesPanel.vue`：分享模式隐藏「↗ 浏览源码」跳转（该路由未登录）。
- `ReviewCommentList.vue`：分享模式隐藏编辑/删除/采纳按钮。
- 已登录用户点开带 token 的链接同样进入分享只读模式（服务端有会话时仍按会话鉴权，页面只是
  更保守）；不影响他们从站内正常进入评审页。

### 5. 安全与边界

- token 256 位随机，不可枚举；库内只存 sha256，泄露数据库拿不到可用 token。
- token 作用域在守卫层硬绑定 `:id`，换 id 一律 404；只挂 4 个只读 GET，越权面明确可枚举。
- 地址栏 token 会被读取后移除；建议 `ops/nginx.conf` 对 `/reviews` 响应加
  `Referrer-Policy: no-referrer`，避免 Referer 泄露。access log 可能记录首次 URL 的 token（已定
  决策，接受；如需消除可后续改 `#` 片段方案）。
- 每次发结果邮件轮换 token，旧链接失效；评审被删除则两列随行消失，链接自然失效。
- 分享模式不改变任何服务端可见性规则：guest 只有「这条评审」这一种身份。

## 备选方案

- **HMAC 无状态签名链接**：不用迁移、实现更小，但无法单条吊销、密钥轮换作废全部旧链接，且
  用户已选不透明 token。
- **token 换取受限 guest 会话**：可复用 cookie，但要把 guest 角色与作用域铺进所有接口鉴权，
  改动面与漏权风险最大，不采用。

## 验证

1. `pnpm test:unit`：新增/更新 `packages/shared/src/notify/review-report.spec.ts`（六行正文、
   无意见段、detailUrl 输出）、`packages/kb-core` token 单测、`apps/api` 守卫矩阵单测
   （带 token 读 4 接口 200；换 id 404；写接口 401；无 token 401；**带会话但无项目权限 + 有效
   token → 200**）、worker 兜底站内信含链接。
2. 迁移：`pnpm migrate` 后确认两列与部分唯一索引；`pnpm migrate` 回滚脚本可用。
3. 本地联调（dev）：给一笔已终态评审手工写 token → 无 cookie 用 `curl -H 'x-review-share-token: …'`
   访问 4 个接口，并验证第 5 个（如 `/reviews/:id/diff`、`/projects`）返回 401。
4. 前端：无痕窗口打开 `/reviews/<id>?token=…`，确认无登录跳转、侧边栏/操作按钮消失、文件
   diff 可展开、地址栏 token 被移除；打开 `/reviews` 或刷新无 token 仍回登录页。
5. 邮件：用测试 SMTP 或单测断言正文恰好六行 + 「查看详情」带 token，且无 AI/人工意见段。

## 风险

- `SessionsGuard` 是全局安全入口，新增分支必须保持「失败关闭」：元数据缺失、token 非法、
  id 不匹配都返回 401/404，不能因为异常降级为放行。
- 前端 401 拦截器是全局的，分享模式必须显式旁路，否则首次请求失败会把访客弹到登录页。
- 结果邮件重发会轮换 token，之前收到的旧邮件链接失效。终态唯一，正常只发一次；这是对「不保存
  token 明文」的取舍。如需「多链接并存」，后续再升级为独立 token 表。
