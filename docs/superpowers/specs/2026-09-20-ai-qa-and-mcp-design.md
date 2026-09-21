---
comet_change: ai-qa-and-mcp
role: technical-design
canonical_spec: openspec
archived-with: 2026-09-21-ai-qa-and-mcp
status: final
---

# Design Doc：ai-qa-and-mcp（检索先行 RAG 问答 + MCP 开放）

> 生成：2026-09-20 | 阶段：Comet Classic / design | 语言：zh-CN
> 上游事实源：`openspec/changes/ai-qa-and-mcp/{proposal,design,tasks}.md` + `specs/{code-qa-rag,mcp-access}/spec.md`
> 本文是 design.md（OpenSpec 高层框架）的**深度技术细化**，不替代、不重写它。与上游措辞不符处以 §13 偏差记录为准。

## 1. 背景与前置事实（proposal 写作后世界已变）

proposal 写于 2026-09-17。此后 `svn-commit-notify-review` 交付了本 change 假设不存在的资产，设计以**当前实测事实**为准：

| proposal 假设 | 实测现状（2026-09-20） | 对本设计的影响 |
|---|---|---|
| 任务 1.1 新建 `packages/llm-client` | **已完整交付**：`chat`/`chatStream`（丢 reasoning_content）/`health()`/整调用 deadline（起表到 body 读完）/key 掩码；**无内建重试** | 1.1 变为「复用 + 验收确认」；「重试一次」放 QA 服务层（§5.6） |
| 检索「buildContext 为主」 | **codegraph 无此 API**。实际检索面：`query`（符号）/ FTS5 全文 / `callers`/`callees`/`impact` / `codegraph node <symbol>`（源码片段）。CLI `explore` 无 `--json`（文本输出，解析易碎，不采） | 检索面按实际能力设计（§5.2）；delta spec 措辞回改（§13.2） |
| 「change 2 预留的 PAT」 | **不存在**（全仓只有 session cookie 鉴权 + 项目级 hookToken） | PAT 全套（表/API/设置页/MCP 校验）在本 change 新建（§4/§6.2/§7/§8） |
| change 3 检索封装 | 已存在：`apps/api/src/search/search.service.ts`（symbol/FTS/refs + 每项目信号量≤3 + 409 就绪判定 + `buildBrowseUrl` 统一链接）；`apps/api/src/history/history.service.ts`（commits 表 + svn diff/compare + LRU + 503） | 抽入 kb-core 复用（§3），不重写 |
| — | `apps/worker/src/ai/budget.ts`（pickContext 不做半条截断 / flattenDiff / formatImpact）与 `codegraph-source.ts`（node 输出唯一解析器）为 worker 本地纯函数 | 搬入 kb-core 供 QA 复用（§3） |
| — | `sync_events.project_id` **NOT NULL**，kind varchar(16) 白名单可扩 | kind 扩 `'qa'/'mcp'`；kb_projects 工具不写审计（§6.4 已知边界） |
| — | compose：api/worker/web 均在 `profiles: ["full"]`，env 显式白名单（`KB_LLM_*` 已在内）；`.npmrc` 配代理，`@modelcontextprotocol/sdk` 实测可达（1.30.0） | MCP 进 full profile；新变量须追加白名单（§11）；SDK 锁 1.30.0 |

## 2. 架构总览

```
                    ┌─ apps/api（Nest，登录态）
                    │   qa/（SSE 问答 + 会话 + 缓存）   tokens/（PAT 自服务）
                    │   search/ history/ 改薄委托 ↓
packages/kb-core ───┤（新，无 Nest 依赖；「共享 service 层」落点 = design.md 决策 3）
                    │   project / auth-decrypt / retrieval / source / history-core
                    │   projects-meta / budget / audit / pat
                    ├─ apps/mcp（独立进程，非 Nest：node http + MCP SDK）
                    │   kb_explore / kb_svn_history / kb_projects（只读）
                    └─ apps/worker（budget.ts、audit.ts、codegraph-source.ts 改 re-export shim）
apps/web：QaView（流式对话）+ SettingsView（PAT 管理）+ qa-view-model.ts 纯逻辑
```

数据流（问答）：`web QaView → POST /projects/:id/qa (SSE) → api qa.service → kb-core（提词后的检索/组装）→ llm-client chatStream → 逐句引用校验 → SSE 事件族 → 前端渲染`。
数据流（MCP）：`Claude Code 等外部工具 → HTTP /mcp (Bearer PAT) → mcp auth → 限流 → kb-core → 结构化+文本双形态返回`。

## 3. kb-core 抽取（先决任务，最小 diff 策略）

**搬移清单**（全部「搬移 + 原路径 re-export shim」，既有 import 零改动）：

| 来源（现路径） | kb-core 去向 | 备注 |
|---|---|---|
| `apps/api/src/common/project-row.ts` | `project.ts` | `ProjectNotFoundError`（中性 Error）；api 侧异常映射留在控制器/服务边界 |
| `apps/api/src/history/project-auth.ts` | `auth-decrypt.ts` | `decryptProjectAuth` + `CredentialUnavailableError`；worker 的 resolveAuth 不动 |
| `apps/api/src/search/search.service.ts` 的检索核 | `retrieval.ts` | 符号/FTS/refs/impact + 信号量工厂 + hit→DTO（`buildBrowseUrl`）映射；`IndexNotReadyError`；api SearchService 委托 |
| `apps/worker/src/ai/codegraph-source.ts` | `source.ts` | `codegraphNodeArgs`/`parseCodegraphNodeOutput`/`UnparsableCodegraphOutputError` 唯一解析器纪律保持 |
| `apps/api/src/history/history.service.ts` 的查询/diff 核 | `history-core.ts` | commits 表纯 SQL 查询 + `svnDiffParsed`（repoRoot 剥离逻辑**唯一化**）；api 保留滞后补入队/LRU/asOf 编排 |
| `apps/worker/src/ai/budget.ts` | `budget.ts` | pickContext/flattenDiff/formatImpact/TRUNCATION_MARK |
| `apps/worker/src/sync/audit.ts` | `audit.ts` | writeAudit，kind 联合类型扩 `'qa' | 'mcp'`；worker 原文件改 re-export（35 调用点零改动） |
| （新写） | `projects-meta.ts`、`pat.ts` | 产品/项目清单；PAT 生成/校验/吊销（§6.2） |

回归防线：api 既有 search/history int 测试 + kb-core 新增单测。抽取不做任何行为变更（纯搬移）；若搬移中被迫改动行为，须在 plan 中单列并说明。

## 4. 数据模型（migration `1760000000003-AiQaMcp.ts` + packages/db 四实体）

```sql
qa_sessions      (id, user_id FK, project_id FK, title varchar(120), created_at, updated_at)
                 -- 会话绑定单项目（跨项目联合问答是非目标）；title=首问截断
qa_messages      (id, session_id FK, role varchar(9) CHECK IN ('user','assistant'),
                  content text, citations jsonb NULL, cached bool DEFAULT false,
                  degraded bool DEFAULT false, created_at)
                 -- INDEX (session_id, id)；assistant 消息落 citations 供回放
qa_cache         (key char(64) PK, project_id, question text, history_fingerprint char(64),
                  answer text, citations jsonb, max_rev int, created_at)
                 -- INDEX (project_id, created_at)；清理由 created_at 过期删除（可配，默认 30d）
personal_access_tokens (id, user_id FK, name varchar(64), token_hash char(64) UNIQUE,
                        prefix varchar(12), last_used_at timestamptz NULL,
                        revoked_at timestamptz NULL, created_at)
                 -- INDEX (user_id)；只存 sha256，明文仅生成时回显一次
```

`sync_events` **不改表**（kind varchar(16) 容纳 'qa'/'mcp'；project_id NOT NULL 的约束见 §6.4）。

## 5. RAG 流水线（检索先行，防幻觉三闸：上下文封闭 + prompt 约束 + 引用锚点校验）

### 5.1 提词（问题 → 检索词）

- **主路**：一次轻量 `llm.chat`（maxTokens 128，system 固定「从问题提取用于代码检索的英文标识符/关键词，输出 JSON 数组」）。产出 terms[]（≤8 个）。
- **兜底（LLM 不可用 / 未配置 / 调用失败 / 输出非法 JSON）**：启发式提取——问题中的英文 token（`[A-Za-z_][A-Za-z0-9_]{1,}`）拆 camelCase/snake_case，取 ≤8 个去重词。中文问题的兜底命中注定差，这正是「LLM 不可用 → 降级纯检索」三级里第二级的语义（§5.6），不是失败。
- 提词调用**不重试**（重试预算留给答案主调用）；耗时/失败写 `qa/info` 审计（`{step:'extract', fallback:true, reason}`）。

### 5.2 检索与组装

1. `retrieval.symbolSearch(workdir, terms 各一查, limit 20)` + `retrieval.fullText(workdir, terms, limit 20)`；按 (来源, score) 合并去重（键 `name@path:line`），取 top 8 符号。
2. `source.codegraphNode(workdir, symbol)` 取源码片段，**≤5 个符号**（沿用初审 `MAX_CONTEXT_SYMBOLS` 纪律：每个符号一次 CLI 进程，不设上限会把回答拖成分钟级）；单个失败不阻塞（记审计）。
3. top 3 符号的 `callers`（≤10 条/符号）作为「调用关系」段。
4. 组装优先级（design.md 决策 1）：**命中符号源码 > 调用关系 > 项目 README**（README 取工作副本根 `README*`，≤1k chars）。预算 `KB_QA_CONTEXT_BUDGET`（默认 8192，**单位与既有 budget.ts 同口径=字符**，非 token；沿用「预算单位只求量级可控」的既有立场）。复用 `pickContext`：**不做半条截断**（半段源码比没有更危险），单条装不下整条丢弃。
5. 截断发生时：上下文尾附 `TRUNCATION_MARK` + SSE `notice{kind:'truncated-context'}` 事件，回答 prompt 同步声明「上下文可能不完整」。

### 5.3 引用锚点校验（句级 hold-back 流式）

- **prompt 契约**：system 要求「回答中提及检索结果里的符号时，用 `[[符号名]]` 标记；未出现在上下文里的符号不得提及；上下文没有的内容回答『未在知识库中找到』」。
- **流式实现**：缓冲 delta 至句边界（`。！？!?.；;\n`）成句后处理：
  - 句内 `[[x]]` 逐个对照**检索命中集**（符号名集合，含 callers）；命中 → 输出该句（标记替换为空，同时发 `citation{symbol,url,line}` 事件）；
  - 未命中 → **剥离该句**（不输出）并计一条 `notice{kind:'stripped-sentence', symbol}`；
  - 句内无标记 → 原样输出（自然语言连接句不需要锚点）。
- 流结束：若剥离数 > 0，`done` 事件带 `stripped` 计数，且该回答标注「部分内容因未能定位已被剥离」。
- **不预测模型的格式纪律**：模型漏写 `[[..]]` 不构成校验失败（无法机械判定哪句话「该」有锚点）；防线只对「显式声称的符号引用」生效。这是机械可验证的边界，写进 prompt 与文档。

### 5.4 SSE 协议（`POST /projects/:id/qa`，body `{sessionId, question}`）

`Content-Type: text/event-stream` + `Cache-Control: no-cache` + `X-Accel-Buffering: no`（防 nginx 代理缓冲）。事件族（`event:` + JSON `data:`）：

| 事件 | data | 说明 |
|---|---|---|
| `meta` | `{sessionId, userMessageId, assistantMessageId, cached, maxRev}` | 首事件 |
| `delta` | `{text}` | 句级放行后的答案增量（引用标记已剥离） |
| `citation` | `{symbol, url, line}` | 句内校验命中，前端渲染可点链接 |
| `notice` | `{kind:'stripped-sentence'|'truncated-context', ...}` | 剥离/截断标注 |
| `degraded` | `{mode:'retrieval-only', hits:[{name,kind,path,line,url}]}` | 降级纯检索（§5.6 第二级） |
| `done` | `{citations[], cached, stripped, elapsedMs}` | 终态成功 |
| `error` | `{message}` | 终态失败（检索空走 done 而非 error，见下） |

**「未找到」是正常终态**：检索结果为空 → 不调 LLM，`delta` 输出固定文案「未在知识库中找到相关代码…」+ `done{}`（三级降级的第三级）。

### 5.5 缓存（含多轮语义）

- 键：`sha256(归一问题 + projectId + maxRev + historyFingerprint)`。`maxRev = commits 表 max(revision)`（KB 的知识状态，确定性强、零 svn 调用）；revision 前进 ⇒ 键变 ⇒ 天然失效。
- `historyFingerprint` = sha256(被纳入 prompt 的先前轮次 `[role, content]` 序列)；首轮为空 ⇒ **不同会话的相同首问互相命中**。
- **重复问题短路**：本问与同会话上一条 user 消息逐字相同 → 直接回放上一轮 assistant 答案（cached 标注，零 LLM 调用）——补齐 spec「同一用户连续问同一问题」字面场景（指纹键对同会话重复问必 miss，因指纹里含了上一轮）。
- 写入时机：`done` 且 `degraded=false`（降级答案不进缓存——它没有 LLM 判断，回放价值低且 hits 可能随索引变化）。写入用 repository（**不用 raw query**——上一 change 平台陷阱：raw UPDATE/DELETE 返回形态坑）。
- 命中回放：`meta{cached:true}` + 逐句 `delta` 回放 + `citation` 重发 + `done{cached:true}`（前端体验与非缓存一致）。

### 5.6 降级三级与并发护栏

| 级 | 触发 | 行为 |
|---|---|---|
| 1 | 答案调用超时/网络错 | **重试一次**（QA 层；llm-client 无内建重试）。两次 `chatStream` 间重置会话 sessionId |
| 2 | 重试仍失败 / LLM 未配置 / 提词与答案全不可用 | `degraded{hits}`：纯检索结果列表（符号+定位链接）+ 文案「AI 回答暂不可用」；`qa_messages.degraded=true` 落库 |
| 3 | 检索（含启发式兜底）也为空 | 固定「未找到」应答（正常终态） |

降级**只影响问答面**：不抛 5xx、不写 error 审计刷屏（每会话至多一条 `qa/info{reason:'llm-unavailable'}`，按 (project, hour) 去重——沿用告警去重纪律）。

护栏：全局并发 `KB_QA_MAX_CONCURRENT`（默认 4，超出 429）；单用户并发 1（同用户第二个未完成请求 429）。**不依赖 nginx 新限流区**（SSE 长连接 + session 态，进程内信号量语义更准）。

### 5.7 多轮会话

- 历史纳入：先前轮次按 `role/content` 交替拼入 prompt，**≤6 轮且 ≤2k chars**（从最旧截断，截断时 prompt 声明「更早的对话已省略」）；剩余预算给当前轮检索上下文（§5.2 的 8k 为总预算）。
- 会话生命周期：`POST /qa/sessions {projectId}` 创建；`GET /qa/sessions?projectId=`（本人的，倒序）；`GET /qa/sessions/:id`（含 messages）；`DELETE /qa/sessions/:id`（软感删除——直接删行，qa_cache 不动）。
- 每问必答的独立性：追问与首问走同一流水线（缓存键含指纹，§5.5）。

## 6. MCP Server（`apps/mcp`，独立进程）

### 6.1 进程与传输

- node:http + `@modelcontextprotocol/sdk@1.30.0`（**锁版本**），`StreamableHTTPServerTransport` **stateless 模式**（`sessionIdGenerator: undefined`，每请求新建 transport+connect），端点 `POST /mcp`。
- `GET /healthz` 免鉴权（compose healthcheck 用）。
- 端口 `KB_MCP_PORT`（默认 3100），暴露方式与 api 一致（compose 端口映射）。
- 用户裁决（2026-09-20）：**只做 HTTP streamable 单传输**；stdio 落选理由：部署形态是服务端容器 + 工作站客户端，stdio 要求本地进程 + 本地 DB 连接，不合实际。

### 6.2 PAT 鉴权（kb-core `pat.ts`）

- 生成：`kbp_` + 43 位 base64url（32 bytes 随机）；**明文仅生成响应回显一次**；库存 `sha256` + `prefix`（前 8 位，供辨认）。timing 安全性由「sha256 后索引查」结构保证（哈希查找无逐字节比较面）。
- 校验：`Authorization: Bearer kbp_...` → sha256 → 查表 → 未吊销 → 更新 `last_used_at`（节流：≥60s 才写，避免每请求一写）→ 返回 `{id, username, role}`。
- 失败语义：缺失/无效/已吊销一律 `401 {"error":"invalid_token"}`（不区分原因——不泄露 token 存在性；与 hookToken 404 纪律同源）。
- 限流：进程内令牌桶，按 user_id，`KB_MCP_RATE_LIMIT_PER_MIN`（默认 30/分钟，突发 10）；超限 `429`。进程重启清零（单进程部署，可接受，记为边界）。

### 6.3 三工具契约（全部只读；无 admin 工具 → 「权限等同」以**不注册**达成）

| 工具 | 输入 | 输出（text + structuredContent 双形态） | 错误语义 |
|---|---|---|---|
| `kb_explore` | `{project: "产品/项目" 或 id, query, mode: "symbol"\|"full"\|"refs"\|"impact", symbol?, limit?}` | 符号/全文/调用链/影响面命中，逐条 `{name,kind,path,line,url,absoluteUrl?}` | 项目不存在 → 明确报错 + 可用项目清单提示（spec 场景）；索引未就绪 → 提示就绪状态 |
| `kb_svn_history` | `{project, action: "log"\|"diff", limit?, from?, to?, rev?, q?}` | log：commits 表行（rev/author/date/message/changedCount）；diff：unified diff 文本（`KB_MCP_DIFF_MAX_CHARS` 默认 20k 截断 + 标注） | 同上；svn 不可达 → 「svn 不可达」错误（不 5xx 崩溃） |
| `kb_projects` | `{}` | 产品/项目清单（slug、index_status、lastSyncedRev） | — |

`absoluteUrl` = `KB_WEB_BASE_URL` + 相对 url（未配置则只有相对 url，与通知链接同口径）。

### 6.4 审计与边界

- `kb_explore`/`kb_svn_history` 每调用写 `sync_events kind='mcp'`（status ok/error；detail `{tool, user_id, ms, error?}`；**不含 token/哈希/明文**）。
- **kb_projects 不写审计**：`sync_events.project_id NOT NULL`，该表无项目维度——已知边界，不为此改表（记入文档与 §13）。
- **MCP 路径零写副作用**：kb_svn_history 的 log 直读 commits 表，**不做** api HistoryService 的滞后补入队（入队是写动作，违背只读面）；数据滞后由工具输出里的 `asOf` 提示。
- 进程持有 `KB_MASTER_KEY`（解密 svn 凭据）与 products 只读挂载（codegraph 查询用）——与 worker 同信任域，非新增暴露面；svn log/diff 全部走 URL，**不触碰工作副本**。

## 7. API 面（apps/api 新增）

- `qa/`：`POST /projects/:id/qa`（SSE，登录态）、`GET/POST /qa/sessions`、`GET/qa/sessions/:id`、`DELETE /qa/sessions/:id`。controller 薄，编排全在 qa.service（依赖 kb-core + llm-client）。
- `tokens/`：`GET /me/tokens`（只回 `{id,name,prefix,lastUsedAt,revokedAt,createdAt}`）、`POST /me/tokens {name}`（201 + `{token}` **唯一一次明文**）、`DELETE /me/tokens/:id`（吊销）。登录态自服务，无 admin 面。
- 引用校验/提词/SSE 事件构造均为**纯函数模块**（`apps/api/src/qa/*.ts`，单测不启 Nest）；SSE 事件类型定义放 `@kb/shared`（web 复用类型，同 ProjectViewDto 模式）。
- nginx：响应自带 `X-Accel-Buffering: no` 即可，不改 ops/nginx.conf（QA 不加限流区，理由 §5.6）。

## 8. 前端（apps/web 新增）

- 路由 `/qa`、`/settings`（`routes.ts` + 导航两项：问答、个人设置）。
- `QaView.vue`：左会话列表（项目切换 + 新建会话 + 删除），右对话流。流式渲染、引用链接（复用 `/browse/...` 路由跳转）、缓存/降级/剥离标注（cached 徽标、degraded 横幅、stripped 提示）。**纯文本渲染 + 引用链接，不引入 markdown 渲染器**（prompt 要求纯文本作答——边界记录 §13.5）。
- `SettingsView.vue`：PAT 列表/生成（弹窗一次性展示明文 + 复制按钮 + 「关闭后不可再见」警示）/吊销。
- `qa-view-model.ts`：SSE 行拆包（纯函数）、消息状态机（streaming/done/degraded/cached）、会话标题截断——**可测逻辑全部出 SFC**。仓规：不做 `.vue` 组件测试；`vue-tsc` 构建期是组件类型唯一防线；用源码断言 spec（`qa-wiring.spec.ts`）钉住「QaView 消费 view-model / SettingsView 调 token API」的接线。

## 9. 安全语义（沿平台既有纪律）

- PAT：生成/吊销自服务；库内只存 sha256；响应只回 prefix 掩码形态；明文仅一次；无效统一 401 不泄露存在性；限流 + last_used_at 可见性。
- 凭据：MCP/api 解密共用 kb-core `auth-decrypt`（AES-256-GCM 三元组）；任何日志/审计/错误不落 `*_enc/*_iv/*_tag` 或明文凭据。
- products/ 只读原则：MCP/问答对工作副本只做只读查询（codegraph `-p`）；svn 操作全走 URL；不产生任何写副作用。
- 审计不含敏感：detail 白名单字段；qa/mcp kind 扩展不改既有语义。

## 10. 测试策略

| 层 | 内容 |
|---|---|
| 单测 | kb-core：retrieval 合并去重/信号量、budget（既有搬移用例随迁）、pat 生成/校验、audit kind、history-core 剥离；api qa：提词兜底提取器、引用校验（命中/剥离/无标记句）、缓存键（指纹/短路）、SSE 事件构造；web：qa-view-model（SSE 拆包/状态机/标题） |
| int（KB_IT=1） | fake LLM 流：缓存命中/指纹隔离/重复短路、降级一二级、检索空「未找到」、引用剥离落库、会话 CRUD 与越权（只读本人的）；PAT：生成-校验-吊销-401 语义-掩码；MCP：SDK `InMemoryTransport` 直连 McpServer（注入鉴权上下文）全工具 + 项目不存在场景 + 无效/已吊销 token（HTTP 层单测）+ 限流 |
| 真实端点冒烟 | `qa-smoke.int.spec.ts`：真 LLM 提 FGV100 真实问题，断言非空回答 + citations ≥1 + url 形如 `/browse/...`。**判门统一 `loadPlatformConfig`**（根治上一 change S-10「门判据不同源」）；MCP 冒烟对真 DB 三工具各一发 |
| 实测（tasks 4.1） | 本仓库 Claude Code 会话 `claude mcp add -t http kb http://<host>:3100/mcp -H "Authorization: Bearer kbp_..."` 后：kb_explore 查 FGV100 符号/调用链 → kb_svn_history 追问 log/diff（spec 场景原文）；记录进 `docs/kb-platform/e2e-*.md` |
| 前端 | qa-view-model spec + qa-wiring/source 断言 + vue-tsc（仓规无组件测试） |

E2E 验收场景映射（tasks 4.2）：缓存命中=int ①；LLM 故障降级=int ②；MCP 无效 token 拒绝=int ⑥；user 权限边界=「不注册 admin 工具」+ int 断言工具清单无写类。

## 11. 配置面（新变量 + compose 白名单**必须追加**，否则容器收不到）

| 变量 | 默认 | 说明 |
|---|---|---|
| `KB_QA_CONTEXT_BUDGET` | 8192 | QA 上下文预算（字符，含历史份额） |
| `KB_QA_MAX_CONCURRENT` | 4 | 全局 QA 并发 |
| `KB_QA_CACHE_TTL_DAYS` | 30 | qa_cache 过期清理 |
| `KB_MCP_PORT` | 3100 | MCP 端口（容器内恒 3100，映射走 `KB_MCP_PORT`） |
| `KB_MCP_RATE_LIMIT_PER_MIN` | 30 | MCP 用户级限流 |
| `KB_MCP_DIFF_MAX_CHARS` | 20000 | diff 工具输出截断 |

compose：`mcp` 服务进 `profiles: ["full"]`，env 复用 `*appenv` 锚 + 上表 MCP 变量；挂 products 只读；healthcheck 打 `/healthz`。api 服务 env 追加 QA 三变量。`deploy.md` 变量表同步。

## 12. 风险与取舍

| 风险 | 缓解 |
|---|---|
| kb-core 抽取回归（触碰在跑的 search/history） | 纯搬移 + shim 再导出（零 import 改动）；既有 int 测试兜底；plan 中列为独立任务先行 |
| 内网 LLM 非标准行为（SSE 差异等） | llm-client 已收敛适配（上一 change 实测）；QA 复用同一适配层，不另开第二份 |
| 提词质量差 → 检索空 | 第三级「未找到」是明确应答非故障；冒烟用 FGV100 真实问题校准 prompt |
| 模型不守 `[[..]]` 格式 | 校验只对显式标记生效（机械可验证边界，§5.3）；漏标不判失败 |
| MCP SDK 版本漂移 | 锁 1.30.0；升级另立任务 |
| token 泄露 | 可吊销 + 401 不泄露存在性 + 限流 + last_used_at |
| 多轮 prompt 膨胀 | 历史份额硬顶（≤2k/≤6 轮）+ 总预算封闭 |
| SSE 被代理缓冲 | `X-Accel-Buffering: no` + 无压缩中间件；dev 走 vite 代理实测 |

## 13. 与 OpenSpec 产物的偏差记录（归档时对齐口径）

1. **任务 1.1「新建 llm-client」→ 复用**：`packages/llm-client` 已由 svn-commit-notify-review 交付（chat/chatStream/health/超时/掩码）。本 change 对其只做「QA 接入 + 冒烟验收确认」，不重建。tasks.md 条目不动，语义按本条解释。
2. **「buildContext」措辞**：codegraph 无此 API；delta spec 已按用户裁决回改为「符号检索 + 全文检索 + 符号源码片段取回」（Spec Patch，2026-09-20）。design.md（OpenSpec）决策 1 原文的 buildContext 表述以本条为准。
3. **「stdio/独立端口」→ HTTP streamable 单传输**：用户裁决（2026-09-20）。stdio 需本地进程 + 本地 DB，不合服务端部署形态。
4. **会话持久化超 proposal 最小口径**：proposal 未明说持久会话；用户裁决选 DB 持久多轮（qa_sessions/qa_messages），缓存语义相应含指纹（§5.5）。
5. **不引入 markdown 渲染器**：回答按纯文本 + 引用链接渲染，prompt 约束纯文本作答。若未来要富文本，另立前端任务。
6. **kb_projects 不写审计**：`sync_events.project_id NOT NULL` 所限，记为已知边界，不为此改表。
