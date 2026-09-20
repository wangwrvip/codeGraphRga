# 访问令牌（PAT）管理说明

本手册面向**所有平台用户**：个人访问令牌（PAT，Personal Access Token）怎么生成、怎么看、
怎么吊销，以及它的安全设计与权限边界。接入用法见 [`mcp-access-setup.md`](./mcp-access-setup.md)。

对应实现：`packages/kb-core/src/pat.ts`（核心）+ `apps/api/src/tokens/`（REST）+
`apps/web/src/views/SettingsView.vue`（页面）。入口：左侧导航「个人设置」，路由 `/settings`。

---

## 一、PAT 是什么、用在哪

PAT 是**个人级**的 API 凭据，当前唯一用途：作为 **MCP 接入的 Bearer token**
（`Authorization: Bearer kbp_…`）让 Claude Code 等客户端以**你的身份**查询知识库三只读工具。
它不用于登录 web 页面（web 走账号密码会话），也不能调 api 的任何管理端点。

## 二、生成：明文只有一次

### web 页面（推荐）

「个人设置 → 生成令牌」→ 输入名称（非空、≤64 字符）→ 弹窗**一次性展示明文**：

> 明文令牌仅此一次展示，关闭后不可再见——请立即复制并妥善保存

弹窗关闭（或刷新页面）后明文即从一切前端状态消失——**不进 pinia / localStorage /
会话存储**，想再复制只能重新生成。

### REST（等价）

```bash
POST /me/tokens  {"name":"我的 claude 接入"}     # → 201
# 响应体：{ "id":3, "name":"…", "prefix":"kbp_u6KC",
#          "token":"kbp_…（47 字符，唯一一次明文）", "createdAt":"…" }
```

形态：`kbp_` + 43 位 base64url（32 字节随机），共 47 字符。

## 三、列表与 last_used_at

「个人设置」列表（或 `GET /me/tokens`）只回安全字段，**每行**：

`{ id, name, prefix, lastUsedAt, revokedAt, createdAt }`

- `prefix`（前 8 位，如 `kbp_u6KC`）：**辨认用**——帮你对上是哪个客户端在用这枚 token；
  泄露清单不影响安全（推不出明文）。
- `lastUsedAt`：最近一次鉴权成功的时间；**节流写**（距上次 ≥60 秒才落库），不是逐请求刷新——
  看到的最多滞后 1 分钟。
- 已吊销的行**保留在列表里**（灰显 + 「已吊销」标签），供追溯；不能「反吊销」，重新生成一枚即可。

## 四、吊销：即时生效

「个人设置 → 吊销」（或 `DELETE /me/tokens/:id`，返回 204）后，用这枚 token 的请求**立即**
收到 `401 {"error":"invalid_token"}`（E2E 实测：吊销后同一直打请求当场 401）。
**换 token / 员工离场 / 怀疑泄露 → 直接吊销**，然后给客户端换新 token
（`claude mcp remove kb` 后用新 token 重新 `claude mcp add`）。

## 五、安全设计（四条红线）

1. **库存只存哈希**：库里只有 `token_hash`（sha256 十六进制）与 `prefix`（前 8 位），
   **绝无明文列**。校验走「明文 → sha256 → 按哈希查表」——哈希查找没有逐字节比较面，
   时序侧信道无从谈起。管理员查库也拿不到你的明文。
2. **明文只出现一次**：仅在生成响应里回显（页面弹窗 / POST 201 响应体），此后任何接口、
   任何日志、任何审计都不再出现。审计 detail 是白名单字段 `{tool, user_id, ms, error?}`。
3. **失败不泄露存在性**：缺失 / 无效 / 已吊销一律同一答案 `401 {"error":"invalid_token"}`——
   探测者无法借响应差异判断「有没有这枚 token」。
4. **限流兜底**：即便泄露，按用户身份的令牌桶（默认 30 次/分钟，突发 10）封顶滥用速率；
   配合可吊销 + `lastUsedAt` 可见性，泄露的影响窗口可控。

## 六、权限边界：与 Web 权限「等同」，但没有 admin 工具面

- PAT 鉴权出的身份（用户 + 角色）与登录 web 的你是同一个身份：限流按你的 user_id 计、
  审计记你的 user_id——**用 PAT 做的事算在你头上**。
- MCP 面对所有人（含 admin）**只注册三个只读工具**（kb_explore / kb_svn_history / kb_projects），
  没有任何写类或管理类工具——「权限等同」不是给 admin 多发工具，而是**以不注册达成**
  人人同一只读面。
- PAT 解锁不了 web 管理面：api 的管理端点走登录会话鉴权，PAT 对它们一概无效；
  PAT 的能力面 = MCP 三只读工具，仅此而已。
