# review-share-token

评审终止后，结果邮件里提供一个带 token 的评审详情链接。链接自带只对**这一条评审**有效的凭据，收件人无需登录即可只读查看该评审页；token 不能访问任何其它评审、页面或接口。邮件正文同时精简为固定的六行摘要。

## 结果邮件

- 只有「评审结果报告邮件」这条链路生成分享 token；指派、超时提醒、转派、批次通知等其它通知不生成、不携带 token。
- 邮件正文固定为六行，顺序与措辞如下：
  1. `评审编号：#<reviewId>（r<revision>）`
  2. `仓库：项目「<projectName>」（<svnUrl>）`
  3. `变更范围：1 个提交 / <changedFiles> 个变更文件`
  4. `审查人：<被指派评审人用户名>[、…][、AI 初审（<aiEngine>）]`；名单为空时写 `（无）`
  5. `审查时间：<createdAt ISO>[ → <decidedAt ISO>]`
  6. `审查结论：通过`（`rejected` 时为 `需修改后通过`）
- 正文不再输出「【AI 审查意见】」「【人工审查意见】」「【风险与阻塞项】」及任何逐条意见、统计、表态明细。
- 邮件标题保持现有口径：`代码 Review 报告：项目「<名>」r<rev> <结论>`。
- 邮件渠道在正文之后追加空行与 `查看详情：<绝对链接>`；`KB_WEB_BASE_URL` 未配置时不生成链接，行为与现状一致。

## 分享 token

- 形态：`kbr_` + 43 位 base64url（32 字节随机）。
- 库内只存 `sha256(token)` 十六进制与创建时间。明文写入面只有两处：生成时进入邮件载荷；
  邮件渠道缺失/发送失败时进入 **admin 兜底站内信正文**（供人工转达，仅 admin 可读）。
  不得写入日志、审计或任何非 admin API 响应。
- 一笔评审最多一个有效 token；结果邮件正常只发送一次。若同一评审再次走到结果回流，新 token 覆盖旧哈希，旧链接失效。
- token **永久有效**，不设过期时间；评审被删除时其 token 一并失效。
- 链接形态：`<KB_WEB_BASE_URL>/reviews/<reviewId>?token=<token>`。

## 访问凭据

- 分享请求通过请求头 `X-Review-Share-Token` 携带 token（不通过每次 API 请求的查询参数传递）。
- 仅以下四个只读接口接受分享 token：
  - `GET /reviews/:id`
  - `GET /reviews/:id/comments`
  - `GET /reviews/:id/files`
  - `GET /reviews/:id/file-diff?path=`
- 校验规则：token 存在且哈希命中、评审行存在、路径中的 `:id` 等于 token 绑定的评审 id → 以访客身份放行。
- **token 是这四个接口的权威凭据**：即使请求同时携带平台会话，只要 token 有效且 id 匹配就放行，不叠加项目白名单或转派参与人判定；前端带 token 打开时一律呈现分享只读模式。
- 路径 id 与 token 不匹配 → 404「项目不存在」，与评审不可见同形，不泄露其它评审存在性。
- token 缺失、格式错误、未命中或评审已删除 → 401「未登录」；不区分具体失败原因，不泄露存在性。
- 分享 token 对其它任何接口一律无效：写接口（评论增改删、表决、转派、重跑 AI）、评审列表、项目/产品、代码浏览、历史、通知、问答、PAT、`GET /auth/me` 均返回 401。
- 无 token 的请求完全沿用现有会话鉴权与可见性规则。

## 分享只读页

- 前端在 `/reviews/:id` 检测 URL 查询参数 `token`：读取后按 `reviewId` 存入 `sessionStorage`，并用替换历史记录的方式移除地址栏中的 token；同一标签页刷新仍可继续查看。
- 同一浏览器先后打开多条评审的分享链接时，token 按 `reviewId` 各自保存，请求按 URL 中的 `/reviews/<id>` 匹配对应 token，互不覆盖、互不串用。
- 携带分享 token 的评审页跳过登录态检查与 `/auth/me` 请求；接口 401 不跳转登录页，而是显示「链接无效或已失效」。无 token 打开同一路由时行为与现状一致。
- 分享模式隐藏侧边栏、返回列表与所有站内跳转；隐藏全部写操作入口：评论表单与行内「＋」、采纳 AI、表态、转派、重新初审、编辑/删除评论、浏览源码。
- 分享模式仍展示评审状态、审查人与表态结果、AI/人工评论、变更文件清单、单文件 diff、影响面。影响面直接使用详情接口返回的 `impact`；为 `null` 时显示「尚未计算」，不额外调用 `/projects/:id/commits/:rev/impact`。
- 分享模式不改变读 DTO 字段；页面所见内容与登录用户一致，仅操作与导航被隐藏。

## 兜底与失败结果

- 项目未配置 email 渠道或邮件发送重试耗尽时，worker 给 admin 的兜底站内信正文包含同样的「查看详情」链接。
- 收件人地址仍由 `KB_SVN_AUTHOR_EMAIL_DOMAIN` 推导；未配置该变量时不走邮件路径、不生成 token，行为与现状一致。
- 未配置 `KB_WEB_BASE_URL` 时不生成链接，也不在邮件里出现裸评审路径。
- 分享页请求失败不改变任何服务端状态，不写任何业务数据。

## 数据

- `reviews` 表新增可空列 `share_token_hash TEXT`、`share_token_created_at TIMESTAMPTZ`；对非空 `share_token_hash` 建部分唯一索引。
- 存量评审两列为 `NULL`，表示没有分享链接；不生成、不影响现有页面与通知。

## 不变约束

- 登录用户的评审列表、详情、评论、表决、转派、AI 重跑行为逐字不变。
- 评审可见性规则、状态机、多票聚合、AI 只写评论的边界不变。
- 分享 token 不赋予任何写权限，不改变 `reviews.status`。
- `products/` 工作副本只读原则不变。
- 不新增环境变量、不改邮件收件人推导规则、不改其它通知链路。

## 验收示例

1. 配置 email 渠道与 `KB_SVN_AUTHOR_EMAIL_DOMAIN`，评审 r4156（23 个变更文件，指派 wushichuan，AI 引擎 llm-rag）终态通过 → 邮件正文为六行，AI 段/人工段/风险段均不存在，末尾「查看详情」为 `<base>/reviews/12?token=kbr_…`。
2. 无 cookie 携带该 token 请求 `GET /reviews/12`、`/reviews/12/comments`、`/reviews/12/files`、`/reviews/12/file-diff?path=...` → 全部 200。
3. 同一 token 请求 `/reviews/13` 及其子接口 → 404；请求 `POST /reviews/12/comments`、`/reviews/12/transition`、`/reviews/12/delegate`、`/reviews/12/ai-review`、`GET /reviews`、`GET /projects`、`GET /auth/me` → 401。
4. 已登录但不在项目白名单的用户打开邮件链接 → 四个读接口 200，页面为分享只读模式。
5. 随意修改 token 的一位 → 四个接口 401；页面显示「链接无效或已失效」，不跳登录页。
6. 无痕窗口打开链接 → 页面不跳登录；侧边栏与所有操作按钮不出现；文件清单可展开、单文件 diff 可加载。
7. 地址栏 token 被移除；同一标签页刷新后仍能查看；再打开另一条评审的分享链接，两者内容互不串用。
8. 项目无 email 渠道 → admin 兜底站内信包含「查看详情」链接。
9. 未配置 `KB_WEB_BASE_URL` → 邮件与现状一致，不带链接。
10. 登录用户从评审列表进入评审页 → 行为与改动前一致，无任何只读限制。
