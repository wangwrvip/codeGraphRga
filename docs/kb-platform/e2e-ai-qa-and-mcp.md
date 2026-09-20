# E2E 实测记录：问答（QA）与 MCP（Claude Code 实测接入）

本记录对应 `ai-qa-and-mcp` 的 tasks 4.1（Claude Code 实测接入）、4.2（E2E 场景）、4.3（文档）的收尾实测，
实测时间 **2026-09-20 深夜 ～ 2026-09-21 凌晨（UTC+8）**，基线 = 提交 `d77c6e3`（T14 验收后）。
所有命令与输出片段均为现场留痕；PAT 明文按纪律**只存在于进程环境与临时文件**（任务末已吊销并删除），
本文一律使用脱敏形态（前 8 位 + `***`）。

对应设计：`docs/superpowers/specs/2026-09-20-ai-qa-and-mcp-design.md` §5（QA 流水线）/ §6（MCP）。
姊妹文档：[`qa-guide.md`](./qa-guide.md)、[`mcp-access-setup.md`](./mcp-access-setup.md)、[`pat-management.md`](./pat-management.md)。

---

## 一、环境与服务复用判断

| 服务 | 状态（实测前探测） | 处置 |
| --- | --- | --- |
| pg `:5433` / redis `:6379` | 已在跑（`ss -tlnp` 确认，9-17 起） | **复用**，未动 |
| api `:3100` / web `:5173` / worker | 已在跑（dev 进程树确认） | **复用**，未动 |
| mcp `:3110` | 未跑 | **本任务自起** |

mcp 以 dist 产物起（先核对 `apps/mcp/src` 无新于 `dist/` 的源文件，产物为最新）：

```bash
KB_MCP_PORT=3110 nohup node apps/mcp/dist/main.js > /tmp/kb-mcp-3110.log 2>&1 &
# 日志：[mcp] 已监听端口 3110（限流 30/分钟，burst 10）
curl http://127.0.0.1:3110/healthz   # → {"ok":true}
```

dev 宿主用 3110 是 `.env` 既定口径（避开宿主 api 的 3100；compose 容器内恒 3100，见 `deploy.md`）。

实测子会话所用模型为工作站 claude CLI 本地配置（非 Anthropic 官方模型）；本记录关心的是
**工具调用是否发生、入参/返回是否符合契约**，与回答文风无关。

## 二、既有冒烟基线（4.2 回归证据之一）

```text
$ API_URL=http://127.0.0.1:3100 pnpm smoke
[smoke] PASS: api 健康、pg/redis up、worker 已连队列
```

本任务全程只起停了自有的 mcp 进程，api/web/pg/redis/worker 未动，冒烟保持绿。

## 三、PAT 生成（脱敏留痕）

```bash
# 登录用 .env 的 KB_ADMIN_USER / KB_ADMIN_PASSWORD（密码绝不写入任何文档/日志）
curl -s -c "$COOKIE" -X POST http://127.0.0.1:3100/auth/login ...        # → 200
curl -s -b "$COOKIE" -X POST http://127.0.0.1:3100/me/tokens \
  -H 'Content-Type: application/json' -d '{"name":"t15-claude-e2e"}'     # → 201
# 响应：{ "createdAt":"2026-09-20T16:33:51.138Z", "id":3, "name":"t15-claude-e2e",
#        "prefix":"kbp_u6KC", "token":"kbp_u6KC***（唯一一次明文，仅存临时文件，任务末删除）" }
```

形态核对：token 长 47 = `kbp_`（4）+ base64url（43，32 字节随机），与 `packages/kb-core/src/pat.ts`
`generatePat` 逐字一致；库内只落 `token_hash`（sha256）+ `prefix`（前 8 位）。
本次实测 token：**`kbp_u6KC***`，id=3**。吊销时间见第六节。

## 四、Claude Code 实测接入（tasks 4.1）

### 4.1 接入命令（以 `claude mcp add --help` 核对过的语法为准）

工作站 claude CLI 版本 **2.1.270**；help 确认 `-t, --transport <stdio|sse|http>` 与
`-H, --header <header...>`，与计划中的命令写法一致：

```bash
claude mcp add -t http kb http://127.0.0.1:3110/mcp -H "Authorization: Bearer kbp_u6KC***"
# → Added HTTP MCP server kb with URL: http://127.0.0.1:3110/mcp to local config
#   Headers: { "Authorization": "[REDACTED]" }        ← CLI 自身对 header 脱敏回显
claude mcp list
# → kb: http://127.0.0.1:3110/mcp (HTTP) - ✔ Connected
```

### 4.2 三问实测（headless：`claude -p` + 流式 JSON 留痕）

headless 单轮没有交互式权限确认，故用 `--allowedTools` 显式放开三个 kb 工具、
`--disallowedTools` 屏蔽内置检索路径（`mcp__codegraph__codegraph_explore Bash Read Grep Glob …`）。

> ⚠ 实测教训（如实记录）：问①第一次**未**屏蔽内置工具时，子会话选用了自己会话内的
> codegraph MCP 与本地文件检索回答，**没有走 kb 工具**——`--allowedTools` 只是放开不是强制。
> 屏蔽竞争路径后 kb 工具稳定被触发。以下三问均为屏蔽后的实测。

**问①（→ kb_explore）**：`FGV100 的 picStore_DISK 在哪、被谁调用？`

- 工具调用（stream-json 实录，共 11 次 kb 调用，关键链）：
  `kb_explore {mode:"symbol", project:"surveillance/fgv100", query:"picStore_DISK"}`
  → `kb_explore {mode:"refs", symbol:"picStore_DISK"}`
  → `kb_svn_history {action:"log", q:"StorePicMgr"}` 等；
- 返回（structuredContent 节录）：

  ```json
  {"projectId":3,"project":"surveillance/fgv100","mode":"symbol","count":1,
   "hits":[{"name":"picStore_DISK","kind":"function","path":"libStore/StorePicMgr.c","line":513,
            "url":"/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513",
            "absoluteUrl":"http://127.0.0.1:5173/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513"}]}
  ```

- 回答要点：定义在 `libStore/StorePicMgr.c:513`；同文件 4 处引用
  （`UpdatePicContainerInfo:211`、`UpdatePicSectionInfo:253`、`GetPicAvailableContainer:300`、
  `picStoreFromFile:583`）+ 上游跨模块调用链，与 KB 索引一致。
- **absoluteUrl 可点性**：`curl -o /dev/null -w '%{http_code}'` 打 absoluteUrl
  （`http://127.0.0.1:5173/browse/...`）→ **200**（`KB_WEB_BASE_URL` 已配置时才带 absoluteUrl，
  未配置则只有相对 url，与通知链接同口径）。

**问②（→ kb_svn_history log + diff）**：`FGV100 项目 libStore/StorePicMgr.c 这个文件最近一次提交是什么？这次提交具体改了什么内容？`

- 工具调用实录（共 19 次 kb 调用）：`kb_projects`、`kb_svn_history {action:"log", limit:100}`、
  `kb_explore {mode:"symbol", query:"StorePicMgr"}`、`kb_svn_history {action:"diff", rev:4156/4152/4150}`、
  `kb_svn_history {action:"diff", from:4155, to:4156}`、`kb_svn_history {action:"log", q:"StorePicMgr"}` 及多路全文检索；
- 回答要点（模型自查自报）：commits 缓存共 76 条、同步至 r4156（2026-08-31）；逐个用近期提交的
  特征标识符反查全文索引排除后，如实给出「该文件最后一次改动大概率在 r4129~r4134 批次或更早，
  确切提交号定不了」的**保守结论**，未编造提交号——防幻觉行为符合设计预期；
- ⚠ **已知观察（客户端侧行为，服务端契约无误）**：子会话收到的 diff 工具结果只有结构化摘要
  `{"from":4155,"to":4156,"files":1,"truncated":false,"diffChars":1144}`，**不含 unified diff 正文**。
  用 curl 直发同一请求核对 HTTP 裸响应：`content[0].text`（diff 正文）与 `structuredContent` 双形态
  **均在**（服务端符合设计 §6.3「text 给人、structuredContent 给机器」的双形态契约）；
  是 **claude CLI 2.1.270 客户端在结果含 structuredContent 时只把结构化面喂给模型**。
  对 `log` 无实际影响（`structuredContent.items` 携带全字段行）；对 `diff`，模型在 Claude Code
  会话内拿不到补丁正文——写进 [`mcp-access-setup.md`](./mcp-access-setup.md) 已知边界，
  CLI 侧行为变化后应复测。

**问③（→ kb_projects）**：`知识库里现在有哪些项目？各自的索引状态和最近同步到哪个版本？`

- 工具调用：`kb_projects {}` 恰 1 次；
- 回答要点：共 2 个项目（`surveillance/fgv100`「FGV100 视频监控」、`surveillance/kb-broken`「错误注入」），
  索引均 `ready`、最近同步均 r4156，与库内一致。

### 4.3 错误路径对照（401，tasks 4.2「MCP 无效 token 拒绝」运行期证据）

```text
# 无 Authorization 头
POST http://127.0.0.1:3110/mcp   → 401 {"error":"invalid_token"}
# 无效 token（kbp_0000000000INVALID…）
POST http://127.0.0.1:3110/mcp   → 401 {"error":"invalid_token"}   ← 同一答案，不区分原因
# stateless 不支持会话方法
GET  http://127.0.0.1:3110/mcp   → 405 （Allow: POST）
```

与 `apps/mcp/src/http-server.ts` 的路由契约逐字一致：缺失/无效/已吊销同答，
不泄露 token 存在性（§6.2）。

## 五、HTTP 级等价证据（curl 直发；浏览器手测的替代证据 + 4.2 补证）

### 5.1 MCP JSON-RPC 直发（stateless，每请求独立）

```bash
curl -X POST http://127.0.0.1:3110/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H "Authorization: Bearer kbp_u6KC***" -d '<JSON-RPC>'
```

- `initialize` → SSE `event: message`：
  `{"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{"listChanged":true}},"serverInfo":{"name":"kb","version":"0.1.0"}}}`；
  实测**单独直发 `tools/list` / `tools/call` 也可用**（stateless 每请求新建 transport，不要求先握手）；
  批量（JSON 数组）不被接受：`-32600 Only one initialization request is allowed`；
- `tools/list` → 三工具 `kb_explore` / `kb_svn_history` / `kb_projects`，与
  `apps/mcp/src/tools/register.ts` 注册清单一致（无任何写类/admin 工具 →「权限等同」以不注册达成）；
- `tools/call kb_explore {mode:"refs", symbol:"picStore_DISK", limit:5}` → `count:4`
  （`picStoreFromFile`、`GetPicAvailableContainer`、`UpdatePicSectionInfo`、`UpdatePicContainerInfo`，行号齐全）；
- `tools/call kb_explore {mode:"impact", symbol:"picStore_DISK"}` → `count:9`
  （跨 `libStore`/`hi_dvr_bs_svn`/`protocol`/`sl` 等模块，含 `ff_pic_capture`、`CapturePictureThe` 等）；
  以上两发即 tasks 4.2 的 refs/impact **运行期补证**（真 CLI 检索真 FGV100；Claude Code 三问自然
  触发的是 symbol/full/log/diff，refs/impact 由本节直发补齐）；
- `tools/call kb_svn_history {action:"log", limit:3}` → `total:76`、
  `asOf:"2026-09-20T08:33:05.519Z"`、首行 r4156——**asOf 滞后提示**随工具输出返回
  （log 直读 commits 缓存、不补队，见 §6.4 已知边界）。

### 5.2 QA SSE 直打（api 真链路，替代浏览器观感的 HTTP 级证据）

web dev `:5173` 可达（`/` 200）、`/qa` 路由可服务（200，SPA）。登录态下：

```text
POST /qa/sessions {"projectId":3}                       → 会话 id=20
POST /projects/3/qa {"sessionId":20,"question":"picStore_DISK 在哪里定义、被谁调用？"}
（curl -N，text/event-stream 实录，13 个事件帧）
```

帧序列（原样节录）：

```text
event: meta     data: {"sessionId":20,"userMessageId":55,"assistantMessageId":56,"cached":false,"maxRev":4156}
event: delta    data: {"text":" 定义在 libStore/StorePicMgr."}          ← 共 8 帧（句级放行）
event: citation data: {"symbol":"picStore_DISK","url":"/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513","line":513}
event: notice   data: {"kind":"stripped-sentence","symbol":"picStoreFromFile"}   ← ×2
event: done     data: {"citations":[…],"cached":false,"stripped":2,"elapsedMs":5177}
```

- 真 LLM 全链路（提词→检索→组装→生成→句级校验）跑通，引用锚点校验**实际剥离了 2 个
  未命中句子**（`picStoreFromFile` 相关句）并逐条发 `notice`，`done.stripped=2` 与设计 §5.3 一致；
- **缓存命中（同会话重复同问）**：再次发同一问题 → `meta{cached:true}` 起步、
  `done{cached:true, elapsedMs:6}`——重复问短路回放零 LLM 调用（首轮 5177ms → 回放 6ms）。

### 5.3 浏览器观感项的边界声明

前端**流式渲染 / 引用跳转 / cached 徽标 / degraded 横幅**的浏览器观感属**人工观察项**（仓规禁止
UI 机器验证），本记录不做也不声称已做。HTTP 级等价证据为：

- 流式渲染 ← 5.2 的 SSE 帧序列（`delta` 逐句到达）；
- 引用跳转 ← `citation.url` 即 `/browse/...` 路由，`curl` 200 可达；
- cached 徽标 ← 5.2 的 `meta/done cached:true`（web 端据 `done.cached` 归约出「缓存回放」徽标，
  状态机见 `apps/web/src/views/qa-view-model.ts`）；
- degraded 横幅 ← 横幅数据源是 `degraded{hits}` 事件（本任务实测未自然触发——LLM 全程健康），
  行为证据沿用 T9/T10 的 int 用例（降级一级/二级、检索空「未找到」：`KB_IT=1 pnpm test:int`）。

## 六、PAT 吊销与现场清理（外部副作用归零）

```text
GET  /me/tokens                    → id=3 在列，lastUsedAt=2026-09-20T16:55:08.217Z（节流写在用）
DELETE /me/tokens/3                → 204，@2026-09-21T00:56:16+08:00
  （库内 revokedAt = 2026-09-20T16:56:16.067Z）
# 吊销后同一 token 立即直打 MCP：
POST http://127.0.0.1:3110/mcp     → 401 {"error":"invalid_token"}   ← 吊销即时生效
```

- `claude mcp remove kb` → `Removed MCP server "kb" from local config`（`mcp list` 只剩原有
  codegraph，恢复实测前状态）；
- 自起的 mcp 进程已停止（`:3110` 连接拒绝）；复用的 pg/redis/api/web/worker 未动；
- 存放明文 token / 登录 cookie 的临时文件已 `shred` 删除；实测 PAT 已吊销，无存活凭据。

## 七、已知限制与边界（本任务带入的账）

1. **浏览器观感属人工观察项**（§5.3）：流式渲染观感、引用点击跳转、徽标/横幅样式留用户/终审人工确认。
2. **claude CLI 2.1.270 只向模型转发 structuredContent**（§4.2 问②）：`kb_svn_history diff` 的
   unified diff 正文在 Claude Code 会话内不可见（HTTP 裸响应双形态齐全，服务端符合契约）；
   CLI 升级后应复测本节。
3. **`--allowedTools` 不强制选型**：不屏蔽内置检索路径时，子会话可能完全不走 kb 工具（§4.2 教训），
   接入示例在 [`mcp-access-setup.md`](./mcp-access-setup.md) 中按此给出推荐写法。
4. 限流 429、降级三级、越权会话访问等**故障注入类场景未在本任务人为复现**，运行期证据沿用
   T9/T11 的 int 用例（`KB_IT=1 pnpm test:int`）——本任务补的是「真客户端 + 真工具链」的
   正向链路与 401/吊销证据。

## 八、tasks 4.2 场景 → 证据映射

| 4.2 场景 | 运行期证据（本记录） | int 证据（既有） |
| --- | --- | --- |
| 问答缓存命中 | §5.2 同会话重复问 `cached:true`（5177ms→6ms） | T9 int-1/3 |
| LLM 故障降级 | ——（LLM 全程健康，未自然触发） | T9 int-5（二级）/int-6（三级） |
| MCP 无效 token 拒绝 | §4.3 双路径 401 + §6 吊销后 401 | T11 HTTP 层用例 |
| user 权限边界 | §5.1 `tools/list` 实证仅三只读工具（不注册即边界） | T12 int-1 工具清单断言 |
| refs/impact 补证 | §5.1 直发两发 `tools/call`（真 FGV100） | T12 单测/int |

## 九、回滚方案

> 以下为计划（`docs/superpowers/plans/2026-09-20-ai-qa-and-mcp.md` Task 15）回滚方案的原文口径，
> T15 末次提交即本 E2E 记录所在提交。

- 本 change 全部工作在 `feature/20260918/svn-commit-notify-review` 的线性提交区间内。
  功能回滚：`git revert <T1 首个提交>^..<T15 末次提交>`。
- 新增目录/文件整体消失即可回到 base-ref 状态：`packages/kb-core/**`、`packages/shared/src/qa-events.ts`、
  `packages/db/src/migrations/1760000000003-AiQaMcp.ts` 与四个实体、`apps/api/src/{qa,tokens}/**`、
  `apps/web/src/views/{QaView,SettingsView,qa-view-model}.vue/.ts`、`apps/mcp/**`、四份 docs、两个冒烟 spec。
- 搬移源文件（九处）revert 后自动还原为搬移前形态；shim 删除后 api/worker 既有调用点回到直接引用
  （零调用点改动 ⇒ revert 零残留）。
- **数据库回滚**：`pnpm --filter @kb/db migration:revert` 一次回滚 1760000000003（`down()` 精确逆序）。
  ⚠ **会丢弃 qa_sessions / qa_messages / qa_cache / personal_access_tokens 全部数据**
  （含已发 PAT——回滚后所有 MCP 客户端失联），**生产回滚前先备份四表**。
  既有迁移 1760000000000/1/2 一字未动，revert 不影响基座与上一 change 的库结构。
- **products/ 不受影响**：本 change 对工作副本全程只读（codegraph 查询/读 README）；svn log/diff 全走
  URL；MCP 容器挂载 `:ro`。无任何 SVN 侧写动作需要撤销。
- **外部副作用**：Claude Code 的 `claude mcp add` 配置在用户工作站侧（本次写入
  `~/.claude.json` 的 local scope），回滚后需手工移除：

  ```bash
  claude mcp remove kb    # 本次实测已执行，输出：Removed MCP server "kb" from local config
  ```
