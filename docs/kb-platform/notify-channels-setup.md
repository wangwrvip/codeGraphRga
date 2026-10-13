# 通知渠道配置手册（企微 / 钉钉 / 邮件）

本手册面向**管理员**，讲清三件事：怎么把三种渠道配到项目上、投递失败时会发生什么、
以及凭据与静默时段的运维口径。

对应能力：`svn-commit-notify-review`（tasks.md 3.1–3.3、6.3）。渠道实现落在
`packages/shared/src/notify/channels/`，api 与 worker 共用同一份实现（含同一份 `verifyConfig`），
不存在两套校验口径。

---

## 一、先分清三层配置

| 层 | 存哪 | 谁配 | 配什么 |
|---|---|---|---|
| **渠道凭据**（项目级） | `notification_channels`（AES-256-GCM 密文） | admin | 企微 corpid/corpsecret/agentid、钉钉 webhook/secret、SMTP host/port/凭据 |
| **用户投递地址**（用户级） | `user_notify_prefs` | 每个用户自己 | 企微 userid / 钉钉手机号 / 邮箱地址 |
| **静默时段**（项目级） | `projects.quiet_hours`（jsonb） | admin | `{from, to, tz}` |

一条通知能推到某人，必须**同时**满足：项目启用了该渠道、该用户在那个渠道上配了地址、
且此刻不在静默时段（`info` 级才受限，`alert` 不受限）。

> ⚠ **渠道凭据与用户地址是两张表、两个接口，不得混同**。
> 渠道接口永远只回掩码（`{kind, enabled, maskedHint, configured}`），
> 用户偏好接口只回用户自己填的地址本身（那不是凭据）。

---

## 二、管理入口：目前是 REST，没有管理端页面

渠道配置至今**没有管理端 UI**（web 端已有项目列表/详情、检索/浏览/历史、问答、评审、
订阅设置、通知中心与个人设置等页面，均不含渠道凭据配置）。因此下面的操作目前用 `curl`
（或任意 HTTP 客户端）完成，**必须带管理员会话 cookie**（整类 `@Roles('admin')`）。

另：用户侧的**投递地址**在「订阅设置」页（`/settings/subscriptions`）自助填写，**当前仅提供
邮箱输入**（企微/钉钉渠道暂屏蔽、后端实现保留，恢复启用后输入框重新可见）——那属于第一节
第二层的用户地址，与本节的渠道凭据是两张表、两个接口。

| 方法 | 路径 | 作用 |
|---|---|---|
| `GET` | `/admin/projects/:id/channels` | 列出三种 kind 的配置状态（未配置的返回 `configured:false`） |
| `PUT` | `/admin/projects/:id/channels/:kind` | 写入/覆盖配置（body：`{config:{…}, enabled?:boolean}`） |
| `DELETE` | `/admin/projects/:id/channels/:kind` | 删除配置（幂等，删不存在的也 204） |
| `POST` | `/admin/projects/:id/channels/:kind/test` | **测试发送**：按已存配置真发一条固定消息 |

`kind ∈ {wecom, dingtalk, email}`。

**写配置不拦截坏配置**：`PUT` 只做「明文形状归一 + 落库加密」，
若 `verifyConfig` 判出问题会写一条**只带 kind、不带任何配置值**的 warn 日志，然后照常保存。
理由：契约把「可用性判定」放在**测试发送**与 **worker 装配**两处，写入口只负责存储。
但这带来一个必须知道的后果——`GET …/channels` 的 `configured:true` **只说明「有配置」，
不说明「配置正确」**。所以：**配完必须点一次测试发送**。

### 测试发送

```
POST /admin/projects/3/channels/wecom/test
Content-Type: application/json

{ "address": "zhangsan" }
```

- **`address` 必填**：测试消息**不会**替你从用户偏好里挑收件人，必须显式给一个投递标识
  （企微 userid / 钉钉手机号 / 邮箱地址）。缺少时返回 `{ok:false, error:"缺少接收地址"}`。
- 它做两步：`verifyConfig` 轻校验（不发网络请求，只判字段齐不齐、形状对不对）→ **真发一条**
  `「知识库通知渠道测试」`。
- **失败不抛 5xx**，而是以 `{ok:false, error}` 返回（管理端要展示可读原因）。
  未知 kind 与缺少 `address` 才是 400。
- 失败原因只透出渠道实现固定构造的文案（只含响应码 / errcode）；
  其余异常一律折叠成「渠道发送失败，请查看服务端日志」——远端可控文本（SMTP 应答行、
  企微/钉钉 errmsg）**不会**回给前端。

`404` 表示项目不存在；`{ok:false, error:"未配置该渠道"}` 表示该项目下没有该 kind 的配置行。

---

## 三、企业微信（自建应用）

### 3.1 拿三件套

在企业微信管理后台：

1. **corpid** —— 「我的企业 → 企业信息」页最下方的**企业 ID**（形如 `ww1a2b3c4d5e6f7g8`）。
2. **创建自建应用** —— 「应用管理 → 应用 → 自建 → 创建应用」，填名称与 logo。
3. **agentid** —— 应用详情页顶部的 **AgentId**（数字）。
4. **corpsecret** —— 应用详情页的 **Secret**，点「查看」并按要求在手机端确认后可见。

### 3.2 可见范围（否则消息发不出去）

应用详情页的「**可见范围**」决定哪些成员能收到该应用的消息。**不在可见范围内的 userid 会发送失败**
（企微返回非 0 errcode），而平台侧只会把这次失败记成一条 `notify/error` 审计并降级站内信——
所以配完渠道后请先确认：**收件人本人在这条可见范围里**。

### 3.3 平台的配置形状

```json
{ "config": { "corpid": "ww1a2b3c4d5e6f7g8", "corpsecret": "<应用 Secret>", "agentid": "1000002" }, "enabled": true }
```

- `agentid` 允许传字符串或数字，落库前统一转字符串。
- 走 `https://qyapi.weixin.qq.com/cgi-bin`：`gettoken` 换 access_token 后调 `message/send`
  发 **markdown** 消息（`touser` = 用户在 `me/notify-prefs` 里填的 **userid**）。
- access_token 在进程内有缓存（过期前复用），不每次现换。

### 3.4 掩码

`maskedHint` 形如 `corpid=ww1***, agentid=100***`——**corpsecret 永远不出现**（连打码形式也不出现）。

---

## 四、钉钉（自定义机器人）

### 4.1 拿 webhook

在目标群 → 「群设置 → 智能群助手 → 添加机器人 → 自定义」→ 安全设置里勾选一种，
创建后复制 **Webhook 地址**（形如
`https://oapi.dingtalk.com/robot/send?access_token=xxxxx`）。

### 4.2 加签（可选但推荐）

安全设置里若勾了「**加签**」，会同时给你一个以 `SEC` 开头的 **secret**。
平台实现了官方加签口径：

```
timestamp = 当前毫秒时间戳
sign      = base64(hmacSHA256(secret, `${timestamp}\n${secret}`))
最终 URL  = webhook + (&|?)timestamp=…&sign=…
```

**配了 secret 就会加签**；`webhook` 里已带 `?` 时用 `&` 拼接。

> 注意：自定义机器人还有「IP 白名单」「关键词」两种安全设置。
> 平台**不实现关键词注入**——若你的机器人只勾了「自定义关键词」，请在关键词里包含
> 通知标题里固定出现的词（如项目名），否则钉钉会拒收。

### 4.3 平台的配置形状

```json
{ "config": { "webhook": "https://oapi.dingtalk.com/robot/send?access_token=xxx", "secret": "SECxxx" }, "enabled": true }
```

发 **markdown** 消息。`secret` 可省略（不加签）。

### 4.4 掩码

`maskedHint` 只露 access_token 的前后各 3 位（`...access_token=abc***xyz`）；
token 短于 7 位时整体打码。**secret 从不出现**。

---

## 五、邮件（手写最小 SMTP）

### 5.1 配置形状

```json
{ "config": { "host": "smtp.example.com", "port": 465, "secure": true,
              "user": "noreply@example.com", "pass": "<密码或授权码>", "from": "noreply@example.com" },
  "enabled": true }
```

字段全部必填（`secure` 可省略，默认按 `false` 处理），`verifyConfig` 会逐个判：
`host` / `port`（正整数）/ `user` / `pass` / `from`。

### 5.2 ⚠ `secure` 与端口：**本渠道未实现 STARTTLS**

平台**手写**了最小 SMTP 会话（`EHLO → AUTH LOGIN → MAIL FROM → RCPT TO → DATA → QUIT`，
不引入 nodemailer），`secure` 只有两种含义：

| `secure` | 底层 | 典型端口 | 安全性 |
|---|---|---|---|
| `true` | **一开始就走 TLS**（`node:tls`） | **465** | ✅ 全程加密 |
| `false` | **裸 TCP**（`node:net`），**不做 STARTTLS 升级** | 587 / 25 | ❌ **AUTH LOGIN 的 base64 凭据走明文 TCP** |

**结论：请一律用 `secure: true` + 端口 465（隐式 TLS）。**

若你只能提供 587/STARTTLS 端点，平台**不会**升级加密——base64 只是编码不是加密，
同网段可被直接解出用户名与密码。这是本 change 的**已知限制**（tasks.md 6.3 记账），
且**刻意不在 `verifyConfig` 里加警告**：`verifyConfig` 返回非 null 就等于「渠道不可用」，
加提示文案会把合法的明文 SMTP 部署**直接判死**。所以这条只在手册（本节）与部署评审时口头告知。

平台的缓解措施（即使明文也只影响凭据，不影响平台自身）：
错误消息**只带固定中文文案与响应码**，不含密码、不含 base64 后的用户名/密码命令行；
服务器应答原文只降级到 debug 日志；会话结束立即关闭连接。

### 5.3 其它口径

- 主题按 RFC 2047 做 base64 编码词（中文主题不会乱码或被 MTA 拒）；
  正文 base64 按 76 列折行（RFC 2045）。
- 收件人是用户在 `me/notify-prefs` 里填的**邮箱地址**。
- 单次会话超时 20s；`MAIL FROM` 用配置里的 `from`（不是 `user`），可按需分开。

### 5.4 掩码

`maskedHint` 形如 `user=n***, host=smtp.example.com:465`——**pass 永远不出现**。

---

## 六、凭据的加密、掩码与轮换

### 6.1 加密模型

- 明文配置只在 `PUT …/channels/:kind` 的**调用栈内**存在，落库即 **AES-256-GCM 密文**
  （三列：`config_enc` / `config_iv` / `config_tag`）。
- **主密钥只用于加解密凭据，密文与明文都不走 API 响应**：
  `GET …/channels` 的 SQL **根本不选那三列**，响应恒为掩码视图
  `{kind, enabled, maskedHint, configured}`。
- **正常运行期的渠道投递由 worker 解密**（通知投递在 worker 侧装配渠道）。
  唯一的例外是**「测试发送」**：它必须拿到明文才能真发一条，因此由 **api 进程内**解密后
  直接发送、不经网络回传（`ChannelsService.getPlainConfig` → `ChannelTestRunner`）。
  换言之「api 只加密」是**通知投递链路的纪律**，不是全局禁令。
- 密钥来自 `KB_MASTER_KEY`（32 字节 base64）。
  - **缺失且库中已有密文 → api/worker 拒启**（不允许空密钥降级）。
  - **缺失且库中无密文 → 可启动**（warn）；此时 `PUT …/channels/:kind` 会 **400**，
    提示「未配置 KB_MASTER_KEY，无法保存凭据」。

### 6.2 渠道不可用的三种情形（都只降级站内信，不影响别的渠道）

worker 装配时按行处理，任一行出问题**只跳过该行**，绝不抛给通知编排层：

1. 没有主密钥（cipher 为 null）→ 该项目的**所有**渠道都不可用；
2. 解密失败（密文被篡改、或换过主密钥）→ 该渠道不可用（不泄露密文内容）；
3. `verifyConfig` 非 null（配置不合法）→ 该渠道不可用。

### 6.3 轮换步骤

**换某个渠道的凭据**（最常见）：

1. 在渠道侧重新签发（企微重置 Secret / 钉钉换机器人 / 换 SMTP 授权码）；
2. `PUT /admin/projects/:id/channels/:kind` 覆盖写入新配置（**旧密文被覆盖，不可回滚**）；
3. `POST …/channels/:kind/test` 确认可用。

**换 `KB_MASTER_KEY`**（影响面大，务必按顺序）：

> ⚠ 旧密文**不可逆**——没有任何「用旧钥解密再用新钥加密」的工具（换钥工具属后续 change）。

1. 先把所有项目凭据清空：对每个项目每个渠道 `DELETE /admin/projects/:id/channels/:kind`；
   同时 `PATCH /admin/projects/:id` 传 `credentials: null` 清掉 SVN 凭据；
   hook token 也要清（`PATCH` 传 `hookToken: null`）；
2. 换掉 `KB_MASTER_KEY` 并重启 api + worker；
3. 重新录入 SVN 凭据、渠道配置与 hook token。

**换 hook token**：`PATCH /admin/projects/:id { "hookToken": "…" }`（≥16 位），
传 `null` 清除（hook 端点随之恢复 404，见评审/监听侧文档）。

---

## 七、静默时段

项目级配置，字段形状：

```json
{ "quietHours": { "from": "22:00", "to": "07:30", "tz": "Asia/Shanghai" } }
```

写入入口：`PATCH /admin/projects/:id`（传 `null` 表示清除静默）。

语义（`packages/shared/src/quiet-hours.ts`，纯函数、跨零点正确）：

- **`from` 含、`to` 不含**（闭开区间）——`to` 时刻恰好恢复推送；
- 跨零点正确：`from > to` 时区间被午夜切成两段；
- `from === to` 视为**空区间（恒不静默）**——宁可多推一条，也不因误配把通知永久吞掉；
- `from`/`to` 格式非法同样**不静默**（fail-open，方向与下面 tz 的坑相反）。

**只作用于 `info` 级通知**：新提交聚合通知、指派通知、评审超时提醒都会在静默期被跳过推送；
`alert` 级（同步失败告警、AI 引擎故障降级告警、评审超时**升级**提醒）**不受静默限制**，
否则告警会在夜里被默默吃掉。

### 7.1 ⚠ `tz` 目前不校验 IANA 时区名（已知缺口）

写入侧只校验「非空字符串、≤64 字符」，**不校验它是不是合法时区名**。
而判定函数在 `Intl` 抛 `RangeError`（非法时区）时**捕获后按 UTC 判定**，
且**不产生任何信号**。

后果：管理员把 `Asia/Shanghai` 打成 `Asia/Shagnhai`，静默窗口会**按 UTC 平移 8 小时**，
通知在**错误的时段被静默**——而且是静默失效，没有任何报错。
（这是 T9/T22 共同记账的已知洞；class-validator 自带 `@IsTimeZone()`，一个装饰器可关，
待后续任务收口。）

**运维纪律：`tz` 一律从 IANA 时区名清单里复制粘贴（如 `Asia/Shanghai`、`UTC`），不要手打。**

---

## 八、站内信兜底规则

**站内信不是「第四种渠道」，而是所有通知的落点**——这一条在编排层是硬纪律
（`NotifyProcessor.deliver`）。因此：

- **站内信永远写入，且先于推送**：静默期内、项目没配渠道、用户没配地址、渠道全部投递失败，
  通知都已经进了收件箱。推送失败**不改变**「这件事已经进了收件箱」。
- **渠道投递失败 → 重试**：每渠道最多 3 次，指数退避（500ms 起）；仍失败则记一条
  `notify/error{phase:'channel-failed'}` 审计，并计入 `fallbackInbox`，然后**继续下一个收件人**
  （一个渠道挂掉不会让整批通知停摆）。
- **站内信正文本地折叠**：`notifications.body` 是 TEXT 无列宽约束，但渲染时按落点预算收口，
  被截断会显式追加「…（正文过长，未完整显示）」——**不会出现「看起来完整、实际丢了大半」**。

### 8.1 读审计数字时的陷阱

通知审计（`sync_events`，kind=`notify`）里的三个计数**单位都是「人」，不是「渠道」**：

- `pushed` = **成功推送到至少一个渠道的用户数**（某人配了三个渠道，成功两个也只 `+1`）；
- `fallbackInbox` = 只能靠站内信到达的用户数（未配地址 / 项目未启用其渠道 / 渠道全失败），
  **不含**静默期被跳过的用户；
- 不变式：`pushed + fallbackInbox ≤ subscribers`，**差额 = 静默期被跳过的 `info` 用户数**。

> ⚠ 反例（实测）：静默期 + 3 个订阅者 → `pushed=0, fallbackInbox=0`，
> 而**3 行站内信都已写入**。所以看到 `pushed=0` **不等于**「没人收到」——先看 `quiet` 字段。

---

## 九、部署面知情项

1. **`ops/docker-compose.yml` 是显式白名单式 env**：api 与 worker 共用 `environment: *appenv`，
   **全文没有 `env_file`** ⇒ 任何新 `KB_*` 变量**不追加进 compose 就收不到**（本 change 曾因此
   漏掉 `KB_AI_IMPACT_BUDGET`）。完整变量表见 `deploy.md`。
2. **`/api/hooks/` 的限速只在 web 前置层（nginx）生效**：`ops/docker-compose.yml` 把 api 端口
   直接映射到宿主机（`${KB_API_PORT:-3000}:3000`）⇒ **绕过 nginx 直连 api 时没有限速**。
   生产部署应只暴露 web 端口，或自行在 api 前加一层限速。
3. **「测试发送」端点已限速**（`POST /admin/projects/:id/channels/:kind/test`）：`ops/nginx.conf`
   里独立 zone **`kb_channel_test`（`1r/s` + `burst=5 nodelay`）**，用**正则 location**
   `^/api/admin/projects/[^/]+/channels/[^/]+/test$` 覆盖。
   - **为什么用正则而不是前缀**：该路径中间夹着 `:id`/`:kind` 两个变量段，唯一能覆盖它的前缀
     `/api/admin/projects/` 会把所有管理端端点一起限速。全锚定 + 字面量 `channels` 与结尾 `test`
     段 ⇒ **只命中这一个端点**（实测：`/channels`、`/review-routes`、`/api/hooks/svn/1`、
     `/test/`、`/testx`、`/wecom` 均 0 个 429；带 query string 也不构成绕过）。
   - 该端点每次调用都会真发一条外部消息，重复调用等于对外刷消息，故限速比 hook 端点更紧
     （hook 是 10r/s，只写一个 Redis 唤醒键）。
   - **仍只在 web 前置层生效**：见本节第 2 条——绕过 nginx 直连 api 时无限速。
