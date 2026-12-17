# 平台基座部署手册（web-kb-platform-foundation）

## 拓扑

- **dev**：`cp ops/.env.example .env`（填密钥，见下节）→ `corepack enable --install-directory ~/.local/bin`（pnpm 由 packageManager 锁 9.15.0）→ `pnpm install` → `pnpm dev:pg`（仅 postgres+redis，pg 端口默认 5432 可用 `KB_PG_PORT` 改 5433 避让宿主）→ `pnpm migrate` → `pnpm dev:api` + `pnpm dev:worker`（+ 可选 `pnpm dev:web`，dev 代理 `/api` → api 端口，默认 3100 可 `KB_API_PORT` 覆盖）
- **deploy 全栈**：`docker compose --env-file .env -f ops/docker-compose.yml --profile full up -d --build`（web :8080 反代 `/api`；容器内 api 恒 3000）
- **冒烟**：`API_URL=http://127.0.0.1:<api端口> pnpm smoke`（api /health + worker 连队列断言）
- 本机实况备注：宿主 3000 被外部服务占用（dev 用 3100）；compose 镜像用本地 postgres:15 / redis:latest（docker daemon 代理 192.168.9.98 已失效，无法拉取 alpine tag；修复 daemon 代理后可换回）

## 密钥与引导

- `KB_MASTER_KEY`：32 字节 base64——`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`。
  缺失且库中已有密文 → api/worker **拒启**（不得空密钥降级）；缺失且无密文 → 可启动（warn），但创建带凭据项目会 400。
- `KB_SESSION_SECRET`：cookie 签名（缺失拒启）。
- `KB_ADMIN_USER/KB_ADMIN_PASSWORD`：仅 users 空表时 seed 首个管理员（幂等）。
- 密钥轮换：旧密文不可逆——需先清除项目凭据（PATCH credentials:null）再换钥（换钥工具属后续 change）。

## 网络

- npm 安装走代理 `192.168.50.32:7890`（根 `.npmrc`）；Docker 构建期 `--build-arg HTTP_PROXY/HTTPS_PROXY` 注入。
- 运行时容器不设代理（SVN 内网直连）；svn 命令统一 `--non-interactive --trust-server-cert-failures unknown-ca,cn-mismatch,expired`
  ——后两类是 **svn_url 为 IP 直连**部署的常态（证书发给域名、IP 访问必 cn-mismatch；内网证书过期是运维常态），
  仅豁免 unknown-ca 时容器干净环境会直接 E230001（宿主能通常是吃了 ~/.subversion 历史接受缓存的红利）。

## 数据

- 迁移：`pnpm migrate`（生产禁用 `KB_DB_SYNCHRONIZE`——synchronize 仅 dev 首启逃生门，生产建表一律走迁移）。
- **project-disable 带 1 个迁移，升级必重跑**：迁移 `1760000000013-ProjectDisable`（`projects` 加
  `disabled_at` timestamptz，additive nullable，不新建表）——load 新镜像后**必须重跑 `pnpm migrate` 再 up**
  （服务器侧 typeorm 命令形态见 runbook §4）；漏跑的直接症状是 PATCH 停用报「column does not exist」。
- **增量索引同步（2026-10-20）带 1 个迁移**：`1760000000014-ProjectIndexDirty`（`projects` 加
  `index_dirty` boolean NOT NULL DEFAULT false，additive、存量行全 false）。漏跑的直接症状是 worker
  每轮写 `index_dirty` 报「column does not exist」→ 同步轮失败。无新增 `KB_*` 变量；
  `SVN_*` 超时/锁键仍为编译期常量，compose 白名单无需变更。
- **目录最后提交（2026-10-22）带 1 个迁移，升级必重跑**：迁移
  `1760000000015-FileLastCommits`（新建 `file_last_commits` 表：`project_id` / `path` / `revision`，
  主键 `(project_id, path)`，外键 `projects(id) ON DELETE CASCADE`）——load 新镜像后**必须重跑
  `pnpm migrate` 再 up**；漏跑的直接症状是 `/projects/:id/tree` 报「relation
  "file_last_commits" does not exist」→ 目录列表 500。
  部署顺序：**迁移 → worker（启动后异步回填存量索引）→ api + web**；
  回滚按逆序（先回滚 api/web、再回滚 worker，表可保留）。
  无新增 `KB_*` 变量，compose 白名单无需变更。
- 备份：`docker compose --env-file .env -f ops/docker-compose.yml exec postgres pg_dump -U kb kb > backup.sql`。
- **备份清单 = PG 卷 + uploads 目录**（customization-doc-upload 起，平台数据不再只在库里）：
  `tar -C <仓库根> -czf uploads-$(date +%F).tar.gz uploads/`（uploads 与 products 同级，是 compose 挂载给 api 的宿主目录）。
  两侧丢失的后果不对称——**uploads 丢失时库行仍在**（下载 410 显式暴露，可重新上传补齐）；
  **PG 丢失时物理文件全部成为孤儿**（可重建条目后手动归位，或由孤儿清扫回收）——按业务取舍决定恢复顺序，
  **恢复演练先 PG 后 uploads**（runbook §6 同口径）。
- 回滚：`git revert` 或删 `apps/ packages/ ops/` + `docker compose -f ops/docker-compose.yml down -v`；`products/` 数据区不受影响（平台只读原则，工作副本由 svn 管理）。
- **项目凭据的存储形态（svn-mtls-cred 起）**：`projects.cred_*` 单 AES-256-GCM 三元组加密整个凭据 blob，
  JSON 结构 `{username, password, caPem, clientCertP12Base64, clientCertPassword}`（mTLS 三件套收敛进同一 blob，
  api 加密 / worker 解密，明文只在调用栈内）；`has_cert`/`has_client_cert` 两列只是回显布尔（回显路径不解密）。
  旧的独立证书三元组 `cert_*` 保留为兼容读（新写入不再使用，PATCH 凭据时会把旧三元组折算进 blob 并清空）。
  对应 svn 侧：CA 链 → `servers:global:ssl-authority-files`、客户端证书 → `ssl-client-cert-file`/`ssl-client-cert-password`
  （材料落 mkdtemp 临时目录、命令后即删；`--config-option` 值里的证书密码在错误消息中一律掩码）。

## 上传件目录与上限联动（customization-doc-upload）

- **服务器预建 `uploads/` 目录并定归属**：compose 只给 api 挂 `../uploads:/data/uploads`（worker/mcp 不挂）。
  compose 对缺失的 bind mount 源会**自建 root 属主目录**——归属失控：部署用户跑的备份 tar、手工清理动不了
  root 属主文件；将来容器若收紧为非 root 运行，写入会直接失败。因此 up 之前先手工预建并把归属定到部署用户
  （本轮部署顺序见 runbook §7 升级要点；design 定稿口径）。目录布局：
  `uploads/.staging/<uuid>`（暂存，超 24h 残留由清扫回收）与
  `uploads/customizations/<project_id>/<customization_id>/<uuid>.<ext>`（最终键，即库表
  `customization_docs.storage_key`；路径段全部服务端生成）。
- **两处上限，语义不同**：后端语义上限 = 单文件 **50MB**（超限 400「单个文件不能超过 50MB」）+
  每条目 **20 个**（超限 400「每条定制最多上传 20 个文档」）+ 30 后缀白名单（`KB_DOC_EXT_WHITELIST` 可配，见变量表）与魔数抽查（详见
  customization-ledger.md）；nginx 在 `location /api/` 设 `client_max_body_size 120m` 是**代理硬顶**——
  **>120MiB 的单个请求被 nginx 直接以 HTML 413 拦截**，到不了后端，错误页是 nginx 默认英文页
  （不是平台的 JSON 错误文案），属任何代理硬顶的固有边界。该指令只放 `/api/`，未放大到 server 级。
- **批量导入的包根 `filetypes.txt`（2026-10-29）**：用户可在每个导入包的根目录（与 `backlog.csv` 同层）
  放一个 `filetypes.txt`，逗号/换行分隔声明**追加**后缀（`#` 注释、UTF-8/UTF-16 BOM 均可），
  有效白名单 = `KB_DOC_EXT_WHITELIST` ∪ 该文件声明。它是**请求级临时放宽**：不落库、不影响单文件上传、
  文件本身不挂载；管理端要全局放宽仍应改 `KB_DOC_EXT_WHITELIST`。前端从 `/customizations/doc-accept`
  拉取当前白名单做预检与 `accept` 渲染，管理员改环境变量后无需改前端（重启 api 生效）。
- **批量导入如何避开硬顶（2026-10-28 起）**：文件夹批量导入在前端按**累计 ≤40MB 自动分批**提交
  （`apps/web/src/views/batch-import.ts` 的 `BATCH_MAX_BYTES`），因此单个请求不会接近 120m；
  用户在界面上只会看到「将分 N 批提交」的整体进度，无需自己切分。选择 120m 的余量用于覆盖
  单文件上传（50MB + multipart 开销）。**若仍出现 413**：说明请求绕过了前端分批逻辑（例如直接用
  curl/脚本灌大包），或 nginx 配置未随镜像更新——先核对容器内
  `docker exec <web容器> grep client_max_body_size /etc/nginx/conf.d/default.conf` 的实际值。
- **孤儿清扫（运维面）**：api 启动时惰性扫一次（不阻塞 listen）；此后管理员可按需触发
  `POST /admin/uploads/sweep`（admin）。回报 `SweepReport` 七字段：`running`（互斥闸：true = 已有清扫
  在进行、本次未执行）/ `scannedFiles` / `deletedFiles` / `deletedBytes` / `prunedDirs`（自底向上修剪
  空目录，`customizations/` 本身保留）/ `stoppedEarly`（**保险丝：单次删满 1000 即停，>1000 孤儿需多轮
  清完**）/ `stagingCleaned`（`.staging` 中超 24h 的残留清理数）。清扫只删「盘有行无」的文件——镜像规则
  **盘无行删、行无盘不动库**（后者下载 410 显式暴露）；不写审计，回报即结果。

## 已知边界

- **Alpine 容器的 svn 1.14 与弱证书族 mTLS 服务器握手不兼容**：fgv100 的 SVN 服务器
  （https://192.168.7.208，four-faith 内网）为强制 mTLS ＋ 弱证书族——服务器证书由 Four-Faith Root CA
  （RSA 1024/SHA1）签发、已过期、CN 是域名而访问走 IP，同时要求客户端 .p12。宿主 svn 1.9.3
  （openssl 1.0 链）＋ 手配 `~/.subversion/servers` 可连通；容器 svn 1.14.5 对该服务器**穷尽参数组合
  仍握手失败**（底层 TLS 能力差异，非配置问题）。因此**容器 worker 在此类服务器前的同步/初审不可用**：
  请用 dev/宿主 worker 跑全链路，或等服务器证书升级（换 2048 位/SHA256、未过期、含 IP SAN）后容器自然可用。
  本功能的凭据配置（CA 链＋客户端证书）对宿主与容器是同一份，服务器升级后无需重配。

## ⚠ 容器环境变量是**显式白名单**（加变量前必读）

`ops/docker-compose.yml` 的 api 与 worker 共用 `environment: *appenv`（mcp 服务经 `<<: *appenv`
并入同一白名单），
**全文没有 `env_file`** ⇒ **任何新 `KB_*` 不追加进那段就收不到**（容器里它不是「空」而是不存在）。
本 change 曾因此漏掉 `KB_AI_IMPACT_BUDGET`（已补）。数值项**必须加引号**
（`"${VAR:-60}"`）：不加引号时 compose 会把插值结果当 YAML 数字，非字符串环境变量会被拒绝。
`ai-qa-and-mcp` 新增的 6 个变量**已入白名单**：QA 三变量（`KB_QA_*`）追加在 appenv 锚内，
MCP 三变量（`KB_MCP_*`）在 mcp 服务段（`KB_MCP_PORT` 容器内恒 `"3100"`，宿主映射走插值）。
后续追加的 `KB_QA_TERM_DICT`（QA 提词术语词典，字符串非数值，故不加引号）同样已入 appenv 锚。
`review-result-email-report` 的 `KB_SVN_AUTHOR_EMAIL_DOMAIN`（评审报告邮件域名，字符串非数值）
也已入 appenv 锚——读取方仅 api，worker/mcp 继承到也无害（各自不读）。

### 环境变量表（`svn-commit-notify-review` 引入/追加）

> **「注入范围」与「读取方」是两件事，别混**：
> compose 的 `environment: *appenv` 被 api 与 worker **共用**（mcp 经 `<<: *appenv` 合并注入），
> 所以下表 `svn-commit-notify-review` 各行在
> **三个容器里都有**；但**生产代码里真正读它们的全是 worker**
> （api 侧只用 `@kb/shared` 的**常量**做钳位与校验，不读这些 env）。
> 在 api 容器里改这些值不会有任何效果——**要改就改 `.env`（一起生效）**。
> 表末 `ai-qa-and-mcp` 追加的 6 行不同：`KB_QA_*` 由 **api** 进程读取，`KB_MCP_*` 仅 **mcp** 进程读取。

读取方一栏：**worker** = 仅 worker 进程实际读取；**api**/**mcp** 同理。

| 变量 | 默认值 | 读取方 | 作用 |
|---|---|---|---|
| `KB_WATCH_INTERVAL_SEC` | `60` | **worker** | 提交轮询默认间隔（秒），**只对 `watch_interval_sec IS NULL` 的项目生效**；项目级可覆盖（钳位 `[10, 86400]`）。**⚠ worker 只在启动时读一次本变量 ⇒ 改它必须重启 worker**；而**项目级间隔**（走 `PATCH /admin/projects/:id`）由一个唤醒 tick（`KB_WATCH_WAKE_TICK_SEC`，默认 10s）内的调度对账生效、**不需要重启** |
| `KB_WATCH_MAX_PROJECTS_PER_TICK` | `50` | **worker** | 单轮扫描的项目数上限 |
| `KB_WATCH_WAKE_TICK_SEC` | `10` | **worker** | hook 唤醒扫描的 tick 间隔（秒） |
| `KB_INDEX_SYNC_TIMEOUT_MS` | `14400000`（4h） | **worker** | 每日 02:00（`Asia/Shanghai`）`index-sync` 队列执行单项目 `codegraph sync` 的超时（ms）；非正数/非法值回退 4h。**⚠ worker 启动时读取，修改需重启 worker**——TASK-053 新增 |
| `KB_INDEX_BUILD_TIMEOUT_MS` | `14400000`（4h） | **worker** | `codegraph init` / `codegraph index` 全量构建与重建的超时（ms）；非正数/非法值回退 4h。**⚠ worker 启动时读取，修改需重启 worker**；超时/失败审计会附带 stdout/stderr 尾部——TASK-054 新增 |
| `KB_NOTIFY_MAX_REVS_PER_MESSAGE` | `20` | **worker** | 一条聚合通知最多列几个 revision（超出折叠为「另有 N 个提交」） |
| `KB_REVIEW_TIMEOUT_HOURS` | `24` | **worker** | 评审超时提醒的默认时限（小时）；项目级可覆盖，`reviewEscalateHours` 未配时升级点 = 再过一个此时限 |
| `KB_AI_CONTEXT_BUDGET` | `8192` | **worker** | `llm-rag` 检索回的源码片段预算（字符） |
| `KB_AI_DIFF_BUDGET` | `4096` | **worker** | 两引擎共用的**单批阈值**（字符）：摊平 diff 不超过它的提交走单次调用路径（行为与分批能力引入前完全一致）；超过则按文件路径排序贪心分批，每批各享该额度（批内仍兜底截断）——ai-review-batching 语义升级 |
| `KB_AI_REVIEW_MAX_BATCHES` | `4` | **worker** | 分批评审批数上限：超出上限只评审字典序前 N 批，其余文件在评审页标注「未覆盖 X 个文件」（不静默丢弃）。0/负数/非法值回退 4——ai-review-batching 新增 |
| `KB_AI_IMPACT_BUDGET` | **`8192`** | **worker** | 两引擎共用的影响面段落预算（字符）。**T21 新增并把默认值提到 8192**：实测 r4155 在 4096 下调用方列被清零 |
| `KB_AI_OUTPUT_BUDGET_TOKENS` | `2000` | **worker** | 初审（`llm-rag`）LLM 输出预算（token）：适配层按 ~4× 放大成 max_tokens 下发（设 3000 → 下发 12000），**仅初审这一处调用**，notify 摘要与 QA 不受影响。⚠ 实测 3200 曾被 reasoning 长尾撞满致 content 空 → `ai_state='unavailable'`；调大后若生成变慢撞超时，同步调大 `KB_AI_REQUEST_TIMEOUT_MS`——ai-output-budget-env 新增 |
| `KB_AI_REQUEST_TIMEOUT_MS` | `300000` | **worker** | 初审 LLM 请求超时（ms）：**仅初审这一处调用**（notify 摘要 / QA 维持适配层默认 120s）。预算调大后生成时长随之变长，撞超时（表现同为 unavailable）就调它——ai-output-budget-env 新增 |
| `KB_LLM_MAX_TOKENS` | `1024` | **worker** | LLM 客户端级输出预算兜底（**仅当调用方省略 `maxTokens` 时生效**；现有两条调用路径都显式传值 ⇒ 调它不影响实际下发） |
| `KB_LLM_BASE_URL` | （无） | **worker** | OpenAI 兼容端点的**原始根**，**不带 `/v1`**（`/v1` 由适配层拼） |
| `KB_LLM_API_KEY` | （无） | **worker** | LLM 密钥 |
| `KB_LLM_MODEL` | （无） | **worker** | 模型名 |
| `KB_CLAUDE_HEADLESS_PROXY` | （无） | **worker** | `claude-headless` 的出网代理。**未配时平台显式删掉继承来的 `HTTP_PROXY`/`HTTPS_PROXY`** |
| `KB_CLAUDE_BINARY` | `claude` | **worker** | `claude` CLI 可执行文件名 |
| `ANTHROPIC_AUTH_TOKEN` | （无） | **worker** | claude CLI 原生变量（平台仅透传）：中转站令牌。**配齐 `ANTHROPIC_*` 才启用 claude-headless**（见 ai-engine-setup.md §4.2）；令牌泄漏后在中转站换发 |
| `ANTHROPIC_BASE_URL` | （无） | **worker** | claude CLI 原生变量：内网 Anthropic 兼容中转端点（IP 直连，不依赖 dns/extra_hosts 防护） |
| `ANTHROPIC_DEFAULT_OPUS_MODEL` | （无） | **worker** | claude CLI 原生变量：opus 档模型映射 |
| `ANTHROPIC_DEFAULT_SONNET_MODEL` | （无） | **worker** | claude CLI 原生变量：sonnet 档模型映射（**初审实际生效档**） |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL` | （无） | **worker** | claude CLI 原生变量：haiku 档模型映射 |
| `API_TIMEOUT_MS` | `300000` | **worker** | claude CLI 原生变量：CLI 侧请求超时（ms）；实际生效上限 = worker spawn 300s |
| `KB_WEB_BASE_URL` | （无） | **worker** | 通知里绝对链接的前缀（尾部 `/` 会被剥掉）。**未配 → 通知生成相对链接** |
| `KB_QA_CONTEXT_BUDGET` | `8192` | **api** | QA 引用召回拼进提示词的上下文预算（字符）——`ai-qa-and-mcp` 新增 |
| `KB_QA_MAX_CONCURRENT` | `4` | **api** | QA 全局并发上限（**单用户并发恒 1**，超限直接 429 拒绝）——`ai-qa-and-mcp` 新增 |
| `KB_QA_CACHE_TTL_DAYS` | `30` | **api** | QA 缓存（`qa_cache`）保留天数，过期行由进程内周期清理删除——`ai-qa-and-mcp` 新增 |
| `KB_QA_TERM_DICT` | （无） | **api** | QA 提词的业务术语词典，格式 `中文词=英文词1,英文词2;中文词2=英文词3`（分号分条目、等号分中英、逗号分多英文词；畸形条目跳过不报错）。作用：中文问题提词时把右侧英文词喂给提词模型提升检索命中，英文词须对目标代码库真实可检索。未设/空 = 无词典，行为不变——QA 检索质量改进新增 |
| `KB_MCP_PORT` | `3100` | **mcp** | MCP 监听端口。**容器内恒 `3100`**（compose 写死），宿主映射走本变量插值（`${KB_MCP_PORT:-3100}:3100`）；本地 dev 建议 `3110` 避开宿主 api 的 `KB_API_PORT=3100`——`ai-qa-and-mcp` 新增 |
| `KB_MCP_RATE_LIMIT_PER_MIN` | `30` | **mcp** | MCP 用户级令牌桶限流（次/分钟，突发 10；超限 `429`，进程重启清零）——`ai-qa-and-mcp` 新增 |
| `KB_MCP_DIFF_MAX_CHARS` | `20000` | **mcp** | `kb_svn_history` diff 输出截断阈值（字符，超限截断并附标注）——`ai-qa-and-mcp` 新增 |
| `KB_SVN_AUTHOR_EMAIL_DOMAIN` | （无） | **api** | 评审**驳回**时的「代码 Review 报告」邮件规则域名：svn author 剥尾部数字 + `@本域名` 直发（收件人不依赖平台账号，命中账号也只发规则邮箱）。未设/空 = 功能关闭，驳回时维持平台账号映射通知；**通过时不发送任何结果通知**（review-result-email-reject-only）。无 email 渠道/发送失败由 worker 落 admin 站内信兜底——`review-result-email-report` 新增 |
| `KB_UPLOAD_ROOT` | `/data/uploads` | **api** | 平台上传件根目录（定制文档二进制：`.staging/` 暂存 + `customizations/` 最终键子树）。**容器内恒 `/data/uploads`**（compose 写死挂载 `../uploads:/data/uploads`，已入 appenv 锚），仅 api 读写（worker/mcp 不挂 uploads 卷，继承到也不读）；dev 未设时回退 `os.tmpdir()/kb-uploads-dev`，无配置也可跑。⚠ 数据落点由**卷挂载**决定，`.env` 里改本变量会与挂载脱节（同 `KB_PRODUCTS_ROOT` 陷阱，见 runbook §2），通常无需显式配置——customization-doc-upload 新增 |
| `KB_DOC_EXT_WHITELIST` | （无 = 内置 30 后缀） | **api** | 上传件后缀白名单（逗号分隔，如 `docx,xlsx,pdf,jpg,bin`）。**空/全无效 = 内置 30 后缀默认**（办公/归档/图片/音视频/bin，全表见 customization-ledger.md）。仅影响校验与 `/customizations/doc-accept` 下发；批量导入的包根 `filetypes.txt` 可在其上追加（请求级，不持久化）。改后需重启 api 容器生效 |

变量语义、预算取值的实测依据、以及 `x-opencode-session` / `/v1` / 4× 放大等适配层约束，
见 [`ai-engine-setup.md`](./ai-engine-setup.md) 第二、三节。

### 三个新文档

| 文档 | 给谁看 |
|---|---|
| [`notify-channels-setup.md`](./notify-channels-setup.md) | 管理员：企微/钉钉/邮件配置、测试发送、凭据加密与轮换、静默时段、站内信兜底 |
| [`review-workflow-guide.md`](./review-workflow-guide.md) | 管理员 + 评审人：自动建评审、路由 pattern 语义、状态机与权限、行级评论、超时提醒、结果回流 |
| [`ai-engine-setup.md`](./ai-engine-setup.md) | 管理员 + 运维：两引擎选择、`KB_LLM_*` 实测约束、预算、claude CLI 前置、健康探测与自动回退、出网与隐私边界 |

### 回归基线（本 change 收尾实测）

本 change 的验证档位固定为三条命令，改动后请重跑并与下表比对：

```bash
pnpm -r build                    # 期望 exit 0
pnpm test:unit                   # 期望全绿
KB_IT=1 pnpm test:int            # 需要真实 PG + Redis（见下）
```

- `KB_IT=1 pnpm test:int` 需要**真实 PG 与真实 Redis**（dev 库即可），
  且**部分用例会真打外部 LLM 端点**（`llm-smoke.int.spec.ts` 只在配了 `KB_LLM_BASE_URL` 时执行，
  否则整组跳过）⇒ 该档位**非 hermetic、有花费**，无网机器上会假红。
- 这三条命令的**当次实测输出**记录在下面（时间与命令原样保留）。

### `test:int` 与常驻 dev worker 并存（队列隔离）

**无需先停 worker**——原「跑 `test:int` 前必须先确保没有 worker 消费者在跑」的前提
**已作废**（2026-09-19 修复，见本节末）。

- 问题：`apps/api/test/review-routes.int.spec.ts`（评审结果回流）会**断言队列内容**
  （「api 只投 direct job，自己不写站内信」）。同机常驻的 worker（`pnpm dev:worker`、
  任何 `apps/worker/dist/main`）连的是**同一个 Redis 的 db0**，它会在**毫秒级**把 job
  消费掉，并按生产者的 `removeOnComplete: true` 抹掉 ⇒ 该用例**确定性失败**
  （实测事件流：job `added → active → completed` 间隔 7ms）。
- 修法（照 `apps/worker/test/full-loop.int.spec.ts` 的既有纪律）：把该用例的队列挪到
  **非默认 db（db12）**，并用 `Test.createTestingModule(...).overrideProvider(ReviewQueues)`
  把 api 侧那两个生产者（结果回流 → `QUEUE_NOTIFY`、终态取消 → `QUEUE_REVIEW_TIMEOUT`）
  覆盖成同一批 Queue 实例 —— 这样**生产者的落点与断言的读点才是同一个 db**。
  dev worker 只监听 db0，够不着 db12。**断言一字未改**：这是隔离问题，不是断言太严。
- 由此得出的纪律：**集成用例的队列一律落非默认 db**（本仓既有约定：db13 full-loop /
  db14 impact / db15 notify 等）。新增用例若仍用 db0，就又会退化成「必须在没有 worker
  的机器上才跑得过」。

修复前后实测（**常驻 dev worker 全程在跑**，`KB_IT=1 pnpm vitest run
apps/api/test/review-routes.int.spec.ts --no-file-parallelism`）：

```console
# 改前（3 次里 2 次确定性失败）
 ❯ apps/api/test/review-routes.int.spec.ts (12 tests | 1 failed) 400ms
   × 评审路由规则与结果回流（集成：真实 PG + Redis） > 评审结果回流 > author 可映射 →
     投出含 direct.userIds=[提交人] 的 notify job，api 自己不写站内信 32ms
     → expected [] to have a length of 1 but got +0
   ❯ apps/api/test/review-routes.int.spec.ts:302:20
 File 1 failed (1) | Tests 1 failed | 11 passed (12)

# 改后（连跑 3 次）
 ✓ apps/api/test/review-routes.int.spec.ts (12 tests) 418ms
 Test Files  1 passed (1) | Tests  12 passed (12)
 # 3 次均为 12 passed
```

dev worker 确实在消费 db0 的证据（同机探针，`bullmq` 直接读 db0 的 `commit-notify`）：
`workers on db0/commit-notify: ["commit-notify"]`；投一条 job → 事件流
`added(+5ms) → active(+5ms) → completed(+12ms)`，job 在 `removeOnComplete` 下消失。

### 实测记录（2026-09-19 14:10–14:13 CST，本机 dev 环境：PG 5433 + Redis 6379）

命令与输出原样保留：

```console
$ pnpm -r build
apps/web build: ✓ built in 6.38s
apps/api build: Done
apps/worker build: Done
# EXIT=0

$ pnpm test:unit
 Test Files  72 passed (72)
      Tests  716 passed (716)
   Duration  9.77s

$ KB_IT=1 pnpm test:int
 Test Files  1 failed | 26 passed | 1 skipped (28)
      Tests  1 failed | 270 passed | 2 skipped (273)
   Duration  69.47s
```

- **唯一的失败是环境耦合**（**已修复**，见上一节）：`apps/api/test/review-routes.int.spec.ts` 的
  「author 可映射 → 投出含 direct.userIds=[提交人] 的 notify job」——
  失败原因是**本机有一个常驻 worker 消费者把 job 消费掉了**（已复核 Redis 事件流）。
  该文件现已在 db12 上隔离，**常驻 worker 在跑也全绿** ⇒ 上面这段输出是**修复前**的记录，
  重跑基线时预期从 `1 failed | 26 passed` 变为 `27 passed`（下面这条 `1 failed` 的计数
  是历史值，不要照抄）。
- 跳过：`llm-smoke.int.spec.ts` 整组跳过（它是既有用例；只有 `KB_IT=1` 且测试进程
  真读到 `KB_LLM_BASE_URL` 时才执行）。
- 同一 change 的**早期基线**（T20，2026-09-19 03:42）：`pnpm test:unit` = 69 文件 / 647 用例全绿，
  `KB_IT=1 pnpm test:int` = 26 passed | 1 skipped（27 文件）/ 251 passed | 2 skipped（253 用例）。
  之后的 T21、T22 又追加了用例，故当前数字更大——**以上面的当次实测为准**。

## 运维语义速查

- 同步任务：BullMQ 队列 `svn-sync`，jobId=`project:{id}:sync`（同项目单飞行幂等），attempts 3、指数退避 5s 起；重试耗尽 → `projects.status='error'` + `error_msg` + `sync_events(phase=final)`。
- 每日索引同步（TASK-053）：常规 `svn-sync` 有变更时只置 `projects.index_dirty=true` 并写 `defer` 审计，不再在 watch 链路跑 codegraph；独立 `index-sync` 队列每日 02:00（`Asia/Shanghai`）扫描 `index_dirty=true AND disabled_at IS NULL` 的项目，对 `index_status=ready`、索引 db 存在且无活跃 codegraph 写者的项目执行 `codegraph sync`，成功清 dirty、失败保持 dirty。首次导入（`pending`）与管理员 `reindex` 仍立即执行；新队列同样 `concurrency=1`。
- 审计：`sync_events`（kind ∈ svn/index/cred）为全程单一事实源；detail 不落明文密码/证书。
- 索引：健康 `.codegraph` 自动跳过（接管）；`POST /admin/projects/:id/reindex` 强制重建（force）；索引失败不阻断 svn 数据（index_status=error 可单独重建）。
- 全量构建与超时残留（TASK-054）：`codegraph init` / `codegraph index` 超时默认 4 小时（`KB_INDEX_BUILD_TIMEOUT_MS`）；超时或失败的错误审计带最后 stdout/stderr 尾部。worker 容器配置 `init: true`（tini 作为 PID 1），超时 `killTree` 杀组后及时回收子进程，避免僵尸 PID 让 codegraph 的 `kill(pid,0)` 误判 `codegraph.lock` / `rebuild.pid` / `writer.pid` 仍存活；若手工确认无活跃 codegraph 进程且锁文件残留，可用 `codegraph unlock`（仅清 `codegraph.lock`）或重启 worker 容器清 PID 命名空间。
