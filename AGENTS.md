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
- **路径坐标系（易踩）**：`commits.changed_files` 是 svn log 的**仓库根锚定**路径，而订阅 pattern 与评审路由按**项目相对**匹配 ⇒ 读侧用 `toProjectRelativePath` 归一，**管理端 pattern 一律按项目相对写**（如 `app/video/**`）；`GET /reviews/:id` 的 `changedFiles` 也已归一为项目相对（TASK-050 / OPT-06）。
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

<!-- doc-kit:core begin -->
！请优先使用中文进行思考和推理，并输出最终结果！

## 基本规则
### 规则 1：编码前先思考 (Think Before Coding)
明确陈述假设；
不确定的地方要提问而不是靠猜；
暴露权衡，列出多种方案的优缺点；
如果存在更简单的方法，要予以反驳。
！！！有任何的疑问请及时提出！！！

### 规则 2：文档优先 (Document first)
以文档为最优先，编写、检查、审核代码之前，请先浏览文档。
任何的修改必须同步相关文档。

### 规则 3：目标驱动执行 (Goal-Driven Execution)
定义成功标准并循环直到验证成功；
不要告诉 Claude 执行步骤，而是定义"成功是什么样"，让它自己迭代；
能用更少步骤达成就用更少步骤。

### 规则 4：确定性逻辑禁止交给模型 (No Non-Language Work)
重试策略、路由逻辑、阈值判断等确定性决策必须写成显式代码（条件语句、配置值、查找表）；
如果答案每次都一样，那它就不是语言任务；
模型只负责分类、摘要、草稿、歧义消解。

### 规则 5：暴露冲突，不要折中 (Surface Conflicts)
当代码库存在两种矛盾模式时，明确指出冲突（"模块 A 用模式 X，模块 B 用模式 Y，新代码该遵循哪个？"），等待人类决策；
不要混合（Blend）两种模式，更不要自行选择。

### 规则 6：代码编写必须添加注释 (Comments must)
必须编写代码注释，注释就是代码最直接的文档，需要尽可能详细的注释！
必须的注释：函数、全局变量、类与类成员（包括公共字段）、关键操作语句。代码更改时注释一定要一起更改。
具体的注释模板见下方项目约定。

### 规则 7：及时记录到文档，以免后续遗忘 （Record in a timely manner）
遇到问题或者总结出经验或者项目出现新的情况时候请及时更新相关文档，需要紧紧依靠文档而不是当前的上下文。

### 规则 8：放宽视野 (Broaden one's perspective)
主动使用当前环境可用的联网搜索工具，主动使用已加载的 skills，不要自个闭门造车。
广泛收集数据、更好地服务文档和代码。

### 规则 9：修改之后必检查 （After modification, it must be checked.）
任何的文档、代码的修改，在完成的修改之后，必须自动进行至少一次的自我检查，发现有错误，自行修复，然后再次进行检查，一直到没有问题为止。
能交给脚本的检查用脚本跑（见「工具」）。

### 规则 10：积极使用子代理
一些对过程不要求，但需要结果的工作请使用子代理

注意：代理数量不要超过 5 个

## 文档体系
文档根：`docs/开发文档`（安装时可配）。通用核心由套件维护、升级时整体替换；项目自己的内容写在下方项目约定。

- `docs/开发文档/index.md`：文档唯一入口
- `docs/开发文档/概要设计.md`：系统概览；`docs/开发文档/需求分析/`：需求卡与需求总表（REQ 编号、验收标准、变更记录）
- `docs/开发文档/记忆/`：经验记忆、进度记忆、草稿本
- `docs/开发文档/详细设计/`：模块 README（从 `_模板_模块README.md` 复制）、测试设计总纲与按模块的用例文档（`测试设计/用例/`）
- `docs/开发文档/代码检查/`：规则清单与结果索引、按代码路径镜像的问题文档
- `docs/开发文档/任务列表/`：任务导航表与证据（任务总账在 `记忆/进度记忆.md`）
- `docs/开发文档/错误修正/`：问题文档与证据
- `docs/开发文档/规范/`：文档审核规范、代码规范
- `docs/开发文档/测试记录/`：测试日志、执行记录、缺陷与异常、测试报告
- `docs/开发文档/资料/`：参考资料

**唯一入口规则**：文档新增、删除、重命名后必须同步 `docs/开发文档/index.md`，所在目录的索引同步更新。

## 经验记忆
文件：`docs/开发文档/记忆/经验记忆.md`（使用方法、目录索引、主题路由表见文件头部）

**记录时机**：遇到用户设定、可复用的开发经验或踩坑结论时及时记录。**每完成一个小步骤**（改完一个类/一个窗口/一组测试/一份文档）就立刻同步 `docs/开发文档/记忆/进度记忆.md` 的“正在执行/已执行”，不要等整个任务收口再补记，避免上下文变长后遗忘细节。

**读取方式**：先读文件头部「使用说明」→ 按「主题路由表」定位到相关二级章节 → 只读命中章节；同一章节内先看条目的加粗结论，需要细节再读正文。**不要一上来通读全文，也不要跳过用户设定。**

**修改纪律（谨慎）**：

1. 只追加或合并“仍然成立”的结论；删除/改写前必须确认已被代码/文档取代，或用户明确要求。
2. 同一主题优先合并进旧条目（保留原日期与判据），**禁止新建重复条目**。
3. 用户设定优先级最高；与其冲突的旧开发经验应删除或标注作废，**不得并存**。
4. 条目必须含日期 + 判据/反例/再评估条件；只写结论、不写触发条件的条目视为无效记忆。
5. 章节增删/重命名后，必须同步更新文件头部的目录索引与主题路由表，并自检锚点可跳转。
6. 禁止一次性批量删除大量历史经验；确需清理时走下方「整理记忆」流程（先用草稿本核对）。
7. 经验记忆只保留“下次可能再犯的坑”；完整排查过程写检查文档/进度记忆，不要重复搬运。

一些过期的设定需要及时清除！

## 状态进度记录
在过程中完成一段任务需要及时更新记录：`docs/开发文档/记忆/进度记忆.md`。

- 正在执行：正在运行的任务，优先读取；计划执行：后续安排的任务；已执行：已完成内容，新的在最前。

**已执行条目的统一格式**：

```markdown
- N（YYYY-MM-DD）**一句话标题**
  **用户指令**：用户原话的要点。
  **结论**：做了什么、结果如何。
  **新增** / **修改**：涉及的主要文件与改动要点。
  **验证**：跑过的命令与结果（通过 / 失败 / 未跑）。
  **未做**：明确没做的事与原因。
  > [代码] `路径` `函数()`：改动说明
  > [文档] `路径`：改动说明
  > [验收] 命令 + 结果
```

编号 = 上一条 + 1，新的在最前；小标签按需增删，但至少有「用户指令」「结论」中的一项；单条 ≤60 行，细节下沉到检查文档 / 任务文档，条目里只留结论和指针。保留 100 条左右，太早的删除。

正在执行格式：正在执行的内容 + 关注的文件列表。注意：
- ‘正在执行’ 和 ‘计划执行’ 每次都要重新写一下，旧状态要及时清除
- 如果用户说明这次是一个临时任务，请不要更新‘进度记忆’，避免插入到主线任务
- 当用户说‘上下文不足了’之类的，将结束当前会话，这时候需要停下所有操作，优先完整的记录当前进度记忆

## 草稿本
文件：`docs/开发文档/记忆/草稿本.md`。功能：用于存储一些临时记忆，不会进行 git 提交，不会存储在历史中。用于在过程中记录一些临时的内容。

- 临时信息，比如一些关键日志点、网络获取结果
- 临时决策，在正式之前，预先编排一些流程，方便复检调整
- 用户的一些临时输入，因为输入框大小有限，用户可以使用'草稿本'记录要发给 AI 的内容

为什么需要：因为 AI 上下文会不断变大，导致容易忘记一些细节，这些临时细节就需要用草稿本保存，避免完全依赖上下文记忆。注意：需要及时清理草稿本，正式的记忆还请写入到'进度记忆.md'和'经验记忆.md'

## 整理记忆
当用户输入，需要进行（记忆整理/整理记忆/整理一下记忆）时候：
1. 先清空‘草稿本.md’，用来做中间修改备份，避免直接在原文件上直接修改，先写入草稿本，核对之后再写回去！
2. 先梳理‘经验记忆.md’里面的一些用户设定或者开发经验，检查是否有重复的，有的需要删除旧的记忆。
3. 有些开发经验是一连串的，如果分的太散，就要整合一下，关联起来。
4. 有些经验是过时的、临时的、或当前项目没用使用的，可以删除；使用面太小的经验如果已经写回代码，就不用在这里重复记忆。
6. '进度记忆.md'保留最新的 100 条记录，太早的删除，不过删除之前先看一下内容，有没有一些可以当作经验的内容，可以记录到 ‘经验记忆.md’。

注意：先用‘草稿本.md’写一下，别直接改文件，草稿本整理完检查一下，再写回

## 任务流程
1. 用户输入
2. 整理资料 -> 如果简单问题直接回答，需要进行复杂操作继续下面流程
3. 同步进度记忆，记录用户输入和一下准备资料
4. 开始执行
5. 执行完一个小阶段，同步进度记忆
6. 完整执行结束，同步进度记忆
7. 流程完毕，等待用户输入

## 工具
### skills

**skill = 流程；规则与清单的唯一来源是项目文档。** 十二个 skill 的触发与产出：

| skill | 触发 | 产出 |
| --- | --- | --- |
| `doc-kit-init` | 安装后首次使用；「初始化文档套件 / 填写项目约定」 | 约定区、CLAUDE.md 项目补充区、符号规则表、存量基线 |
| `doc-kit-sync` | 收尾；完成一个阶段；「同步进度 / 更新进度记忆 / 记录一下进度」 | 重写「正在执行」+「已执行」新增一条 + 应同步的设计 / 索引文档 |
| `doc-kit-memory` | 「记一下这条经验 / 这是用户设定 / 以后都… / 这个坑记下来」 | 经验记忆里一条合并或新增的条目 |
| `doc-kit-organize` | 「整理记忆 / 记忆整理 / 整理一下记忆」 | 经验记忆与进度记忆的整理版（经用户核对后写回） |
| `doc-kit-check` | 「检查一下 xxx 代码 / 按规则检查 / 复检 / 代码检查」 | 代码检查文档 + 用户确认后的修复 + 基线写回 |
| `doc-kit-audit` | 「审核一下文档 / 文档审核 / 设计文档和代码对不对得上」 | 文档审核报告 |
| `doc-kit-task` | 「建个任务文档 / 把这个需求写成任务」；「把这个问题记一下 / 错误修正记录」 | 任务导航行登记（复杂任务可选计划文档）或问题文档 + 证据副本 + 开工时把「正在执行」指向本任务 |
| `doc-kit-plan` | 「写实施计划 / 把任务拆成计划 / 导入计划 / 计划关联任务」 | 任务 ↔ 实施计划的双向链接与索引登记 |
| `doc-kit-resume` | 「恢复工作 / 接着上次 / 上次做到哪 / 恢复会话」 | 恢复摘要（当前任务、进度、冲突、建议下一步） |
| `doc-kit-i18n` | 「改一下英文资产 / 同步英文 / 双语同步」 | 中英资产对齐报告 + 补齐的英文资产或消息键 |
| `doc-kit-triage` | 「分流 lint 发现 / 哪些要修 / 处理基线」 | 分流表（修 / 接受 / 基线）+ 基线更新与复查 |
| `doc-kit-release` | 「发版 / 发布新版本 / 升版本号 / 写更新说明 / 打 tag」 | 版本号与 CHANGELOG 条目 + 发布门禁结果 + 用户确认后的 tag / Release |

文档检查：`python3 tools/doc_kit/doc_lint.py`（结构检查，提交前可加 `--staged`）；`python3 tools/doc_kit/doc_symbols.py`（符号核对）。
### 代码格式化

修改或者补充代码时候需要按项目配置的格式化工具对代码文件进行格式化（见项目约定）。

注意：SDK、一些第三方库，如果库里面有 `.clang-format` 就需要使用库里面对应的，如果没有就不要格式化。

### 文档搜索

**使用 ripgrep (rg) 工具搜索文档内容。** 示例：

```bash
rg "关键词" docs/开发文档/
rg -n "关键词" docs/开发文档/
rg -t md "关键词" docs/开发文档/
```

### git 提交规范

1. 触发提交条件：必须由用户允许，或者用户主动退出，禁止自动提交
2. 提交内容比较多时候，要分批次提交
3. 提交内容格式：见项目约定

### 版本更新说明

- 一次 git 提交之内版本只能更新一次
- 必须有应用代码修改才能更新版本号，如果只是更新文档和测试示例没有改动项目代码或者配置就不能更新版本号
- 版本号更新之前必须向用户确认是否更新

版本号与「更新说明」的位置见项目约定。结语：时间充足，不要着急！
## 钩子
安装了五个钩子（`doc_hooks.py`）：

1. 会话启动（SessionStart）：启动 / 恢复 / 压缩后，注入「正在执行」摘要。
2. 提交提示词（UserPromptSubmit）：识别临时任务与「上下文不足」的说法。
3. 写完即检（PostToolUse，Edit|Write）：文档保存后立刻跑一次 lint。
4. 压缩前（PreCompact）：提醒把关键进度写回文档。
5. 收尾守卫（Stop）：本轮改了代码、进度记忆却没更新时，拦截并提醒一次；当前任务由
   `doc-kit flow` 管理时，顺带做只读产物检查，把缺口写进提示。

会看到的提醒：会话开头的「正在执行」摘要；刚写完文档时的 lint 问题；收尾时进度守卫的提醒。
三种关闭办法：环境变量 `DOC_KIT_HOOKS=off`；配置里 `hooks.enabled=false`；在套件目录执行 `python3 install.py --hooks off --target <项目根>`。
<!-- doc-kit:core end -->

<!-- doc-kit:conventions begin -->
以下七节是**项目约定**，由本项目填写和维护，doc-kit 升级与卸载都不动这里的内容。

> **工作流选择（2026-12-14 用户设定，优先级最高）**：后续一段时间不使用 Comet，统一走 doc-kit。
> 不运行 `comet resume-probe`、不进入 Native/Classic 阶段；现有 Native change 与 selection 仅保留存档，
> 不推进、不删除。用户明确恢复 Comet 后，再还原 Hook 并决定该 change 的处置。

> **新任务工作方式（2026-12-14 用户确认）**：新建任务、做需求解析或任务分解前，先启用 `superpowers:brainstorming`，一次一问澄清目标、边界与取舍，再落任务文档与计划。小修小改也先问一轮；用户明确说「直接改」时才跳过。

## 注释模板

本项目为 TypeScript / Vue 3，导出符号一律写中文 TSDoc：

```ts
/**
 * 一句话说明函数做什么；必要时补「为什么」与副作用。
 * @param input 参数含义、取值范围、能否为空
 * @returns 成功与失败分别返回什么
 * @throws 抛错条件；不抛错时删掉本行
 */
export function doSomething(input: string): Result { ... }
```

- **必须有注释**：导出函数、类、公共字段、全局常量、模块级单例；关键判断与副作用语句写行内注释说明原因，不要复述代码。
- Vue 组件在 `<script setup lang="ts">` 顶部说明组件职责、props 与 emit 契约；模板中的复杂 `v-if`/循环条件写注释。
- 测试文件在 `describe` 前说明这组用例保护什么行为；用例名用「应……/不应……」描述预期。
- 注释用中文，与现有代码一致；代码改动时注释同步改（见规则 6）。

## 代码格式化

- **不引入 Prettier / Ruff 等格式化工具**；仅使用根目录 `eslint.config.mjs`（`typescript-eslint` recommended，`no-explicit-any` 关闭）。
- 手写保持现有风格：**2 空格缩进、单引号、语句末尾分号、长行可保留、中文注释**。
- 当前没有 `lint` npm 脚本；需要检查时直接跑 `pnpm exec eslint <路径>`，不要为此新增脚本或依赖。
- `products/**` 是只读 SVN 工作副本，**禁止格式化**；第三方 SDK 自带 `.clang-format` 时只按该 SDK 自带配置处理，没有就不格式化。

## 构建与测试

```bash
pnpm install                 # pnpm 9.15.0；workspace 包统一版本 0.1.0
pnpm build                   # 递归构建全部 workspace 包
pnpm test:unit               # 单元测试（排除 *.int.spec.ts）
pnpm dev:pg && pnpm migrate  # 集成测试前置：PostgreSQL + Redis + 迁移
KB_IT=1 pnpm test:int        # 集成测试（串行）
pnpm test                    # vitest 全量入口
bash ops/smoke.sh            # 冒烟；入口地址用 API_URL=http://127.0.0.1:<端口>
```

- 首次运行先 `cp ops/.env.example .env` 并按需填值；dev 端口见 `.env` 的 `KB_API_PORT`，web 为 `:5173`，MCP 宿主映射由 `KB_MCP_PORT` 决定。
- **Node 必须用 nvm 的 v24.18.0**：系统 node v18 会在 `node:sqlite` 处直接崩溃。运行 `comet` / `openspec` 时，`/usr/local/bin` 与 openspec 1.14.3 需排在 nvm bin 之前。
- 修改代码后至少跑与改动相关的单测；跨 api/worker/包边界的改动补跑 `pnpm build`。集成测试依赖真实 PG/Redis，未启动时不得把「未跑」写成「通过」。

## git 提交格式

- 采用 Conventional Commits：`<type>(<scope>): <中文摘要>`。
- `type`：`feat` / `fix` / `refactor` / `test` / `docs` / `chore` / `perf`。
- `scope`：`api` / `worker` / `web` / `mcp` / `db` / `kb-core` / `shared` / `svn-client` / `codegraph-client` / `llm-client` / `ops` / `docs` / `native` / `classic`；跨模块用最贴近的包名。
- 摘要用中文、动词开头、不超过 50 字；一次提交只做一件事，跨模块改动分批次提交。
- 正文写「为什么」与取舍，不复述 diff；关联任务时写 `TASK-xxx`。
- **触发条件**：必须由用户允许或用户主动要求才提交；禁止自动提交。AI 协作产生的提交按宿主提示附 `Co-Authored-By` 行。

## 版本与更新说明

- **唯一版本号**：根 `package.json` 的 `version` 字段（workspace 包各自的 `0.1.0` 不参与发布，不单独升）。
- **更新说明**：根 `CHANGELOG.md`，采用 Keep a Changelog 风格：`## [x.y.z] - YYYY-MM-DD`，小节用「新增 / 变更 / 修复 / 移除」。
- **何时升**：有应用代码修改的 `feat` / `fix` / `perf` 升 **patch**；仅文档、测试、示例或格式化不改代码时不升版本号；一次提交内版本只升一次。
- **升版本前必须向用户确认**；版本号与 `CHANGELOG.md` 同一次提交更新，CHANGELOG 只写用户可感知的变化。

## 平台执行规范

本项目实际运行在 **Linux + bash**，不维护 Windows/PowerShell 流程：

- 命令一律在 bash 下执行，路径统一用 `/`；新增脚本用 `.sh`，首行 `#!/usr/bin/env bash`，建议 `set -euo pipefail`。
- 脚本通过 `bash <脚本>` 调用，不依赖可执行位；不要用 `/mnt/c`、`C:\`、`Copy-Item` 等 Windows 写法。
- 环境变量走 `.env` / `docker compose --env-file`；**compose 是显式白名单（无 `env_file`）**，新增 `KB_*` 变量必须同时加入 `ops/docker-compose.yml` 与 `docs/kb-platform/deploy.md`。
- 长驻服务用 `pnpm dev:api` / `dev:worker` / `dev:mcp` / `dev:web` 启动；端口冲突先查 `.env`，不要改代码写死。
- 文档与脚本自检用 `python3 tools/doc_kit/doc_lint.py`；`python3` 不可用时才依次尝试 `python`、`py -3`。

## 临时目录

- 一次性临时文件用 `mktemp -d` / `fs.mkdtempSync` 创建，用完立即删除；**不得写进 `products/**`（只读）**，也不要在仓库工作区留下临时文件。
- 仓库内允许的运行期目录：`uploads/`（上传件，已 gitignore）、`.secrets/`（本地明文凭据，绝不入库）、`.codegraph/`（本地索引）、`docs/comet/runtime/`（Comet 运行轨迹，已 gitignore）。
- 测试的临时目录放在系统 temp，并在 `afterAll` 清理；`claude-headless` 的 MCP 临时配置必须用 `mkdtemp` 且调用结束即删（见 `AGENTS.md` 提交-通知-评审-AI 速览）。
<!-- doc-kit:conventions end -->
