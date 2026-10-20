<comet-ambient-resume>
<!-- Managed by Comet. Edits inside this block may be replaced by comet init/update. -->
<!-- Contract: comet.resume_probe.v2 -->

## Comet Ambient Resume

在这个仓库中，开始处理需要改动或调查的任务前，如果可能存在活跃 Comet workflow，把当前用户请求传入只读探针：`comet resume-probe . --stdin --json`。

- 如果用户通过宿主明确调用任意 Comet Skill（例如 `@comet`、`/comet`、`@comet-native` 或 `/comet-hotfix`），显式调用优先于本恢复协议；不要运行 resume probe，直接进入被调用的 Skill。
- 只信任返回的 `workflow`、`skill` 和 `entrySource`；它们只由项目配置或无配置兼容回退决定。不得扫描或切换另一套 workflow。
- 如果 probe 返回 `auto_resume`，简短说明选中的 active change，并进入 `nextCommand` 指向的永久入口。不要把状态命令当作恢复入口直接推进。
- 如果 probe 返回 `ask_user`，只问一个简短问题并等待用户回复。
- 如果当前请求未明确调用 Comet Skill，且 probe 返回 `out_of_scope` 或 `none`，不要进入 Comet workflow。
- 如果配置或状态无效且没有 `nextCommand`，停止并报告原因；不要猜测另一个 workflow。
- 不能只因为存在 active change 就把无关任务挂到该 change。Native 的未提交改动由 Native 入口检查，不由探针自动归因。
</comet-ambient-resume>

## 产品知识库速览

- `products/<产品>/<项目>/` 是代码数据区，**只读**：只允许 `svn update`/`svn cleanup` 等工作副本维护操作，禁止手工修改其中代码（查询/分析/重构建议一律以只读方式给出）。
- 根索引排除整个 `products/`：在仓库根查询**查不到**产品代码符号，属预期。查产品代码必须显式指定项目目录——CLI 加 `-p <项目目录>`（例：`codegraph explore -p products/surveillance/fgv100 "<符号>"`），MCP `codegraph_explore` 传 `projectPath`。
- 现有项目：`products/surveillance/fgv100`。目录/命名规范、导入与索引维护方式见根 `README.md` 与 `docs/knowledge-base/`。

### 平台基座速览（apps/ packages/ ops/）

- pnpm monorepo：`apps/api`（NestJS，dev 端口见 .env `KB_API_PORT`，容器内恒 3000；鉴权/管理 REST）、`apps/worker`（BullMQ 消费者，队列 svn-sync）、`apps/web`（Vue3 管理端 :5173，dev 代理 /api）；`packages/{shared,db,svn-client,codegraph-client}`。
- 启动：dev=`pnpm dev:pg && pnpm migrate && pnpm dev:api + pnpm dev:worker`；全栈=`docker compose --env-file .env -f ops/docker-compose.yml --profile full up -d --build`；冒烟=`API_URL=http://127.0.0.1:<端口> pnpm smoke`；测试=`pnpm test:unit` / `KB_IT=1 pnpm test:int`。
- 安全语义：SVN 凭据 AES-256-GCM（api 加密/worker 解密）、API 只回掩码、主密钥 `KB_MASTER_KEY` 缺失且有密文则拒启；products/ 数据区只读原则不变，工作副本路径仍为 `products/<产品>/<项目>/`。

### 提交-通知-评审-AI 速览（svn-commit-notify-review 追加）

- **链路**：`watch`（游标轮询 `svn log -r {last+1}:HEAD` 是唯一事实源，hook 只写 Redis 唤醒键、由游标去重）→ `impact`（codegraph 行区间→符号映射，失败降级文件级）→ `notify`（**按同步批次聚合一条**、订阅 pattern 过滤、静默时段、**站内信永远写入且先于推送**）→ `review`（自动建评审 + 路由指派 + 超时提醒/升级）→ `ai-review`（`llm-rag` 默认 / `claude-headless` 可选）。队列 `svn-sync`（既有）+ `svn-watch`/`svn-watch-scan`/`commit-impact`/`commit-notify`/`commit-review`/`review-timeout`/`ai-review`，**全部 `concurrency=1`**。
- **同步执行权互斥与自愈（2026-10-16 fg100 E155037 事故后）**：watch 与队列路径共用 pg 会话级咨询锁（shared `SVN_PROJECT_LOCK_KEY`，同键才互得住；队列 job 撞锁跳过并写 `lock-busy` 审计，watch 持锁直调传 `holdsProjectLock`）；E155037/E155004 归类 `locked`，管道对 locked 先 `svn cleanup` 重试一次再上抛；checkout 吃独立超时 `SVN_CHECKOUT_TIMEOUT_MS=2h`（大仓库全量检出远超常规命令的 `SVN_TIMEOUT_MS=600s`，共吃会在中途 SIGKILL 留残锁）。
- **配置面**：项目级走 `PATCH /admin/projects/:id`（watch 间隔钳位 [10,86400] / 静默时段 / 自动评审 / 默认评审人 / 评审时限与升级 / AI 引擎与开关 / LLM 摘要 / hookToken ≥16 且 `null` 清除）；凭据年度轮换走项目详情「SVN 凭据」段（**仅 admin**，INFRA_FIELDS；合并更新只换证书不掉账密、`credentials: null` 清除回匿名，下一轮同步生效免重启）；渠道配置走 `PUT /admin/projects/:id/channels/:kind`（含 `POST …/:kind/test`，**REST-only 无管理端 UI**）；评审人路由走 `PUT /admin/projects/:id/review-routes`（**整体替换**，项目详情「评审人设置」卡片可维护，GET/PUT 对 admin 与项目管理员开放）。全局默认走 `KB_*`，**compose 是显式白名单（无 `env_file`），新变量不追加就收不到**；完整变量表见 `docs/kb-platform/deploy.md`。
- **路径坐标系（易踩）**：`commits.changed_files` 是 svn log 的**仓库根锚定**路径，而订阅 pattern 与评审路由按**项目相对**匹配 ⇒ 读侧两处处理器用 `toProjectRelativePath` 归一，**管理端 pattern 一律按项目相对写**（如 `app/video/**`）。残留：`GET /reviews/:id` 的 `changedFiles` 仍回仓库根锚定形态（仅展示用）。
- **AI 边界**：AI **只写评论**（`review_comments.source='ai'`），**无状态变更权**（`reviews.status` 只由人工流转写）；引擎失败一律抛错 → `ai_state='unavailable'`（**「没看成」与「看过了没问题」是两个值**），评审照常流转。`claude-headless` 仅冒烟、不作验收依据（大提交上 `spawn E2BIG`）。
- **文档落点**：`docs/kb-platform/{notify-channels-setup,review-workflow-guide,ai-engine-setup}.md`。
- **products/ 只读原则不变**（本 change 复述）：对工作副本只做 `svn update`/`svn cleanup`；`claude-headless` 的 MCP 临时配置写在 `mkdtemp` 目录、调用结束即删，**绝不留进工作副本**。

### 问答与 MCP 速览（ai-qa-and-mcp 追加）

- **kb-core 共享层**：`packages/kb-core` 收编 api/mcp 共用的检索（Retrieval 合并去重/项目信号量池）、history-core、PAT、`writeAudit`（kind 联合含 'qa'/'mcp'）与凭据解密；纯搬移+shim、零 import 改动，api↔mcp 无互相依赖。
- **QA 面**：`POST /projects/:id/qa` 是 SSE（事件族 meta/delta/citation/notice/degraded/done/error），编排全在 qa.service；防幻觉三闸=上下文封闭+prompt 约束+**引用锚点句级校验**（未命中整句剥离并发 `notice{kind:'stripped-sentence'}`；**漏写标记不判失败**）；降级三级=重试一次→纯检索 `degraded{hits}`→检索空答「未找到」（正常终态，不调 LLM）；缓存键 `sha256(归一问题+project+maxRev+historyFingerprint)`，同会话逐字重复问短路回放，**降级答案不进缓存**；护栏全局并发 4 / 单用户并发 1（超限一律 429，`qa-concurrency.ts`）。会话 CRUD 走 `/qa/sessions*`。
- **MCP 面（apps/mcp 独立进程，SDK 锁 1.30.0）**：HTTP streamable **stateless**（唯一入口 `POST /mcp`，GET/DELETE 405；`/healthz` 免鉴权；每请求新建 transport 用后即关）；三只读工具 `kb_explore`（symbol/full/refs/impact，命中带 `/browse/...` url 与 KB_WEB_BASE_URL 拼的 absoluteUrl）/`kb_svn_history`（log **直读 commits 缓存不补队**、输出附 asOf 提示；diff 走 svn URL，超 `KB_MCP_DIFF_MAX_CHARS` 截断）/`kb_projects`（**不写审计**——`sync_events.project_id NOT NULL` 所限）；前两者每调用写审计 `kind='mcp'`（detail 白名单 `{tool,user_id,ms}`，不含 token）；「权限等同」以不注册写类/admin 工具达成。
- **PAT**：`kbp_`+43 位 base64url；库内只存 sha256+前 8 位 prefix，明文仅生成响应回显一次（web `/settings` 弹窗一次性展示）；缺失/无效/已吊销一律 `401 {"error":"invalid_token"}` 不泄露存在性；`last_used_at` 节流 60s；进程内令牌桶限流 30/min burst 10（超限 429，重启清零）；`/me/tokens` 自服务生成/列表/吊销，无 @Roles。
- **6 个新变量**：`KB_QA_CONTEXT_BUDGET=8192`（字符）/`KB_QA_MAX_CONCURRENT=4`/`KB_QA_CACHE_TTL_DAYS=30`（api 读）；`KB_MCP_PORT=3100`（容器内恒 3100，宿主映射走插值）/`KB_MCP_RATE_LIMIT_PER_MIN=30`/`KB_MCP_DIFF_MAX_CHARS=20000`（mcp 读）；均已入 compose 白名单，变量表见 `docs/kb-platform/deploy.md`。
- **文档落点**：`docs/kb-platform/{qa-guide,mcp-access-setup,pat-management}.md`；Claude Code 实测/E2E 记录（三问 + 401/吊销 + SSE 直打 + 客户端只转发 structuredContent 的已知观察）见 `docs/kb-platform/e2e-ai-qa-and-mcp.md`。
- **products/ 只读原则不变**（本 change 复述）：MCP 容器挂载 `:ro`；QA/MCP 对工作副本只做 codegraph 只读查询，svn log/diff 全走 URL；MCP 面零写副作用（唯一写=审计行）。

### 项目停用速览（project-disable 追加）

- **停用位** `projects.disabled_at TIMESTAMPTZ NULL`（迁移 `1760000000013-ProjectDisable`；additive nullable，存量行全 NULL=启用中；无索引、无回填；无新增 `KB_*` 变量）。**不重载 `PROJECT_STATUS`**（`projects.status` 归同步管道独占写）。
- **执行点（每处都可断言）**：① `watch-scheduler` 对账跳过停用行（`removeJobScheduler` 真正撤销，非「跑了再跳过」）；② `runProjectWatch` 入口闸门（定时轮询与 hook 唤醒的唯一汇合点；写 `watch/info{phase:'skip',skip:'disabled'}` + 返回空轮，**在 syncing 守卫之前**）；③ `POST …/import|sync|reindex` 前置 409（**闸门在 controller 不在 `enqueueSync`**——`history.service` 的读时回源也调它）；④ `TimeoutProcessor.run` 停用早退（**不改评审状态、不写审计**）。
- **收敛延迟**：一个 wake-scan tick（默认 10s），靠既有全量调度对账自愈，不依赖重启 worker、无 api→worker 新通道。
- **读侧只标注不拦截**：`ProjectViewDto.disabledAt` + MCP `ProjectMeta.disabledAt`；QA 只在既有 SSE `notice` 事件族加 `project-disabled`（文案不带日期）；检索/浏览/历史/MCP 命中响应**逐字不变**。
- **审计**：新 kind `'project-admin'`（13≤16 字符，`sync_events.kind` 无 CHECK 故免迁移），detail 白名单 `{action:'disable'|'restore', actor:{id,username,role}[, reason]}`；**停用原因不落列**（只进 detail）。
- **边界**：停用不打断在途一轮（跑完并回写下游）；停用期间提交不跳过——恢复后作为**一批**处理；手动「加入评审」不闸。
