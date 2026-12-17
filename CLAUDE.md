<!-- doc-kit:claude begin -->
@AGENTS.md

> 上面一行把 `AGENTS.md` 的规则引进本文件；这个块由 doc-kit 维护，安装后不再改动。下面是这个项目自己的补充内容。
<!-- doc-kit:claude end -->

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 仓库定位

这是 codeGraphRga 产品线代码知识库平台（pnpm monorepo）：`apps/{api,worker,web,mcp}`、`packages/{shared,db,svn-client,codegraph-client,kb-core,llm-client}`、`ops/` 部署编排，以及 `products/` 只读代码数据区。平台侧有构建、单测、集成测试与冒烟脚本；开发文档套件位于 `docs/开发文档/`（入口 `index.md`），并由 doc-kit 的五个钩子守护。仓库是 git 仓库（`origin` 指向 GitHub）。

## 常用命令

Comet CLI 全局安装在 PATH（npm 包 `@rpamis/comet`，经 nvm 的 node 运行）：

```bash
comet status .                       # 查看活跃 change 与工作流状态
comet workflow resolve . --json      # 解析项目配置的入口（classic/native）
comet resume-probe . --stdin --json  # 只读探针：判断是否应恢复某个 change
comet doctor .                       # 诊断 Comet 安装健康
comet state get <change> <key>       # 读取 Classic change 状态字段（如 language）
```

仅当 `comet` 不在 PATH（明确 ENOENT）时才用自带 runtime 兜底：`node .claude/skills/comet/scripts/comet-entry-runtime.mjs . --json`。

## 架构

### Comet 工作流（本仓库主体）

- `.comet/config.yaml`（schema `comet.project.v1`）是唯一权威配置：`workflows` 列出启用能力，`default_workflow: classic` 决定 `/comet` 入口。本仓库只启用 classic；native 段的 `artifact_root: docs` 仅为预留。当前需求所有者由 `.comet/current-change.json`（workflow + change）决定，不存在时视为无活跃 change。
- `.claude/skills/` 的 skill 分三层：
  - `comet`：根路由，只负责选入口（`comet workflow resolve` → `/comet-classic` 或 `/comet-native`），不含执行逻辑。
  - `comet-classic`：本项目的永久入口。OpenSpec 负责 WHAT（提案、spec 生命周期、归档），Superpowers 负责 HOW（设计、计划、执行）；brainstorming 不可跳过。阶段为 Open → Design → Build → Verify → Archive，另有 `comet-hotfix`、`comet-tweak` 两个预设。
  - `comet-open/design/build/verify/archive`：full workflow 各阶段 skill；`comet-any`：定制与编写 Comet skill 本身。
- 产物语言为 zh-CN，解析顺序：change 的 `openspec/changes/<name>/.comet.yaml` → 项目/全局 `.comet/config.yaml` → 用户请求语言。`docs/superpowers/{plans,specs}` 是 Superpowers 计划/规格产物目录。

### 脚本与 Hook

- `.claude/skills/comet/scripts/` 中 `comet-state.mjs`、`comet-guard.mjs`、`comet-handoff.mjs` 等是 3 行 shim，统一以 `main(["state", ...])` 形式委托给 `comet-runtime.mjs`。三个大文件 `comet-runtime.mjs`（约 14.7k 行）、`comet-hook-router.mjs`（约 10.5k 行）、`comet-entry-runtime.mjs`（约 7.9k 行）是从 `domains/**.ts` 打包出的自包含单文件产物，彼此复制了大量重复代码——不要手工编辑或重排，更新应来自上游 `comet update`。
- `.claude/settings.local.json` 注册了 PreToolUse Hook（matcher `Write|Edit`）→ `comet-hook-router.mjs --platform claude --project-root <repo>`。Hook 对多文件与 patch 目标整体裁决且 fail-closed：classic 的 Open/Design/Archive 阶段会拒绝普通实现写入（Build/Verify 允许）。被拒绝时不要绕过 Hook，按拒绝信息恢复对应 workflow 并重新选择 change。

### CodeGraph

`.codegraph/` 索引存在（SQLite + 常驻 daemon）。理解或定位代码（包括上述 .mjs 打包产物）优先用 `codegraph_explore`（MCP 或 `codegraph explore "<问题>"`），而不是 grep/find 加逐文件 Read。

## 其他

- `AGENTS.md` 供其他 agent 读取；实质性更新本文件时考虑同步它。

## 产品知识库速览

- `products/<产品>/<项目>/` 是代码数据区，**只读**：只允许 `svn update`/`svn cleanup` 等工作副本维护操作，禁止手工修改其中代码（查询/分析/重构建议一律以只读方式给出）。
- 根索引排除整个 `products/`：在仓库根查询**查不到**产品代码符号，属预期。查产品代码必须显式指定项目目录——CLI 加 `-p <项目目录>`（例：`codegraph explore -p products/surveillance/fgv100 "<符号>"`），MCP `codegraph_explore` 传 `projectPath`。
- 现有项目：`products/surveillance/fgv100`。目录/命名规范、导入与索引维护方式见根 `README.md` 与 `docs/knowledge-base/`。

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

### 平台基座速览（apps/ packages/ ops/）

- pnpm monorepo：`apps/api`（NestJS，dev 端口见 .env `KB_API_PORT`，容器内恒 3000；鉴权/管理 REST）、`apps/worker`（BullMQ 消费者，队列 svn-sync）、`apps/web`（Vue3 管理端 :5173，dev 代理 /api）；`packages/{shared,db,svn-client,codegraph-client}`。
- 启动：dev=`pnpm dev:pg && pnpm migrate && pnpm dev:api + pnpm dev:worker`；全栈=`docker compose --env-file .env -f ops/docker-compose.yml --profile full up -d --build`；冒烟=`API_URL=http://127.0.0.1:<端口> pnpm smoke`；测试=`pnpm test:unit` / `KB_IT=1 pnpm test:int`。
- 安全语义：SVN 凭据 AES-256-GCM（api 加密/worker 解密）、API 只回掩码、主密钥 `KB_MASTER_KEY` 缺失且有密文则拒启；products/ 数据区只读原则不变，工作副本路径仍为 `products/<产品>/<项目>/`。

### 提交-通知-评审-AI 速览（svn-commit-notify-review 追加）

- **链路**：`watch`（游标轮询 `svn log -r {last+1}:HEAD` 是唯一事实源，hook 只写 Redis 唤醒键、由游标去重）→ `impact`（codegraph 行区间→符号映射，失败降级文件级）→ `notify`（**按同步批次聚合一条**、订阅 pattern 过滤、静默时段、**站内信永远写入且先于推送**）→ `review`（自动建评审 + 路由指派 + 超时提醒/升级）→ `ai-review`（`llm-rag` 默认 / `claude-headless` 可选）。队列 `svn-sync`（既有）+ `svn-watch`/`svn-watch-scan`/`commit-impact`/`commit-notify`/`commit-review`/`review-timeout`/`ai-review`，**全部 `concurrency=1`**。
- **同步执行权互斥与自愈（2026-10-16 fg100 E155037 事故后）**：watch 与队列路径共用 pg 会话级咨询锁（shared `SVN_PROJECT_LOCK_KEY`，同键才互得住；队列 job 撞锁跳过并写 `lock-busy` 审计，watch 持锁直调传 `holdsProjectLock`）；E155037/E155004 归类 `locked`，管道对 locked 先 `svn cleanup` 重试一次再上抛；checkout 吃独立超时 `SVN_CHECKOUT_TIMEOUT_MS=2h`（大仓库全量检出远超常规命令的 `SVN_TIMEOUT_MS=600s`，共吃会在中途 SIGKILL 留残锁）。
- **配置面**：项目级走 `PATCH /admin/projects/:id`（watch 间隔钳位 [10,86400] / 静默时段 / 自动评审 / 默认评审人 / 评审时限与升级 / AI 引擎与开关 / LLM 摘要 / hookToken ≥16 且 `null` 清除）；凭据年度轮换走项目详情「SVN 凭据」段（**仅 admin**，INFRA_FIELDS；合并更新只换证书不掉账密、`credentials: null` 清除回匿名，下一轮同步生效免重启）；渠道配置走 `PUT /admin/projects/:id/channels/:kind`（含 `POST …/:kind/test`，**REST-only 无管理端 UI**）；评审人路由走 `PUT /admin/projects/:id/review-routes`（**整体替换**，项目详情「评审人设置」卡片可维护，GET/PUT 对 admin 与项目管理员开放）。全局默认走 `KB_*`，**compose 是显式白名单（无 `env_file`），新变量不追加就收不到**；完整变量表见 `docs/kb-platform/deploy.md`。
- **路径坐标系（易踩）**：`commits.changed_files` 是 svn log 的**仓库根锚定**路径，而订阅 pattern 与评审路由按**项目相对**匹配 ⇒ 读侧用 `toProjectRelativePath` 归一，**管理端 pattern 一律按项目相对写**（如 `app/video/**`）；`GET /reviews/:id` 的 `changedFiles` 也已归一为项目相对（TASK-050 / OPT-06）。
- **AI 边界**：AI **只写评论**（`review_comments.source='ai'`），**无状态变更权**（`reviews.status` 只由人工流转写）；引擎失败一律抛错 → `ai_state='unavailable'`（**「没看成」与「看过了没问题」是两个值**），评审照常流转。`claude-headless` 仅冒烟、不作验收依据（大提交上 `spawn E2BIG`）。
- **文档落点**：`docs/kb-platform/{notify-channels-setup,review-workflow-guide,ai-engine-setup}.md`。
- **products/ 只读原则不变**（本 change 复述）：对工作副本只做 `svn update`/`svn cleanup`；`claude-headless` 的 MCP 临时配置写在 `mkdtemp` 目录、调用结束即删，**绝不留进工作副本**。

### 每日索引同步速览（TASK-053 追加）

- **解耦**：常规 `svn-sync` 有变更时只置 `projects.index_dirty=true` 并写 `defer` 审计，不跑 `codegraph sync`/`status`；首次 `pending` 导入与管理员 `reindex` 仍立即全量建索引。
- **每日任务**：独立队列 `index-sync`（`concurrency=1`），BullMQ 调度每日 02:00 `Asia/Shanghai`；只扫 `index_dirty=true AND disabled_at IS NULL` 的项目，复核 `index_status=ready`、db 存在、无活跃 codegraph 写者（`codegraph.lock`/`rebuild.pid`/`writer.pid` + PID 存活 + 命令行含 codegraph）才 `codegraph sync`（非静默，报错可见）；成功清 dirty，失败保持 dirty 并写 error 审计、不抛任务异常。
- **互斥与超时**：逐项目取 `SVN_PROJECT_LOCK_KEY` 咨询锁，撞锁跳过不打断在途任务；sync 超时默认 4h，`KB_INDEX_SYNC_TIMEOUT_MS`（ms，worker 读，已入 compose 白名单）可配，改后需重启 worker；全量构建 `init`/`indexAll` 超时独立可配 `KB_INDEX_BUILD_TIMEOUT_MS`（默认 4h，TASK-054），超时/失败错误带输出尾部；worker 容器 `init: true`（tini）回收被杀子进程，防僵尸 PID 让 codegraph 锁误判存活。文档落点：`docs/kb-platform/{architecture,deploy,software-manual}.md`、`docs/开发文档/概要设计.md`。

### 问答与 MCP 速览（ai-qa-and-mcp 追加）

- **kb-core 共享层**：`packages/kb-core` 收编 api/mcp 共用的检索（Retrieval 合并去重/项目信号量池）、history-core、PAT、`writeAudit`（kind 联合含 'qa'/'mcp'）与凭据解密；纯搬移+shim、零 import 改动，api↔mcp 无互相依赖。
- **QA 面**：`POST /projects/:id/qa` 是 SSE（事件族 meta/delta/citation/notice/degraded/done/error），编排全在 qa.service；防幻觉三闸=上下文封闭+prompt 约束+**引用锚点句级校验**（未命中整句剥离并发 `notice{kind:'stripped-sentence'}`；**漏写标记不判失败**）；降级三级=重试一次→纯检索 `degraded{hits}`→检索空答「未找到」（正常终态，不调 LLM）；缓存键 `sha256(归一问题+project+maxRev+historyFingerprint)`，同会话逐字重复问短路回放，**降级答案不进缓存**，**重复短路跳过未找到/降级答案（失败答案放行重跑，判定在 cache-key.ts 纯函数）**；提词支持 `KB_QA_TERM_DICT` 术语词典注入 system 追加段（中文词→英文检索词对照，`mergeSymbolHits` 排序主键 source：symbol 恒在 full 前）；护栏全局并发 4 / 单用户并发 1（超限一律 429，`qa-concurrency.ts`）。会话 CRUD 走 `/qa/sessions*`。
- **MCP 面（apps/mcp 独立进程，SDK 锁 1.32.2）**：HTTP streamable **stateless**（唯一入口 `POST /mcp`，GET/DELETE 405；`/healthz` 免鉴权；每请求新建 transport 用后即关）；三只读工具 `kb_explore`（symbol/full/refs/impact，命中带 `/browse/...` url 与 KB_WEB_BASE_URL 拼的 absoluteUrl）/`kb_svn_history`（log **直读 commits 缓存不补队**、输出附 asOf 提示；diff 走 svn URL，超 `KB_MCP_DIFF_MAX_CHARS` 截断）/`kb_projects`（**不写审计**——`sync_events.project_id NOT NULL` 所限）；前两者每调用写审计 `kind='mcp'`（detail 白名单 `{tool,user_id,ms}`，不含 token）；「权限等同」以不注册写类/admin 工具达成。
- **PAT**：`kbp_`+43 位 base64url；库内只存 sha256+前 8 位 prefix，明文仅生成响应回显一次（web `/settings` 弹窗一次性展示）；缺失/无效/已吊销一律 `401 {"error":"invalid_token"}` 不泄露存在性；`last_used_at` 节流 60s；进程内令牌桶限流 30/min burst 10（超限 429，重启清零）；`/me/tokens` 自服务生成/列表/吊销，无 @Roles。
- **6 个新变量**：`KB_QA_CONTEXT_BUDGET=8192`（字符）/`KB_QA_MAX_CONCURRENT=4`/`KB_QA_CACHE_TTL_DAYS=30`（api 读）；`KB_MCP_PORT=3100`（容器内恒 3100，宿主映射走插值）/`KB_MCP_RATE_LIMIT_PER_MIN=30`/`KB_MCP_DIFF_MAX_CHARS=20000`（mcp 读）；均已入 compose 白名单，变量表见 `docs/kb-platform/deploy.md`。后续追加 `KB_QA_TERM_DICT`（api 读，`中文词=英文1,英文2;…` 术语词典，空=无词典）也已入白名单。
- **文档落点**：`docs/kb-platform/{qa-guide,mcp-access-setup,pat-management}.md`；Claude Code 实测/E2E 记录（三问 + 401/吊销 + SSE 直打 + 客户端只转发 structuredContent 的已知观察）见 `docs/kb-platform/e2e-ai-qa-and-mcp.md`。
- **products/ 只读原则不变**（本 change 复述）：MCP 容器挂载 `:ro`；QA/MCP 对工作副本只做 codegraph 只读查询，svn log/diff 全走 URL；MCP 面零写副作用（唯一写=审计行）。

### 项目停用速览（project-disable 追加）

- **停用位** `projects.disabled_at TIMESTAMPTZ NULL`（迁移 `1760000000013-ProjectDisable`；additive nullable，存量行全 NULL=启用中；无索引、无回填；无新增 `KB_*` 变量）。**不重载 `PROJECT_STATUS`**（`projects.status` 归同步管道独占写）。
- **执行点（每处都可断言）**：① `watch-scheduler` 对账跳过停用行（`removeJobScheduler` 真正撤销，非「跑了再跳过」）；② `runProjectWatch` 入口闸门（定时轮询与 hook 唤醒的唯一汇合点；写 `watch/info{phase:'skip',skip:'disabled'}` + 返回空轮，**在 syncing 守卫之前**）；③ `POST …/import|sync|reindex` 前置 409（**闸门在 controller 不在 `enqueueSync`**——`history.service` 的读时回源也调它）；④ `TimeoutProcessor.run` 停用早退（**不改评审状态、不写审计**）。
- **收敛延迟**：一个 wake-scan tick（默认 10s），靠既有全量调度对账自愈，不依赖重启 worker、无 api→worker 新通道。
- **读侧只标注不拦截**：`ProjectViewDto.disabledAt` + MCP `ProjectMeta.disabledAt`；QA 只在既有 SSE `notice` 事件族加 `project-disabled`（文案不带日期）；检索/浏览/历史/MCP 命中响应**逐字不变**。
- **审计**：新 kind `'project-admin'`（13≤16 字符，`sync_events.kind` 无 CHECK 故免迁移），detail 白名单 `{action:'disable'|'restore', actor:{id,username,role}[, reason]}`；**停用原因不落列**（只进 detail）。
- **边界**：停用不打断在途一轮（跑完并回写下游）；停用期间提交不跳过——恢复后作为**一批**处理；手动「加入评审」不闸。

## 文档套件约定（doc-kit 初始化）

本节只做索引；完整规则以 `AGENTS.md` 的「项目约定」为准：

- **新任务工作方式**：新建任务、需求解析或任务分解前，先走 `superpowers:brainstorming` 一次一问澄清目标、边界与取舍。
- **平台**：Linux + bash；不维护 PowerShell 流程。
- **格式化**：不引入 Prettier/Ruff；仅 `eslint.config.mjs`，手写保持 2 空格、单引号、分号、中文注释。
- **构建与测试**：`pnpm build` / `pnpm test:unit` / `KB_IT=1 pnpm test:int`（先 `pnpm dev:pg && pnpm migrate`）/ `bash ops/smoke.sh`；Node 用 nvm v24.18.0。
- **提交**：Conventional Commits + 中文摘要；用户允许才提交。
- **版本**：唯一版本号在根 `package.json`，更新说明在根 `CHANGELOG.md`；每次有应用代码修改的功能变更升 patch，升前向用户确认。
- **文档入口**：`docs/开发文档/index.md`；进度与经验分别记在 `记忆/进度记忆.md`、`记忆/经验记忆.md`。
- **工作流（2026-12-14 用户设定）**：后续一段时间不使用 Comet，统一走 doc-kit；不运行 `comet resume-probe`、不进入 Comet 阶段。现有 Native change 休眠保留，恢复 Comet 前先还原 Hook。
