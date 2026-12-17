# MCP 接入配置手册（Claude Code 及任意 MCP 客户端）

本手册面向**要接知识库 MCP 的用户与运维**：服务怎么部署、客户端怎么接、三个工具的契约、
限流与错误语义。实测记录见 [`e2e-ai-qa-and-mcp.md`](./e2e-ai-qa-and-mcp.md)；
token 生成/吊销见 [`pat-management.md`](./pat-management.md)。

对应实现：`apps/mcp/`（独立进程，非 Nest）。MCP 协议 SDK **锁定
`@modelcontextprotocol/sdk@1.32.2`**（安全修复版本；升级另立任务，不做自动跟随）。

---

## 一、部署形态：HTTP streamable，stateless 单传输

- **独立进程** `apps/mcp`，与 api 生命周期解耦（`docker compose --profile full` 里的 `mcp` 服务）；
  复用 `@kb/kb-core` 的检索/历史/PAT 层，api↔mcp 无互相依赖。
- 传输 = **HTTP streamable，stateless**：唯一入口 `POST /mcp`，每请求新建 transport、用后即关，
  **不保留任何会话状态**（`sessionIdGenerator: undefined`）——客户端无需（也不能）维持会话。
  `GET`/`DELETE /mcp` → `405`；其余路径 `404`。
- `GET /healthz` 免鉴权回 `{"ok":true}`（compose healthcheck 用）。
- **端口**：`KB_MCP_PORT`（默认 `3100`）。**compose 容器内恒 3100**，宿主暴露端口走该变量插值；
  本地 dev 建议 `3110` 避开宿主 api 的 3100。本机直跑：
  ```bash
  pnpm --filter @kb/mcp build && KB_MCP_PORT=3110 node apps/mcp/dist/main.js
  ```
- 进程持有 `KB_MASTER_KEY`（解密 svn 凭据）与 products 只读挂载（`:ro`）——与 worker 同信任域；
  对产品工作副本**只读**，svn log/diff 全走 URL。

## 二、鉴权：PAT（Bearer 头）

- 请求头 `Authorization: Bearer kbp_…`（scheme 大小写敏感，按 RFC 6750）。
- token 在 web `/settings` 个人生成（一次性明文），详见 [`pat-management.md`](./pat-management.md)。
- 失败语义：**缺失 / 无效 / 已吊销一律 `401 {"error":"invalid_token"}`**——不区分原因、
  不泄露存在性。token 即时吊销即时生效（实测见 E2E 记录第六节）。

## 三、限流与 429

- 进程内**令牌桶**，按用户（身份）计数：`KB_MCP_RATE_LIMIT_PER_MIN`（默认 **30 次/分钟**，
  突发 **10**）。超限 `429 {"error":"请求过于频繁，请稍后重试"}`。
- 已知边界：计数只在单进程内存——**多副本各自计数、进程重启清零**（单进程部署下可接受）。

## 四、接入示例

### 4.1 Claude Code（命令以 `claude mcp add --help` 实际输出为准）

```bash
# -t http 为 HTTP 传输；-H 携带 PAT
claude mcp add -t http kb http://127.0.0.1:3110/mcp -H "Authorization: Bearer kbp_xxxxxxxx…"

claude mcp list     # → kb: http://127.0.0.1:3110/mcp (HTTP) - ✔ Connected
claude mcp remove kb   # 移除（换 token / 回滚时用）
```

### 4.2 headless 单轮（CI / 脚本）

```bash
claude -p "FGV100 的 picStore_DISK 在哪、被谁调用？" \
  --allowedTools mcp__kb__kb_explore mcp__kb__kb_svn_history mcp__kb__kb_projects \
  --disallowedTools mcp__codegraph__codegraph_explore Bash Read Grep Glob Task
```

⚠ 实测教训：`--allowedTools` 只是**放开**不是**强制**——不屏蔽会话内的其他检索路径
（自带 codegraph MCP、Bash/Grep 等）时，模型可能完全不走 kb 工具。要稳定走 kb 工具，
按需 `--disallowedTools` 屏蔽竞争路径（完整写法见 E2E 记录 §4.2）。

### 4.3 任意 HTTP 客户端（JSON-RPC 直发）

stateless 下每个 `POST /mcp` 独立成立，实测**可不握手直接发** `tools/list` / `tools/call`
（批量请求不被接受：`-32600`）：

```bash
curl -X POST http://127.0.0.1:3110/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H "Authorization: Bearer kbp_…" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call",
       "params":{"name":"kb_explore","arguments":{"project":"surveillance/fgv100",
                 "mode":"refs","symbol":"picStore_DISK"}}}'
```

## 五、三工具契约（全部只读；无 admin/写类工具——「权限等同」以**不注册**达成）

工具返回**双形态**：`content[0].text`（给人读的中文文本）+ `structuredContent`（给机器的结构化面）。

### 5.1 `kb_explore` — 代码检索（符号 / 全文 / 调用链 / 影响面）

| 入参 | 说明 |
| --- | --- |
| `project` | 「产品/项目」双段 slug（如 `surveillance/fgv100`）或数字 id |
| `mode` | `symbol` 符号定义 / `full` 全文 / `refs` 调用链（callers+callees）/ `impact` 影响面 |
| `query` | `mode=symbol/full` 时**必填** |
| `symbol` | `mode=refs/impact` 时**必填** |
| `limit` | 条数上限，默认 20，最大 50（impact 由索引语义决定） |

命中逐条 `{name, kind, path, line, url, absoluteUrl?}`；`url` 为 `/browse/<产品>/<项目>/<路径>#L<行>`
相对链接，**配置了 `KB_WEB_BASE_URL` 才追加 `absoluteUrl`**（未配置只有相对 url，与通知链接同口径）。
错误：项目不存在 → 明确报错并附**可用项目清单**；索引未就绪 → 提示 `index_status`；
全文索引库缺失/不可读 → 提示先完成索引。

### 5.2 `kb_svn_history` — 提交历史 / 版本差异

| 入参 | 说明 |
| --- | --- |
| `action` | `log` 提交列表 / `diff` 版本差异 |
| `limit` | log 条数上限，默认 20，最大 100 |
| `q` | log 按提交说明模糊过滤 |
| `rev` | 单提交 diff（等价 `from=rev-1, to=rev`） |
| `from` + `to` | 区间 diff（须 `from < to`；与 `rev` 二选一） |

- `log`：返回 commits 表行（rev/author/date/message/changedCount）。
- `diff`：unified diff 文本，超过 `KB_MCP_DIFF_MAX_CHARS`（默认 **20000** 字符）自动截断并标注
  （`truncated:true`，装不下的整行/hunk 丢弃，不做半截拼接）。
- svn 不可达 → `isError` + 固定中文文案（**不带内层 stderr**，杜绝凭据外泄）。

### 5.3 `kb_projects` — 项目清单

入参 `{}`。返回全部项目 `{project, name, indexStatus, lastSyncedRev}`，
用于确定其他工具的 `project` 参数。

## 六、已知边界（设计定案，不是缺陷）

1. **`kb_projects` 不写审计**：审计表 `sync_events.project_id NOT NULL`，项目清单不归属任何单一
   项目，无从落行。`kb_explore` / `kb_svn_history` **每调用一行** `kind='mcp'` 审计
   （detail 白名单 `{tool, user_id, ms, error?}`，**绝不含 token/哈希/明文**）。
2. **log 直读缓存、不补队**：`action=log` 只读 commits 同步缓存表，**不做** api 历史页那套
   「滞后补入队」（入队是写动作，违背 MCP 面零写副作用）。数据可能滞后于 svn HEAD，
   每次输出附 `asOf` 提示——客户端应以 asOf 为准判断新鲜度。
3. **MCP 面零写副作用**：三工具全部只读；唯一写动作是上述 kind='mcp' 审计行。
4. **限流计数进程内**（见第三节）；**SDK 锁 1.32.2**（见篇首）。
5. **客户端观察（2026-09-21 实测）**：claude CLI 2.1.270 在工具结果含 `structuredContent` 时，
   只把结构化面喂给模型，`content[0].text` 不进模型上下文（HTTP 裸响应双形态齐全，服务端符合契约）。
   对 `log` 无实际影响（结构化面含全字段行）；对 **`diff`，模型在 Claude Code 会话内拿不到补丁
   正文**（只有 `{files, truncated, diffChars}` 摘要）。CLI 升级后应复测（见 E2E 记录 §4.2/§7）。
