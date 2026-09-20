---
comet_change: svn-commit-notify-review
role: technical-design
canonical_spec: openspec
archived-with: 2026-09-20-svn-commit-notify-review
status: final
---

# Design Doc：提交监听 · 影响面通知 · 在线评审 · AI 初审（svn-commit-notify-review）

> 上游事实源：`openspec/changes/svn-commit-notify-review/`（proposal.md / design.md / tasks.md / specs/*）。
> 本文件是对 OpenSpec 高层方案的**深度技术细化**，不重写需求 spec。
> 基座事实（change 1/2/3 已归档）：NestJS api(:3100)/worker/web、两级鉴权、commits 缓存表、
> sync_events 审计、AES-256-GCM 凭据三元组 + 掩码、svn-client（log/diff/info/update）、
> codegraph-client（CliCodegraphClient / CodegraphQueryClient）、统一链接 `buildBrowseUrl`、
> diff 解析器与 `DiffViewer` 组件、LruTtlCache、`getProjectRow`/`workdirOf`。

## 0. 总体结构与数据流

```
svn 服务器 ──(post-commit hook, 可选加速)──▶ POST /hooks/svn/:projectId ──▶ Redis 唤醒键
     │                                                                        │
     └──(轮询兜底, 每项目 60s 默认)──────────────────────────────────────────┤
                                                                              ▼
                                    watch 任务（取 svn log 增量 + 推进游标）
                                                                              │
                          ┌───────────────────────────────────────────────────┘
                          ▼
        复用 change 2 同步管道：svn update → 增量 index → commits upsert
                          │
                          ▼
                 impact 任务（diff 行区间 → 符号 → 调用方）
                          │
                          ▼
        notify 任务（按批次聚合一条 → 订阅过滤 → 静默判定 → 渠道投递 / 站内信）
                          │
                          ▼
        自动建评审（按 review_routes 指派）→ 超时 delayed job → 人工流转 → 结果通知提交人
                          │
                          ▼
        AI 初审（llm-rag 默认 / claude-headless 可选）→ Findings 落 review_comments(source=ai)
```

worker 侧新增 4 个任务处理器，api 侧新增 3 组 REST 模块，web 侧新增 3 个页面。

## 1. 提交监听（watch）

### 1.1 游标与幂等

- **唯一事实源是 `projects.last_synced_rev`**（change 2 已建列）。hook 与轮询两条路都只经由它推进，
  因此「漏」由轮询兜底、「重」由游标去重，不引入事件双路径的一致性风险。
- watch 一次执行：`svn log <url> -r {last+1}:HEAD`（复用 `SvnClient.log` 的 `fromRev`）→
  有新记录才触发同步管道（`SvnSyncProcessor` 语义），否则空转返回。

### 1.2 调度

- BullMQ **repeatable job，每项目一个**：jobId = `watch:{projectId}`，`repeat: { every: interval*1000 }`。
- 间隔取 `projects.watch_interval_sec`（可空 → 全局默认 `KB_WATCH_INTERVAL_SEC`，初值 60）。
- 全局并发上限：worker 侧 `Worker` concurrency 保持 1（与 change 2 一致），并按
  `KB_WATCH_MAX_PROJECTS_PER_TICK` 限制单轮扫描的项目数，避免项目多时形成风暴。
- 间隔变更（管理端改项目配置）→ 移除旧 repeatable job 再按新间隔重建。

### 1.3 hook 端点

```
POST /hooks/svn/:projectId
Header: X-KB-Hook-Token: <项目级 token 明文>
```

- token 校验：项目行存 `hook_token_enc` 三元组（复用凭据加密），解密后**定时安全比较**（`timingSafeEqual`）。
  未配置 token 的项目 → 404（不接受匿名 hook）。
- 命中后**只做一件事**：写 Redis 键 `kb:hook:wake:{projectId}`（SET + TTL），返回 202。
  **不触发业务、不碰游标**——watch 任务下一轮或即时轮询读该键后自行决定是否处理。
- 端点本身幂等：重复调用只覆盖同一个键，无副作用（对应 spec「重复调用无副作用」场景）。

### 1.4 watch 链路串联

复用 change 2 的 `SvnSyncProcessor`：`svn update` → 增量 `codegraph index` → commits upsert → 终态回写。
watch 在处理器返回后读取本批次新增的 revision 列表（`last_synced_rev` 区间），交给 impact 任务；
**同步失败不进入 impact/notify**，按既有失败语义重试与终态告警。

## 2. 影响面（impact）

### 2.1 算法

1. 取该 revision 的 diff（复用 `SvnClient.diff` + `parseUnifiedDiff`）。
2. 对每个变更文件，用其**变更后的行区间**去 codegraph 项目的节点表匹配符号：
   `nodes.file_path = ? AND kind <> 'file' AND start_line <= 区间上界 AND end_line >= 区间下界`。
3. 命中的符号逐个取影响半径（**`codegraph impact <symbol> --json`**，经 `CodegraphQueryClient` 新增的 `impact()`）。
4. 结果聚合去重，按「变更符号 → 其调用方」两层结构落库。

**两条实测事实（2026-09-18 本机核实，实现必须遵守）**：

- **影响半径用 `impact`，不是 `affected`**。`codegraph affected` 的语义是「找出被改动源文件影响的**测试文件**」，与影响半径无关；
  影响半径是 `codegraph impact <symbol> [-d depth] --json`（其 JSON 数组字段名叫 `affected`，容易误读）。
  上游 `openspec/.../design.md` 写的「getImpactRadius/affected」表述不准确，以本条为准。
- **行区间匹配必须带 `kind <> 'file'`**。索引为每个文件额外建了一个 `kind='file'` 的整文件节点
  （实测 `SoftKeyBoard.cpp(1-1280)`、`StorePicMgr.c(1-846)`，全库 3043 个）。不加这条过滤，
  **任何行区间都会命中该文件节点**，符号级永远「有命中」，§2.2 的文件级降级将永不触发。

### 2.2 降级链

| 情况 | 行为 |
|------|------|
| 行区间命中不到任何符号（宏、生成代码、纯新增空行） | **整文件降级**：取该文件全部符号，标 `level: 'file'` |
| 文件级也取不到符号 | 该文件记 `level: 'file'`, `symbols: []`，附文件路径，不报错 |
| codegraph 查询失败（索引缺失/CLI 失败） | 整个 impact 标 `level: 'unavailable'` + 原因，**不阻塞通知**，通知里省略影响面段落 |

### 2.3 落库与接口

- `commits.impact` jsonb：
  ```json
  { "level": "symbol|file|unavailable", "computed_at": "...", "reason": "可选",
    "files": [ { "path": "a.c", "level": "symbol",
                 "symbols": [ { "name": "...", "path": "a.c", "line": 513, "url": "/browse/..." } ],
                 "callers": [ { "name": "...", "path": "b.c", "line": 88, "url": "/browse/..." } ] } ] }
  ```
- `GET /projects/:id/commits/:rev/impact` → 直接回该 jsonb（登录可读）。
- 影响面计算是**独立 worker 任务**，串在 sync 之后；失败只影响通知/评审页质量，不回滚已入库的 commits。

## 3. 通知（notify）

### 3.1 渠道抽象

```ts
export interface RenderedMessage { title: string; markdown: string; url?: string; level: 'info' | 'alert' }
export interface NotifierChannel {
  readonly kind: 'wecom' | 'dingtalk' | 'email';
  send(target: ChannelTarget, msg: RenderedMessage): Promise<void>;   // 失败抛错，由上层记审计
}
```

- 三实现：`WecomChannel`（自建应用 corpid/corpsecret/agentid → `gettoken` → `message/send`）、
  `DingtalkChannel`（自定义机器人 webhook + 加签）、`EmailChannel`（SMTP，nodemailer 或裸 `node:net`）。
- **扩展点**：新增渠道 = 新增一个实现 + 注册表加一项；将来接微信/Hermes 只需再写一个实现，核心不动。
- 每实现带 `verifyConfig()`（发送前轻校验，管理端可点「测试发送」）。
- **绝不把渠道凭据下发给前端**：API 只回 `{ kind, enabled, maskedHint }`。

### 3.2 凭据模型（每项目独立）

新表 `notification_channels`：

| 列 | 说明 |
|----|------|
| `project_id` | 外键 → projects |
| `kind` | `wecom` / `dingtalk` / `email` |
| `config_enc` / `config_iv` / `config_tag` | 渠道配置 JSON 的 AES-256-GCM 三元组（复用 `createCredentialCipher`） |
| `masked_hint` | 展示用掩码（如 `corpid=ww1***, agentid=100***`） |
| `enabled` | 开关 |
| `updated_at` | |

唯一约束 `(project_id, kind)`。加密在 api（管理端写入），**解密只在 worker**。

### 3.3 订阅与用户偏好

- `subscriptions(id, user_id, project_id, path_pattern NULL)`：`path_pattern` 为空 = 订阅整个项目；
  否则按 glob 匹配**变更文件相对路径**（任一文件命中即通知该用户）。glob 语义与评审路由**共用同一个匹配器**。
- `user_notify_prefs(user_id, kind, address)`：用户在某渠道上的投递地址（企微 userid / 邮箱 / 钉钉手机号），
  唯一约束 `(user_id, kind)`。用户在 profile 里选「我走哪个渠道」= 该表里配置了地址的渠道。

### 3.4 聚合与渲染

- **聚合单位 = 一次 watch 批次**（spec「聚合防轰炸」场景）：批次内 N 个 revision 渲染成**一条** markdown，
  含：项目徽标、revisions 列表（rev/作者/时间/摘要）、影响面摘要（每 rev 一行「改动符号 + 主要调用方」）、
  评审链接（`buildBrowseUrl` 同款定位链接 + 评审页链接）。
- 渲染是纯函数 `renderBatch(batch, impactByRev) → RenderedMessage`，**单测覆盖**，渠道实现只负责投递。
- 超过 `KB_NOTIFY_MAX_REVS_PER_MESSAGE`（默认 20）时折叠为「…另有 N 个提交」。

### 3.5 静默时段与告警豁免

- 项目级配置 `quiet_hours`（如 `{"from": "22:00", "to": "08:00", "tz": "Asia/Shanghai"}`）。
- 静默期内：`level === 'info'` 的批次**只写站内信不推送**；`level === 'alert'`（同步失败、引擎故障等）**不受静默限制**。
- 判定是纯函数 `isQuietAt(now, quietHours) → boolean`，单测覆盖跨零点区间。

### 3.6 站内信兜底

- 表 `notifications(id, user_id, title, body, link, level, read_at, created_at)`。
- **兜底规则**：用户没有可用渠道（未配 address / 项目未配渠道 / 渠道投递失败）时，站内信仍然写入。
  即站内信不是「渠道之一」，而是**永远写入的落点**，通知中心页读它。

### 3.7 LLM commit 摘要（可选）

- 项目级开关；开启时对每个 revision 调 LLM 生成一句话摘要，**失败/超时降级为原始 message**。
- 与 AI 初审共用 LLM 适配层（见 §5.1），不重复实现客户端。

## 4. 评审工作流

### 4.1 数据模型

- `reviews(id, project_id, revision, status, assignee_ids int[], default_reviewer_ids int[] NULL,
  created_at, decided_at NULL, decided_by NULL, ai_state, ai_engine NULL, ai_error NULL)`
  - `status`：`pending` → `reviewing` → `approved` / `rejected`
  - `ai_state`：`pending` / `done` / `unavailable`（AI 初审独立状态，**不影响** status）
  - 唯一约束 `(project_id, revision)`（同一 revision 不重复建评审）
- `review_comments(id, review_id, path NULL, line NULL, body, author_id NULL, source, engine NULL, created_at)`
  - `source`：`human` / `ai`；`author_id` 为 NULL 当且仅当 `source='ai'`
  - 行级评论要求 `path` 与 `line` 同时非空；整体评论两者为 NULL
- `review_routes(id, project_id, pattern, reviewer_ids int[], priority)`
- `subscriptions`（见 §3.3）

### 4.2 状态机与权限

- 流转规则：`pending → reviewing`（首次评论或显式「开始评审」）、`reviewing → approved|rejected`。
  允许 `pending → approved|rejected` 的直接终审（评审人看 diff 后直接判定）。
- **权限**：仅 `assignee_ids` 内的人或 `admin` 可流转；其他角色 403。
  由服务层的单一出口 `transition(reviewId, actorId, to, comment?)` 强制，**不在控制器做**。
- 权限矩阵用**集成用例**覆盖：指派人 ✓ / 非指派人 ✗ / admin ✓ / 未登录 401。

### 4.3 自动建评审与路由

- `projects.auto_review = true` 且新 revision 到达 → 建 `pending` 评审。
- 路由：取该 revision 的**变更文件相对路径集合**，按 `review_routes.priority` 升序逐条 glob 匹配，
  **首个命中的规则**决定 `assignee_ids`；都不命中 → 用项目默认评审人（`projects.default_reviewer_ids`，可空）。
- 命中可多个文件多条规则时，取优先级最高的一条（不做人员并集，避免指派人爆炸）。
- 指派后给评审人发「指派通知」（走 §3 管道，`level='info'`）。

### 4.4 超时提醒

- 建评审时投递 BullMQ **delayed job**：jobId = `review-timeout:{reviewId}`，
  delay = `projects.review_timeout_hours`（可空 → 全局默认 24）。
- 评审到达终态时**移除该 job**（`removeOnComplete` + 显式移除）。
- 提醒后可按 `review_escalate_hours` 再调度一次升级提醒（发给 admin），最多一次。

### 4.5 结果回流

- 评审到达终态 → 通知**提交人**（`commits.author` 映射到平台用户；映射不到则只写站内信 + 记录未投递原因）。

## 5. AI 初审

### 5.1 LLM 适配层（`packages/llm-client`）

```ts
export interface LlmClient {
  chat(req: { system?: string; user: string; maxTokens?: number; timeoutMs?: number }): Promise<string>;
  chatStream(req: ...): AsyncIterable<string>;   // 只回 content，reasoning_content 单独产出或丢弃
  health(): Promise<boolean>;
}
```

**已实测的端点事实（写死在设计的约束里，实现必须遵守）**：

- OpenAI 兼容根为 `{KB_LLM_BASE_URL}/v1`（裸 base 下的 `/models` 是 404）。
- **每个请求必须带 `x-opencode-session: <UUID>` 头**，否则 400 `MissingSessionID`。
  适配层内部生成并**按会话复用**该 UUID（同一问答/同一次初审共用一个，便于上游路由与缓存）。
- `deepseek-v4.1-flash` 是**推理模型**：SSE 增量先发 `reasoning_content`（思考）再发 `content`（答案）。
  适配层**只把 `content` 作为答案**返回，`reasoning_content` 不混入。
- **预算必须给 reasoning 留量**：实测 `max_tokens=20` 时 reasoning 吃满、`content` 为空；
  `max_tokens=300` 时 reasoning 164 字 / content 44 字。因此 `maxTokens` 的默认值不低于 **1024**，
  且调用方传入的「输出预算」要按 **~4×** 放大后再作为 `max_tokens` 下发。
- 端点是**公网服务**（当前值），但**必须可配置**：`KB_LLM_BASE_URL` / `KB_LLM_API_KEY` / `KB_LLM_MODEL`
  经 `loadPlatformConfig` 读取，管理端可覆盖为内网地址。

### 5.2 引擎抽象

```ts
export interface ReviewInput { diff: DiffFile[]; impact: CommitImpact; context: ContextSnippet[]; projectId: number }
export interface Finding { path: string; line: number | null; severity: 'info' | 'warn' | 'error'; message: string; evidence?: string }
export interface AIReviewer { readonly engine: string; review(input: ReviewInput): Promise<Finding[]>; health(): Promise<boolean> }
```

- **`llm-rag`（默认）**：上下文 = diff（截断到 `KB_AI_DIFF_BUDGET`）+ impact 摘要 + `buildContext` 取回的
  变更符号源码片段（8k 预算，符号源码优先，超预算按「变更符号 → 调用方 → 其余相关」优先级裁剪）。
  prompt 强约束「仅基于给定上下文，逐条给结构化 Finding，找不到问题就返回空数组」。输出要求 JSON，
  解析失败按**一次重试 + 失败降级**处理。
- **`claude-headless`（可选）**：`claude -p --output-format json`，带 codegraph MCP 指向项目索引，
  出网代理与认证为配置项（`KB_CLAUDE_HEADLESS_PROXY` / 认证前置说明写进管理端）。含
  `health()` 健康检查；连续失败自动**回退默认引擎**并告警。

### 5.3 意见的落库与边界

- Findings → `review_comments(source='ai', engine=<引擎名>, author_id=NULL)`，页面显著标注
  「AI 生成（引擎名）」。
- **AI 绝无状态变更权**：AI 写入的评论不触发 `transition()`；`ai_state` 与 `status` 相互独立。
  用**集成用例**断言：AI 初审完成后 `status` 仍为 `pending`。
- 失败/超时 → `ai_state='unavailable'` + `ai_error`，页面标注「AI 初审不可用」，管理员收告警，
  **评审照常创建与流转**（不阻塞）。

## 6. 前端

| 页面 | 路由 | 要点 |
|------|------|------|
| 评审列表 | `/reviews` | 按项目/状态过滤；待我评审的优先 |
| 评审详情 | `/reviews/:id` | 复用 `DiffViewer`（change 3）；行级评论锚定 diff 行；状态操作按钮按权限显隐（服务端仍强制）；AI 意见区标注引擎 |
| 订阅设置 | `/settings/subscriptions` | 项目 + 路径 pattern + 渠道地址（企微/钉钉/邮箱） |
| 通知中心 | `/notifications` | 站内信列表、已读、跳转链接 |

- 影响面组件：`ImpactPanel.vue`，展示「变更符号 → 调用方」，全部走统一定位链接，
  与检索/浏览/历史三页共用同一跳转语义。

## 7. 降级与错误处理总表

| 环节 | 失败 | 行为 |
|------|------|------|
| hook | token 不匹配 / 未配置 | 404，不泄露存在性 |
| watch | svn 不可达 | 按 change 2 既有语义重试 + 终态 error + 告警（不受静默限制） |
| impact |索引缺失 / CLI 失败 | `level='unavailable'`，通知省略影响面段落，不阻塞 |
| 通知投递 | 渠道失败 | 重试（有限次）→ 站内信兜底 + 审计，**不阻塞**其他订阅者 |
| LLM 摘要 | 超时 / 失败 | 降级原始 message |
| AI 初审 | 超时 / 失败 / 解析失败 | `ai_state='unavailable'`，评审照常流转 |
| 评审超时 | — | 提醒（可升级一次），不自动改状态 |
| 提交人映射 | 作者不在平台 | 只写站内信，记录未投递原因 |

## 8. 配置面汇总

| 配置 | 位置 | 默认 |
|------|------|------|
| LLM 端点/密钥/模型 | env `KB_LLM_*`（管理端可覆盖） | 已配置（公网端点，用户知情） |
| watch 间隔 | 项目级 `watch_interval_sec` → env `KB_WATCH_INTERVAL_SEC` | 60s |
| 单轮项目上限 | env `KB_WATCH_MAX_PROJECTS_PER_TICK` | 50 |
| 静默时段 | 项目级 `quiet_hours` | 关闭 |
| 通知聚合上限 | env `KB_NOTIFY_MAX_REVS_PER_MESSAGE` | 20 |
| 评审超时 / 升级 | 项目级 `review_timeout_hours` / `review_escalate_hours` | 24h / 关闭 |
| AI 引擎与开关 | 项目级 `ai_review_enabled` / `ai_engine` | 关闭 / `llm-rag` |
| AI context 预算 | env `KB_AI_CONTEXT_BUDGET` / `KB_AI_DIFF_BUDGET` | 8k / 4k |

## 9. 测试策略

- **单测**：`renderBatch` 聚合渲染（含折叠上限）、`isQuietAt`（含跨零点）、glob 匹配器（订阅与路由共用）、
  游标推进幂等（mock svn log）、impact 行→符号映射与三级降级（mock 节点表）、评审状态机与权限矩阵、
  渠道渲染（fake channel 记录调用）、LLM 响应解析（**含 `reasoning_content` 与 `content` 分离**、
  `max_tokens` 预算放大、解析失败重试一次后降级）。
- **集成**（svnadmin 临时仓库，沿用 change 2/3 模式）：hook + 轮询两路 → 聚合**一条**通知（fake 渠道断言
  调用次数）→ 自动建评审（路由命中/未命中两例）→ 权限矩阵 → 行级评论 → 超时提醒（短时限触发）→
  llm-rag **真实调用一次** + 失败降级。
- **E2E**：真实 FGV100 一次提交跑全闭环（执行方式待与用户敲定）；`claude-headless` 冒烟一次（真实 CLI
  可用则调用，不可用则记录并断言回退行为）。

## 10. 风险与边界

- **[轮询风暴]** 项目级间隔 + 单轮项目上限 + worker concurrency=1；`svn log` 增量只拉元数据。
- **[影响面误报]** 宏/生成代码易误报 → 结果标注 `level` 与来源；页面提供「标记不准」反馈入口
  （本期只落审计，不自动改规则）。
- **[LLM 出网]** 当前端点为公网服务，用户已知情同意；设计上端点完全可配置，生产可切内网。
  发送内容仅限 diff 片段与符号源码，不含完整文件与凭据。
- **[claude-headless 未充分验证]** 仅冒烟 → 在验证报告中明确列为已知限制，不作为验收依据。
- **[真实提交污染共享仓库]** 任务 6.2 若走真实 FGV100 提交，会永久写入共享分支历史且无法真正撤销；
  需用户明确覆写 `CLAUDE.md` 的 products/ 只读规则与执行方式（未决）。
- **[只读原则不变]** 平台对 products/ 工作副本仍然只做 `svn update`/`svn cleanup` 级维护；
  评审与 AI 初审**不产生任何代码写操作**。

## 11. Implementation Divergence（实现偏差记录，verify 阶段追加）

> 本节由 verify 阶段按用户裁定的选项 A 追加（2026-09-20），记录实现与 delta spec 措辞的已知偏差。
> 归档时 delta spec 与 main spec 同步，本节保留作为偏差的权威记录。

### 11.1 影响面取数口径：`codegraph impact`，非 `getImpactRadius`/`affected`

- delta spec（`commit-watch-notify` 第 ⑦ 需求）写「经 codegraph（`getImpactRadius`/`affected`）得出」。
- 实现走 **`codegraph impact <symbol> --json`**（`packages/codegraph-client/src/query-client.ts` 的 `impact()`）。
- 本偏差在 **§2.1「两条实测事实」第 1 条已显式记录**（`affected` 的语义是「被改动源文件影响的测试文件」，与影响半径无关），
  属口径有据的修正而非静默偏离。此处汇总归档；归档同步 main spec 时应把措辞改为 `codegraph impact`。

### 11.2 Finding 无 confidence 字段，以 severity 承担

- delta spec（`ai-reviewer` 场景「默认引擎初审」的 THEN）与 OpenSpec `design.md` Risks 段写「**置信标注**」。
- 实现的 `Finding` 是 `{ path, line, severity, message, evidence }`（`packages/shared/src/ai.ts:45-51`，与本文件 §5.2 一致）——
  **有严重度（severity）、无置信度（confidence）**。
- 采窄理由：`severity(info|warn|error)` 已承担「这条意见该被多当真」的表达；单值 confidence 与 severity 并存会让
  渲染与排序出现两个可冲突的轴，T17/T18 的引擎契约、解析层（`parseFindings`）、前端标注均按 severity 单轴实现并有用例钉住。
  归档同步 main spec 时应把「置信标注」措辞对齐为「严重度标注（severity）」。

### 11.3 行级评论入口：表单 + 锚点按钮，非「点击 diff 行」

- delta spec（`code-review-workflow` 场景「行级评论」的 WHEN）写「**点击 diff 中某行**并输入评论」。
- 实现为「变更文件下拉 + 行号输入 + 写评论」表单与既有锚点上的「在这一行写评论」按钮
  （`apps/web/src/components/ReviewCommentList.vue`）。
- 原因：`DiffViewer.vue` 的行号是无 DOM 锚点的 `<span class="ln">` 且文件头 `@click(toggle)` 在冒泡路径上，
  在**不改 `DiffViewer`** 的前提下无法干净接点击。行级锚定评论的功能本身（写、落库、他人可见）是通的。
  若需字面达成，须另立任务允许修改 `DiffViewer`（加行级 DOM 锚点）。

### 11.4 「立即唤醒」实为 10s 上界

- delta spec（场景「hook 提前唤醒」的 THEN）写「轮询被提前唤醒**立即**处理」。
- 实现是 hook 只写 Redis 唤醒键，由 `wake-scan` 定时任务（默认 **10s** tick）提升后才跑 ⇒ 成功路径时延上界为一个 tick，
  非零延迟（与 §1.3 表述一致）。归档同步 main spec 时建议把「立即」校准为「在一个唤醒 tick 内」。
