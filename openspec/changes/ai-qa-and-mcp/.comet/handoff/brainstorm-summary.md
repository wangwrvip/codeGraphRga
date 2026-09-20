# Brainstorm Summary

- Change: ai-qa-and-mcp
- Date: 2026-09-20

## 现状盘点（本轮实测，均已核实到 file:line）

proposal 写作于 2026-09-17；此后 svn-commit-notify-review 交付了一批它假设不存在的资产：

- **llm-client 已完整**（`packages/llm-client`）：chat / chatStream（SSE，丢 reasoning_content）/ health 探活 / 整调用 deadline（起表到 body 读完）/ key 掩码。**无内建重试** ⇒ 决策 6 的「重试一次」放 QA 服务层。tasks 1.1 由「新建」变为「复用 + 验收确认 + 按需小扩展」。
- **检索封装已存在**（change 3）：`apps/api/src/search/search.service.ts`（symbol query / FTS5 全文 / callers / callees，每项目信号量 ≤3，索引未就绪 409，`toDto` 统一走 `buildBrowseUrl`）。
- **历史已存在**：`apps/api/src/history/history.service.ts`（commits 缓存表为事实源 + svn diff/compare + LRU + 503 降级）；`packages/svn-client` log/diff；凭据解密 `apps/api/src/history/project-auth.ts`（api 本地，worker 另有一份）。
- **上下文预算纯函数已存在**：`apps/worker/src/ai/budget.ts`（pickContext 不做半条截断 / flattenDiff / formatImpact）。
- **审计**：`sync_events`（**project_id NOT NULL**；kind 为 varchar 白名单，可扩 'qa'/'mcp'）；`writeAudit` 在 worker 本地（apps/worker/src/sync/audit.ts）。
- **配置/部署**：KB_LLM_* 已进 compose 显式 env 白名单；api/worker/web 均在 `profiles: ["full"]`；`@modelcontextprotocol/sdk` 经代理可达（实测 1.30.0）。
- **PAT 不存在**：全仓只有 session（cookie）鉴权 + 项目级 hookToken。个人访问令牌（表 / 生成吊销 API / 个人设置页 / MCP 校验）**须在本 change 内新建**。
- **codegraph 无 buildContext API**：检索面实为 query / FTS / callers / callees / impact / `codegraph node <symbol>`（源码片段）；CLI `explore` **无 --json**（文本输出，解析易碎，不采）。⇒ delta spec 中 “buildContext” 措辞与事实不符（候选 Spec Patch，见下）。

## 确认的技术方案

**用户已裁决（2026-09-20）**：① MCP 传输 = HTTP streamable（单传输）；② 会话形态 = **DB 持久多轮会话**（非最小方案，含追问上下文）；③ 检索入口 = LLM 提词 + 启发式兜底；④ Spec Patch 同意回改 buildContext 措辞。

**多轮会话的缓存语义（② 的推论，设计补齐）**：
- `qa_sessions`（user_id + project_id，会话绑定单项目）/ `qa_messages`（role user|assistant，content/citations/cached/degraded 落库）。
- 缓存 key = sha256(问题 + projectId + maxRev + **historyFingerprint**)；historyFingerprint = 被纳入 prompt 的先前轮次的哈希（首轮为空 ⇒ 不同会话问同一首问仍互相命中，spec 缓存场景达成）。
- **重复问题短路**：本问与同会话上一问逐字相同 → 直接回放上一轮答案（cached 标注，零 LLM 调用）——补齐 spec「同一用户连续问同一问题」的字面场景（指纹键单独覆盖不了它）。
- 历史预算份额：先前轮次 ≤2k chars、≤6 轮，超出从最旧截断；剩余预算给当前轮检索上下文。

### 架构分叉：MCP / QA 与 api 的共享方式

- **方案 A（推荐）**：抽 `packages/kb-core`（**无 Nest 依赖**）：project-row + workdirOf + decryptProjectAuth、检索核心（query+FTS+refs+node 源码+信号量+url 映射）、历史核心（commits 查询 + svn diff 解析 + repoRoot 剥离）、项目元信息、PAT 校验纯函数、writeAudit（kind 扩 'qa'/'mcp'）。api 的 SearchService/HistoryService 改薄委托（既有 int 测试兜回归）；QA 服务与 MCP 都吃 kb-core。
  - 理由：上一 change S-1 教训（「两条拼装分处两包会静默漂移」）；解密/项目行胶水若 MCP 自写将是**第三份拷贝**。
- 方案 B（否决候选）：MCP 直接组合 codegraph-client/svn-client/db + 自写胶水——零 api 改动，但复现 S-1 漂移面。
- 方案 C（否决候选）：MCP 做 api 的 HTTP 薄代理——api 需新增 PAT 鉴权路径 + 网络跳数 + 生命周期耦合，违背 design.md 决策 3。

### RAG 流水线（检索先行）

问题 → **提词**（轻量 LLM 调用提取检索词，输出 terms；LLM 不可用→启发式提取问题中的英文标识符）→ 检索（symbol query + FTS 各 topN 合并去重）→ 符号源码（`codegraph node`，≤5 个，同初审纪律）→（可选 top 符号 callers）→ 8k 预算组装（复用 pickContext 语义：符号源码 > 调用关系 > 项目 README）→ chatStream 流式 → **逐句引用校验**（prompt 要求 `[[symbol]]` 标记；句子完成时校验：命中→替换为定位链接；未命中→剥离该句并插标注事件）→ done 事件（citations + 缓存写入）。

- 缓存 key = sha256(归一问题 + projectId + maxRev(commits 表))；命中不调 LLM，按 SSE 回放缓存答案 + cached 标注。
- 降级三级：LLM 超时→重试一次（QA 层）→ 纯检索结果列表 + 「AI 回答暂不可用」→ 检索空→「未找到」明确应答。
- SSE 端点：`POST /projects/:id/qa`（text/event-stream；事件：meta/delta/citation/degraded/done/error）。

### MCP Server

`apps/mcp` 独立进程（非 Nest：node http + @modelcontextprotocol/sdk）；三工具 kb_explore / kb_svn_history / kb_projects（只读，无 admin 工具——「权限等同」场景以「不注册」达成）；PAT Bearer 鉴权（sha256 落库、响应只回掩码、可吊销、last_used_at）；用户级限流（进程内令牌桶）；审计 sync_events kind='mcp'（只记 project 级工具调用——project_id NOT NULL 所限；kb_projects 不记）；compose `profiles: ["full"]` + /healthz 免鉴权健康检查；需要 KB_MASTER_KEY（解密 svn 凭据）与 products 只读挂载（codegraph 查询用）。

### 测试策略

单测（kb-core 纯函数：检索组装/预算/引用校验/缓存键/PAT/限流；web qa-view-model + SSE 拆包纯函数）；int（fake LLM 流：缓存命中/两级降级/引用剥离；PAT 生成-校验-吊销与掩码；MCP 用 SDK InMemoryTransport 全工具 + 无效/已吊销 token + 项目过滤场景）；真实端点冒烟统一以 `loadPlatformConfig` 判门（吸取 S-10 门判据不同源教训）；Claude Code 实测接入（tasks 4.1）以本会话连 MCP 查 FGV100 并记 E2E。仓规：不做 .vue 组件测试，vue-tsc 构建期是组件类型唯一防线 + 源码断言 spec 替代。

## 关键取舍与风险

- 抽 kb-core 触碰 api 既有 search/history 模块（中风险）——由既有 int 测试兜底；换取单一事实源。
- LLM 提词 = 每问多一次轻量调用（~1-2s 延迟）；换中文问题→英文标识符的检索命中率。启发式兜底保证降级路径零 LLM 依赖。
- 逐句引用校验采用「句级 hold-back 流式」：不牺牲流式体验的前提下满足「未命中剥离并标注」。
- sync_events.project_id NOT NULL ⇒ kb_projects 工具不写审计（记为已知边界，不为此改表）。
- MCP 进程持有 KB_MASTER_KEY（解密凭据）——与 worker 同信任域，非新增暴露面。
- 大仓库检索慢：沿用既有信号量与 60s 查询超时；QA 检索条数上限 + 预算截断兜底。

## 测试策略

（并入上方「确认的技术方案」段落）

## Spec Patch（候选，待用户确认）

`specs/code-qa-rag/spec.md`「检索先行问答」正文 “（buildContext + 符号/调用链查询）” → “（符号检索 + 全文检索 + 符号源码片段取回）”。理由：buildContext API 不存在；不回改则归档后成为错误需求陈述（同上一 change D-1 教训）。仅措辞修正，不改结构与范围。

## 待确认决策点（已全部裁决，2026-09-20）

1. MCP 传输：**HTTP streamable**（单传输）
2. QA 会话形态：**DB 持久多轮会话**（qa_sessions/qa_messages + 追问上下文 + 上述缓存语义）
3. 检索入口：**LLM 提词 + 启发式兜底**
4. Spec Patch：**同意回改** buildContext 措辞

剩余阻塞点：无。Step 1c 已确认（2026-09-20：「确认，落盘 Design Doc」），进入 Design Doc 落盘与状态推进。
