# 知识库平台总体架构（kb-platform）

> 生成：2026-09-21｜语言：zh-CN｜读者：平台后续维护者与新成员工程师
> 定位：五个 change（setup-product-kb-import-fgv100 → web-kb-platform-foundation → web-code-search-browse
> → svn-commit-notify-review → ai-qa-and-mcp）全部交付合并到 main 之后的**平台级总体设计**。
> 本文只画总体图景与关键决策的溯源，不复制各专项设计文档的细节；深入细节沿 §7 溯源表跳转。
> 数字基准：端口、变量、上限以 [`deploy.md`](./deploy.md) 与代码为准，本文每个数字都可指到出处。

## 1. 系统定位

一句话：**SVN 产品代码的知识库 + Web 平台**。把四条产品线（surveillance 已启用首个项目 fgv100；
router / industrial-pc / mcu 预留）的 SVN 代码以只读工作副本接入 codegraph 索引，在其上提供：
符号/全文检索与代码浏览、SVN 历史与 diff、提交通知（企微/钉钉/邮件/站内信）、在线评审与路由指派、
AI 初审、检索先行的 RAG 问答，并经 MCP 协议向外部 AI 工具（Claude Code 等）开放只读查询。

两条不可动摇的平台原则：

- **products/ 只读**：`products/<产品>/<项目>/` 是代码数据区，平台对工作副本只做 `svn update` /
  `svn cleanup` 级维护；svn log / diff 一律走 svn URL，不对副本执行写或查询外的本地操作。
- **AI 只有建议权**：AI 初审只写评论（`review_comments.source='ai'`），无评审状态变更权；
  问答与 MCP 面对工作副本零写副作用（唯一写动作是审计行）。

## 2. 总体架构

### 2.1 运行拓扑

```
浏览器 ── apps/web（Vue3 + Element Plus；dev :5173，compose 全栈 :8080 反代 /api）
            │ REST（登录态 httpOnly cookie）＋ SSE（问答流）
            ▼
        apps/api（NestJS；dev :3100＝KB_API_PORT，容器内恒 3000）
            │  auth/users/products/projects/sync/search/browse/history
            │  hooks/impact/notifications/qa/subscriptions/reviews/tokens
            │  全局守卫：SessionsGuard（未登录 401）→ RolesGuard（非 admin 403）
            │
     ┌──────┴────────┬─────────────────────────────┐
     ▼               ▼                             │ 投递 job（8 条队列）
 PostgreSQL        Redis（BullMQ 专职）             ▼
 dev 127.0.0.1:5433 └────────── apps/worker（七组处理器，全部 concurrency=1）
 库名 kb                       sync → 同步管线（update→index→commits upsert）
 （KB_PG_DB）                  watch → 提交轮询（游标＝projects.last_synced_rev）
                              impact / notify / review / ai / commitdiff
     │                            │                    │
     │                            ▼                    ▼
     │                       svn 命令（走 URL）    codegraph CLI（-p 项目目录）
     ▼                            │                    │
 products/<产品>/<项目>/（SVN 工作副本，只读）＋ 每项目独立 .codegraph 索引

 外部 AI 工具（Claude Code 等）── apps/mcp（独立进程，node:http＋MCP SDK，非 Nest）
            POST /mcp（Bearer PAT）→ stateless transport → kb-core 只读查询
            直连 PostgreSQL＋codegraph CLI；products 挂载为只读
```

- dev 数据面：`pnpm dev:pg`（仅 postgres+redis）→ `pnpm migrate` → `pnpm dev:api` + `pnpm dev:worker`
  （可选 `pnpm dev:web`）；全栈：`docker compose --profile full up -d --build`
  （postgres/redis/api/worker/mcp/web 均在 `profiles: ["full"]`）。
- codegraph 索引是**每项目独立**的 SQLite 库（`products/<产品>/<项目>/.codegraph/`）；仓库根另有一个
  排除 `products/` 的元结构索引。查询必须显式带项目目录，根查询查不到产品代码属预期。
- 首个项目 FGV100（surveillance）：工作副本 r4160（分支最后变更 r4156），索引 62,483 节点 /
  137,597 边（实测记录见 [`e2e-fgv100.md`](./e2e-fgv100.md)）。

### 2.2 应用与包职责

| 模块 | 职责（一句话） |
|---|---|
| `apps/api` | NestJS HTTP 服务：鉴权与管理端 REST、检索/浏览/历史、QA（SSE）、评审流转、PAT 自服务、hook 端点 |
| `apps/worker` | BullMQ 消费者：svn-sync 同步管线 + index-sync 每日索引同步 + watch/impact/notify/review/ai/commitdiff 处理器（全部 concurrency=1） |
| `apps/web` | Vue3 管理端：产品/项目管理、检索/浏览/历史、评审、订阅、通知中心、问答、个人设置（PAT） |
| `apps/mcp` | 独立进程：HTTP streamable MCP 服务，三只读工具，PAT 鉴权＋令牌桶限流 |
| `packages/shared` | DTO/类型/常量/配置装载（`loadPlatformConfig`）；零运行时依赖，防循环依赖 |
| `packages/db` | TypeORM 实体（26 表）与迁移（19 个 migration），api/worker/mcp 三方共用 |
| `packages/svn-client` | svn 命令封装：info/list/checkout/update/log/diff（自签证书参数统一收口） |
| `packages/codegraph-client` | codegraph CLI 封装：init/indexAll/status（写面）＋ query/callers/callees/impact（只读面） |
| `packages/kb-core` | api/mcp 共享 service 层（无 Nest 依赖）：检索合并去重/信号量、history-core、PAT、审计、凭据解密、预算工具 |
| `packages/llm-client` | OpenAI 兼容 LLM 适配：chat/chatStream/health（x-opencode-session、reasoning_content 分离、整调用超时） |

依赖方向：apps → packages 单向；`shared` 不依赖任何包；api 与 mcp 互不依赖（共享逻辑全在 kb-core）。

### 2.3 端口与库（事实基准）

| 项 | dev | compose 全栈 | 出处 |
|---|---|---|---|
| api | **3100**（`KB_API_PORT`，模板默认 3000，本机 3000 被占改 3100） | 容器内恒 3000 | `apps/web/vite.config.ts:11`、`ops/.env.example:14`、`deploy.md` |
| web | **5173**（vite 代理 `/api` → api 端口） | 宿主 **8080** 反代 `/api` | `apps/web/vite.config.ts:7`、`deploy.md` |
| mcp | 宿主建议 **3110**（避开 api 的 3100） | 容器内恒 **3100**，宿主映射走 `KB_MCP_PORT` 插值 | `.env:41`、`packages/shared/src/constants.ts:88` |
| postgres | **127.0.0.1:5433**（`KB_PG_PORT`；代码默认 5432） | compose 内部 | `.env:3`、`packages/shared/src/config.ts:90` |
| 库名 | dev 库 **kb**（`KB_PG_DB`）；集成夹具库 **kb_test** | 同名 | `packages/shared/src/config.ts:93`、`apps/api/test/*.int.spec.ts` |
| redis | 6379（BullMQ 专职；session 放 PG 不放 redis） | compose 内部 | `packages/shared/src/config.ts:97` |

## 3. 关键数据流

### 3.1 同步管线（svn-sync）：项目数据如何进库

```
api（管理员 import/sync、历史回源、watch 链）
  └─ 投 BullMQ svn-sync：jobId=`project:{id}:sync`（同项目单飞行幂等）
     attempts 3、指数退避 5s 起
worker 同步处理器：
  ① 解密凭据（如有）＋ cred 审计
  ② svn checkout（无副本）｜ svn update（有副本）——超时 600s，错误四分类
  ③ codegraph 索引维护（TASK-053 起与 watch 解耦）：
     - 有变更（`updateHasChanges(svn 输出)`：`Updated to revision` / 状态行 / 冲突摘要 / Restored）
       → 只置 `index_dirty=true` 并写 `defer` 审计，本轮不跑 `codegraph sync`；
     - 常规轮不跑 `codegraph sync` 也不跑 `codegraph status`；健康索引（`index_status=ready` 且
       `.codegraph/codegraph.db` 在）无变更时只写 `skip-healthy` 审计；索引不可用且非 `pending`
       时跳过并写 `index-unavailable` 审计（避免每轮退化成 status 探针/全量重建）；
     - 仅首次待建（`index_status=pending`，状态未知时才用 `codegraph status` 探测）与管理员
       `reindex` 仍在本轮立即执行全量 `codegraph init` + `codegraph index --force`，成功清 dirty；
       全量构建超时默认 4h（`KB_INDEX_BUILD_TIMEOUT_MS`），超时/失败错误带最后 stdout/stderr 尾部；
       worker 容器 `init: true`（tini）回收被杀子进程，避免僵尸 PID 让 codegraph 锁判断误判存活；
     - 每日 02:00（`Asia/Shanghai`）独立队列 `index-sync`（`concurrency=1`）扫描
       `index_dirty=true AND disabled_at IS NULL` 的项目：逐项目取 `SVN_PROJECT_LOCK_KEY` 咨询锁、
       复核停用/dirty/`index_status=ready`/db 存在，并探测 `.codegraph/{codegraph.lock,rebuild.pid,
       writer.pid}` 是否有活跃 codegraph 写者（PID 存活且命令行含 codegraph；在途任务不打断、
       不删锁文件），满足才执行 `codegraph sync`（非静默，超时默认 4h，`KB_INDEX_SYNC_TIMEOUT_MS`）；
       成功清 `index_dirty`，失败保持 dirty 并写含真实错误的 error 审计（不改 `index_status`）
  ④ svn log last_synced_rev+1:HEAD → commits upsert → 游标推进
  ⑤ projects.status / index_status / index_dirty 回写；每步写 sync_events
失败语义：② 重试耗尽 → status=error＋error_msg；③ 全量索引失败 → index_status=error
（svn 数据不回滚；索引可单独重建：POST /admin/projects/:id/reindex）；每日 sync 失败只记审计、
保持 index_dirty，不阻断同步也不触发重建
```

要点：游标 `projects.last_synced_rev` 是唯一事实源（3.2 的 watch 链复用同一游标去重）；
`sync_events` 是全程审计的单一事实源，detail 不落明文密码/证书。

### 3.2 提交处理链（watch → impact → notify → review → ai-review）

```
svn 服务器 ─post-commit hook（可选加速）→ POST /hooks/svn/:projectId
     │       （项目级 hookToken 加密存储＋timingSafeEqual 校验；
     │         命中只写 Redis 唤醒键 kb:hook:wake:{id}，不碰游标不触发业务）
     └─轮询兜底（repeatable job 每项目一个，watch_interval_sec 默认 60s，钳位 [10,86400]）
                       │
                       ▼  两路汇于 watch 任务（svn log 增量，游标去重）
           复用 3.1 同步管线（update → 增量 index → commits upsert）
                       ▼
           commit-impact：diff 变更行区间 → codegraph 节点表匹配符号
               （匹配必须带 kind <> 'file' 过滤）→ codegraph impact 取调用方；
               行区间无命中降级整文件级；CLI 失败标 unavailable，不阻塞下游
                       ▼
           commit-notify：按同步批次聚合**一条** markdown（>20 rev 折叠）；
               订阅 pattern 过滤（项目相对路径 glob）；静默时段只停推送不停站内信；
               站内信永远写入且先于渠道推送（兜底落点）
                       ▼
           commit-review：auto_review 开启则建评审（(project,revision) 唯一）；
               review_routes 按优先级 glob 路由指派（首个命中规则）；
               review-timeout 延迟提醒（默认 24h，可升级一次发 admin）；
               评审判定为驳回时经 api 结果回流通知提交人；通过时静默
                       ▼
           ai-review：llm-rag（默认）/ claude-headless（可选）；
               Findings 落 review_comments(source='ai')；
               ai_state 与 status 相互独立——AI 无状态变更权；
               引擎失败 → ai_state='unavailable'，评审照常流转；
               摊平 diff 超单批阈值（KB_AI_DIFF_BUDGET）→ 分批评审逐批合并，
               部分批次失败 → ai_state='partial'（成功批意见保留＋批次摘要）
           （并行支路）历史页「查看 diff / 对比」：api 未命中 commit_diffs
               即投 commit-diff 队列并回 202，worker 拉 svn diff 按需落库，
               前端轮询至落库完成；拉取失败行带冷却窗（503 带因、窗口外自动重试）
```

要点：hook 与轮询只经由游标收敛——「漏」由轮询兜底、「重」由游标去重，不存在事件双路径一致性
风险；「立即唤醒」实为一个唤醒 tick（`KB_WATCH_WAKE_TICK_SEC` 默认 10s）的上界。

### 3.3 问答链路（QA，SSE）

```
web /qa → POST /projects/:id/qa（SSE；body {sessionId, question}）
  → 并发护栏：全局 4（KB_QA_MAX_CONCURRENT）/ 单用户 1，超限 429
  → 缓存：键 sha256(归一问题＋projectId＋maxRev＋historyFingerprint)；
      命中 → meta{cached}＋逐句回放；同会话逐字重复问 → 短路回放上一轮
  → 提词：轻量 LLM 提取英文检索词（≤8 个）；失败启发式兜底（不重试）
  → kb-core retrieval：符号＋全文各 limit 20 → 合并去重取 top 8 符号；
      source 取 ≤5 个符号源码片段 → 按 KB_QA_CONTEXT_BUDGET=8192 字符组装
      （优先级：命中符号源码 > 调用关系 > 项目 README；不做半条截断）
  → llm-client chatStream → 句级引用锚点校验：
      prompt 契约要求用 [[符号]] 标记引用；缓冲到句边界逐个对照检索命中集；
      命中 → 输出该句＋citation{symbol,url,line}；未命中 → 整句剥离＋notice；
      模型漏写标记不判失败（机械可验证的边界）
  → SSE 事件族：meta / delta / citation / notice / degraded / done / error
降级三级（只影响问答面，不抛 5xx、不写 error 审计刷屏）：
  ① 答案调用超时/网络错 → 重试一次；
  ② 仍失败/LLM 未配置 → degraded{hits} 纯检索列表＋落库标注（降级答案不进缓存）；
  ③ 检索也为空 → 固定「未找到」应答（正常终态，不调 LLM）
```

### 3.4 MCP 请求链路（apps/mcp 独立进程）

```
外部工具（Claude Code 等）
  → POST /mcp（Authorization: Bearer kbp_…；GET/DELETE 一律 405；/healthz 免鉴权）
  → PAT 校验：sha256 后索引查表（库内只存哈希＋前 8 位 prefix）；
      缺失/无效/已吊销统一 401 {"error":"invalid_token"}（不泄露存在性）；
      last_used_at 节流 ≥60s 才写
  → 令牌桶限流：按 user 30/min（KB_MCP_RATE_LIMIT_PER_MIN）、突发 10；
      超限 429；进程内状态，重启清零
  → stateless transport：每请求新建 StreamableHTTPServerTransport
      （sessionIdGenerator: undefined），用后即关，无会话状态
  → 三只读工具：
      kb_explore（symbol/full/refs/impact，命中带 /browse/... 定位链接）
      kb_svn_history（log 直读 commits 缓存不补队，输出附 asOf；
        diff 走 svn URL，超 KB_MCP_DIFF_MAX_CHARS=20000 截断＋标注）
      kb_projects（产品/项目清单）
  → kb_explore / kb_svn_history 每调用写审计 sync_events kind='mcp'
      （detail 白名单 {tool,user_id,ms}，不含 token）
「权限等同登录用户、但只读」以**不注册任何写类/admin 工具**达成。
```

### 3.5 定制台账与文档链路（customization）

```
台账面 /admin/projects/:id/customizations（admin/项目管理员，ProjectAccessGuard）
录入员面 /customizations（admin/customizer；仅 created_by=自己，404 同形）
  └─ 共用 CustomizationsService + DocStorageService

条目：三元组 (custom_id, models, custom_date) 唯一；models 统一归一后落库；
  修订关联只在写入时查 commits（不 FK——commits 是同步管道派生缓存）
CSV 导入：UTF-8 严格优先 → GBK 回退；日期 YYYY-MM-DD / YYYY/M/D / YYYYMMDD；
  已存在三元组整行跳过（绝不 UPDATE），逐行独立事务
文件夹批量导入：前端按累计 ≤40MB 分批（每批带根 backlog.csv + filetypes.txt）
  → POST .../docs/import-folder（multipart preservePath）
  → 后端剥首段文件夹名 → backlog.csv 建档 → 按 定制号/型号/日期/子路径 逐文件挂载
文档上传：staging（uploads/.staging/<uuid>）→ 后缀白名单 + 魔数 + ≤50MB
  → 事务（FOR UPDATE 条目行 + count<20）→ INSERT → rename 到
  uploads/customizations/<pid>/<cid>/<uuid>.<ext>；失败即回收 staging
白名单：resolveDocExtWhitelist(KB_DOC_EXT_WHITELIST) ∪ 本次导入 filetypes.txt 追加；
  前端经 GET /customizations/doc-accept 拉取，accept 与预检与后端同源
读面：customization_docs + users；下载流式（中文名 RFC 5987），行在盘缺 → 410
清扫：api 启动惰性扫 + POST /admin/uploads/sweep；只删「盘有行无」，
  镜像规则「盘无行删、行无盘不动库」
```

## 4. 数据模型（26 表，表名以 packages/db 实体与迁移为准）

| 域 | 表 | 要点 |
|---|---|---|
| 用户与鉴权 | `users` | username UNIQUE；password_hash（bcrypt）；role ∈ admin/user/customizer；首个 admin 由 `KB_ADMIN_USER` seed |
| | `sessions` | session 放 PG（滑动过期）；redis 专职 BullMQ 不放 session |
| | `personal_access_tokens` | **只存 sha256（token_hash UNIQUE）＋prefix 前 8 位**；明文仅生成响应回显一次；last_used_at / revoked_at |
| 产品与项目 | `products` | slug UNIQUE（kebab-case 校验）；四产品位数据化 |
| | `projects` | (product_id,slug) 复合唯一；svn_url；**cred_enc/cred_iv/cred_tag AES-256-GCM 三元组**＋证书三元组＋用户名掩码；hook_token 三元组＋掩码；watch_interval_sec / quiet_hours / auto_review / default_reviewer_ids / review_timeout_hours / review_escalate_hours / ai_review_enabled / ai_engine / llm_summary_enabled；**disabled_at（停用时刻，NULL=启用中；project-disable）**；status / index_status / last_synced_rev |
| | `project_user_access` | 项目访问白名单（(project_id,user_id) 唯一，PUT 整体替换）；名单内用户＝项目管理员；移除用户级联删其对该项目的订阅 |
| 同步与审计 | `sync_events` | kind ∈ svn/index/cred/watch/notify/review/ai/impact/qa/mcp/project-admin/customization；**project_id NOT NULL**（kb_projects 工具因此不写审计）；detail 白名单 |
| | `commits` | (project_id,revision) UNIQUE；changed_files jsonb（**仓库根锚定**路径，读侧归一到项目相对）；impact jsonb（level/symbols/callers） |
| | `commit_diffs` | 历史页 diff/对比按需落库（(project,kind,from,to) 唯一）；api 只读、worker 经 `commit-diff` 队列拉取；未命中 202 前端轮询；error 行带冷却窗 |
| | `file_last_commits` | 目录列表「最后提交」缓存：主键 (project_id, path)；worker 同步时写入，api 只读；迁移 0015 |
| 通知 | `notification_channels` | (project_id,kind) 唯一；**config_enc 三元组**（渠道配置 JSON 加密）＋masked_hint；api 加密、解密只在 worker |
| | `subscriptions` | user×project×path_pattern（空＝订阅整个项目；glob 按项目相对路径，与评审路由共用匹配器） |
| | `user_notify_prefs` | (user_id,kind) 唯一；用户在某渠道的投递地址 |
| | `notifications` | 站内信——**永远写入的兜底落点**（无论渠道成败），通知中心页读它 |
| 评审 | `reviews` | (project_id,revision) 唯一；status（pending→reviewing→approved/rejected）与 ai_state（pending/done/partial/unavailable）**相互独立**；ai_batch jsonb＝分批评审批次摘要、ai_error＝失败原因（`unavailable`/`pending` 且有旧意见时详情页顶部提示条会展示，排障仍以库内为准） |
| | `review_comments` | source ∈ human/ai；source='ai' 当且仅当 author_id 为 NULL；行级评论要求 path 与 line 同时非空 |
| | `review_routes` | pattern（项目相对 glob）＋reviewer_ids＋priority；首个命中规则指派 |
| | `review_files` | 评审×文件一行（(review_id,path) 唯一）；hunks jsonb、path 项目相对；is_truncated/skipped 标注截尾与超预算跳过 |
| | `review_verdicts` | (review,user) 唯一；approved/rejected 个人结论（一人一票，多票共识聚合） |
| | `reviewer_subscription_links` | 评审人自动订阅「系统代建」映射（source=list/route）；owns_subscription 决定移出名单/路由时是否连订阅一起删 |
| 问答 | `qa_sessions` | 会话绑定单项目（跨项目问答是非目标）；title＝首问截断 |
| | `qa_messages` | role ∈ user/assistant；citations jsonb 落库供回放；cached / degraded 标注 |
| | `qa_cache` | key char(64)（sha256）；**降级答案不进缓存**；TTL 清理默认 30 天 |
| 定制台账 | `customizations` | 三元组唯一 (project_id, custom_id, models, custom_date)；created_by 为 NULL=项目侧维护（录入员面只操作自己的）；迁移 0016/0017 |
| | `customization_revisions` | (customization_id, revision) 唯一；冗余 project_id 便于 join/反查；不 FK commits（同步缓存派生） |
| | `customization_docs` | 平台上传件**元数据**：storage_key（uploads 根下相对路径）UNIQUE；文件本体在 uploads 卷；sha256 只存不出 API；迁移 0018；0019 删除已废弃的 doc_links 列 |

迁移 19 个文件（0000–0010＋0012–0019，**无 0011**）：`1760000000000-InitFoundation` →
`…0001-ProjectsSlugComposite` → `…0002-CommitNotifyReview` → `…0003-AiQaMcp` →
`…0004-SvnMtlsCred` → `…0005-ReviewFiles` → `…0006-CommitDiffs` → `…0007-CommitDiffPath` →
`…0008-UserAdmin` → `…0009-ProjectUserAccess` → `…0010-ReviewerConsensus` →
`…0012-AiReviewBatch` → `…0013-ProjectDisable`（`projects` 加 `disabled_at` timestamptz，additive nullable）→
`…0014-ProjectIndexDirty`（`projects.index_dirty`）→ `…0015-FileLastCommits`（`file_last_commits`）→
`…0016-CustomizationLedger`（`customizations` + `customization_revisions`）→
`…0017-CustomizationEntry`（`customizations.created_by`）→
`…0018-CustomizationDocs`（`customization_docs`）→
`…0019-DropCustomizationDocLinks`（删除已废弃的 `customizations.doc_links` 列，不可逆）；
生产建表一律走迁移，`KB_DB_SYNCHRONIZE` 仅 dev 首启逃生门（生产强制 false）。

## 5. 横切设计

### 5.1 安全

- **SVN 凭据**：AES-256-GCM 三元组（enc/iv/tag），**api 加密落库、worker/mcp 解密使用**；
  api 不留明文，查询只回 `has_credentials`＋掩码；主密钥 `KB_MASTER_KEY`（32 字节 base64）
  缺失且库中已有密文 → api/worker **拒启**（不得空密钥降级）；轮换不可逆，需先清凭据再换钥。
- **PAT**：`kbp_`＋43 位 base64url；库内只存 sha256＋前 8 位 prefix；明文仅生成时回显一次；
  缺失/无效/已吊销统一 401，不泄露存在性；`last_used_at` 节流 60s。
- **RBAC**：全局 SessionsGuard（未登录 401）＋RolesGuard（非 admin 403）；管理面
  （products/projects/users/同步触发/渠道配置/评审路由）`@Roles('admin')`；
  QA 会话与 PAT 为登录态自服务（只能读/删本人的），无 admin 面。
- **hookToken**：项目级加密存储＋`timingSafeEqual` 比较；未配置或不匹配一律 404（不接受匿名 hook）。
- **审计不落敏感**：MCP detail 白名单 `{tool,user_id,ms}`；QA 告警按 (project,hour) 去重防刷屏；
  任何日志/审计/错误不落 `*_enc/*_iv/*_tag` 或明文凭据。
- **通知渠道凭据**：企微/钉钉/邮箱配置同款三元组加密；API 只回 `{kind,enabled,maskedHint}`，
  绝不下发渠道凭据。

### 5.2 只读边界（products/ 只读原则的落地清单）

| 面 | 允许 | 禁止 |
|---|---|---|
| worker 同步 | `svn update` / `svn cleanup` | 任何代码写操作 |
| api 浏览 | 读工作副本文件（防穿越收口：resolve 前缀断言＋realpath 复核＋1MB 上限＋首 8KB NUL 二进制嗅探） | 写文件 |
| api 历史 / QA | svn log/diff/compare 全走 **svn URL**；codegraph 只读查询 | 对工作副本执行 diff/写操作 |
| MCP 容器 | products 挂载 **:ro**；svn log 直读 commits 表 | 写挂载、滞后补入队（入队是写动作） |
| claude-headless | MCP 临时配置写 mkdtemp 目录、调用结束即删 | 留进工作副本 |

### 5.3 配置体系

- 全部 `KB_*` 环境变量经 `packages/shared` 的 `loadPlatformConfig` 装载；完整变量表
  （默认值/读取方/作用）见 [`deploy.md`](./deploy.md)——「注入范围」与「读取方」是两件事。
- **compose 是显式白名单**（api/worker 共用 `*appenv` 锚，mcp 经 `<<: *appenv` 并入，全文无
  `env_file`）：任何新 `KB_*` 不追加进那段，容器里它就不是「空」而是「不存在」；数值项必须加引号。
- 项目级覆盖优先于全局默认（watch 间隔、静默时段、自动评审、默认评审人、评审时限与升级、
  AI 引擎与开关、LLM 摘要），经 `PATCH /admin/projects/:id` 下发。

## 6. 队列与并发

BullMQ 十条队列（`packages/shared/src/constants.ts`），**全部 concurrency=1**（串行化理由见各
worker 服务的代码注释——同项目 svn 互抢带宽、codegraph 进程互抢索引库、批次内互抢唯一约束等）：

| 队列 | 用途 | 生产者 → 消费者 |
|---|---|---|
| `svn-sync` | 同步管线（jobId 幂等，同项目单飞行） | api → worker sync |
| `index-sync` | 每日 02:00（`Asia/Shanghai`）扫描 `index_dirty` 项目并执行 `codegraph sync`（非静默、超时 4h 可配；不打断在途写者） | worker index-sync 调度 → worker index-sync |
| `svn-watch` | 提交轮询（repeatable，每项目一个） | worker watch 自调度 → worker watch |
| `svn-watch-scan` | 唤醒扫描 tick（每 `KB_WATCH_WAKE_TICK_SEC` 一次：消费 `kb:hook:wake:*` + 调度对账）。**独立队列**：项目轮被大仓库索引长期占住时，扫描仍必须准点跑 | worker watch 自调度 → worker watch |
| `commit-impact` | 影响面计算 | worker watch → worker impact |
| `commit-notify` | 批次聚合通知 | worker impact、api（评审结果回流 direct job）→ worker notify |
| `commit-review` | 自动建评审＋路由指派 | worker impact → worker review |
| `review-timeout` | 超时提醒（delayed job；终态时移除） | worker review 建／api 终态取消 → worker review |
| `ai-review` | AI 初审 | worker review（ai_review_enabled 项目建完评审即投）→ worker ai |
| `commit-diff` | 历史 diff/对比按需落库（`commit_diffs`；未命中入队回 202、前端轮询；error 行冷却窗） | api（历史页请求）→ worker commitdiff |

> review 的指派通知是 worker 进程内直调通知编排器，不经 `commit-notify` 队列。

并发护栏一览：

| 面 | 限 | 行为 | 出处 |
|---|---|---|---|
| QA 全局 | 4（`KB_QA_MAX_CONCURRENT`） | 超限 429（在 SSE flush 前抛，无半截流） | `apps/api/src/qa/qa-concurrency.ts` |
| QA 单用户 | 1 | 同用户第二个未完成请求 429 | 同上 |
| MCP | 30/min、突发 10（按 user 令牌桶） | 超限 429；进程重启清零 | `constants.ts:89-90`、`apps/mcp/src/rate-limit.ts` |
| codegraph 查询 | 每项目并发 ≤3（信号量） | 排队，防狂点打满 CLI 子进程 | `packages/kb-core/src/semaphore.ts` |
| 集成测试 | 队列一律落非默认 db（db12 起） | 与常驻 dev worker（db0）隔离 | [`deploy.md`](./deploy.md) |

## 7. 设计决策溯源

| 领域 | 关键决策 | change | 专项设计文档 | 主 spec |
|---|---|---|---|---|
| 知识库底座 | 全量 checkout 后调 exclude（否决 sparse/export）；根索引排除 products/；「先配排除再 checkout」的顺序约束 | setup-product-kb-import-fgv100 | [设计](../superpowers/specs/2026-09-17-setup-product-kb-import-fgv100-design.md) | [product-kb-structure](../../openspec/specs/product-kb-structure/spec.md)、[svn-project-import](../../openspec/specs/svn-project-import/spec.md) |
| 平台基座 | pnpm monorepo；TypeORM 迁移入库；凭据 AES-256-GCM 三元组＋api 加密/worker 解密；jobId 幂等 | web-kb-platform-foundation | [设计](../superpowers/specs/2026-09-17-web-kb-platform-foundation-design.md) | [kb-auth-credentials](../../openspec/specs/kb-auth-credentials/spec.md)、[kb-admin-management](../../openspec/specs/kb-admin-management/spec.md)、[kb-sync-pipeline](../../openspec/specs/kb-sync-pipeline/spec.md) |
| 检索/浏览/历史 | spawn CLI 而非嵌库；`/browse/<product>/<project>/<path>#L<n>` 统一链接唯一生成点；历史滞后补入队；head 用项目路径级而非仓库全局 | web-code-search-browse | [设计](../superpowers/specs/2026-09-17-web-code-search-browse-design.md) | [code-search](../../openspec/specs/code-search/spec.md)、[code-browse](../../openspec/specs/code-browse/spec.md)、[svn-history-view](../../openspec/specs/svn-history-view/spec.md) |
| 提交链 | 游标唯一事实源；hook 只写唤醒键；批次聚合成一条；站内信永远先写；AI 无状态变更权；影响半径用 `impact` 而非 `affected` | svn-commit-notify-review | [设计](../superpowers/specs/2026-09-18-svn-commit-notify-review-design.md) | [commit-watch-notify](../../openspec/specs/commit-watch-notify/spec.md)、[code-review-workflow](../../openspec/specs/code-review-workflow/spec.md)、[ai-reviewer](../../openspec/specs/ai-reviewer/spec.md) |
| 问答与 MCP | kb-core 共享层（纯搬移＋shim）；防幻觉三闸；缓存键含历史指纹；降级三级；PAT；stateless 单传输；只注册只读工具 | ai-qa-and-mcp | [设计](../superpowers/specs/2026-09-20-ai-qa-and-mcp-design.md) | [code-qa-rag](../../openspec/specs/code-qa-rag/spec.md)、[mcp-access](../../openspec/specs/mcp-access/spec.md) |

## 8. 已知边界与后续方向

| # | 边界 / 限制 | 出处 |
|---|---|---|
| 1 | `kb_projects` 工具不写审计——`sync_events.project_id NOT NULL` 所限（无项目维度）；无归属 MCP 调用的审计待下游 change | [设计 §6.4/§13.6](../superpowers/specs/2026-09-20-ai-qa-and-mcp-design.md) |
| 2 | claude CLI 2.1.270 只向模型转发 structuredContent：`kb_svn_history diff` 的 diff 正文在 Claude Code 会话内不可见（HTTP 裸响应双形态齐全，服务端符合契约）；CLI 升级后应复测 | [`e2e-ai-qa-and-mcp.md`](./e2e-ai-qa-and-mcp.md) §七.2 |
| 3 | 中文全文检索受 FTS5 tokenizer 限制：连续 CJK 视为单一 token，只能按标点切段**整段精确匹配**，无分词/子串/跨标点；符号检索与路径定位不受影响 | [`e2e-search-browse.md`](./e2e-search-browse.md) §4 |
| 4 | `claude-headless` 引擎仅冒烟、不作验收依据；大提交上 `spawn E2BIG`（prompt 走 argv 的硬限制，实测 r4155 约 300k 字符触发） | [`ai-engine-setup.md`](./ai-engine-setup.md) §7.2 |
| 5 | `commits.changed_files` 库内原始形态仍是仓库根锚定；`GET /reviews/:id` 的 changedFiles 已归一为项目相对（TASK-050 / OPT-06），管理端订阅 pattern 与评审路由必须按项目相对路径书写 | CLAUDE.md 速览、`apps/api/src/reviews/review-comments.service.ts` |
| 6 | 行级评论入口是「表单＋锚点按钮」而非「点击 diff 行」——DiffViewer 无行级 DOM 锚点，字面达成须另立任务改组件 | [设计 §11.3](../superpowers/specs/2026-09-18-svn-commit-notify-review-design.md) |
| 7 | MCP 限流与 QA 并发护栏均为进程内状态：重启清零（单进程部署可接受）；QA 不依赖 nginx 限流区 | [设计 §5.6/§6.2](../superpowers/specs/2026-09-20-ai-qa-and-mcp-design.md) |
| 8 | 密钥轮换不可逆：需先清除项目凭据再换钥；换钥工具属后续 change | [`deploy.md`](./deploy.md) |
| 9 | 本仓库无 git remote，交付为本地 main 分支；LLM 端点当前为公网服务（用户知情），`KB_LLM_*` 全可配、生产可切内网 | [设计 §10](../superpowers/specs/2026-09-18-svn-commit-notify-review-design.md) |

后续方向（从各设计文档「风险/边界/偏差」节归纳，均未排期）：`KB_MASTER_KEY` 换钥工具、
DiffViewer 行级锚点改造、中文分词评估（检索面）、问答富文本渲染（另立前端任务）、无归属
MCP 调用的审计维度、codegraph 查询嵌库化评估。

---

**相关文档索引**：使用总览 [`user-guide.md`](./user-guide.md)｜软件使用说明书 [`software-manual.md`](./software-manual.md)｜部署与变量 [`deploy.md`](./deploy.md)｜通知渠道 [`notify-channels-setup.md`](./notify-channels-setup.md)｜
评审流程 [`review-workflow-guide.md`](./review-workflow-guide.md)｜AI 引擎 [`ai-engine-setup.md`](./ai-engine-setup.md)｜
问答使用 [`qa-guide.md`](./qa-guide.md)｜MCP 接入 [`mcp-access-setup.md`](./mcp-access-setup.md)｜
PAT 管理 [`pat-management.md`](./pat-management.md)｜检索浏览 [`user-guide-search-browse.md`](./user-guide-search-browse.md)
