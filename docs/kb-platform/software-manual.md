# 产品代码知识库平台 软件使用说明书

本说明书是平台的正式使用手册，面向初次接手的管理员与最终用户，覆盖运行环境、安装部署、初始化登录、各功能模块的步骤化操作、日常维护与故障处理。命令、端口、页面路由均以仓库代码为准。

## 1 引言

### 1.1 编写目的

说明平台「装起来、用起来、维护起来」的完整操作路径。每一步操作给出可照做的步骤与预期结果；出问题时按第 8 章的故障表对号入座。

### 1.2 读者对象

- **平台管理员（admin）**：负责部署、建产品与项目、配置 SVN 接入、通知渠道、评审路由与 AI 引擎。
- **最终用户（user）**：检索、浏览源码、查提交历史、代码问答、订阅提交通知、参与评审。
- **运维人员**：日常巡检、备份、日志排查、密钥管理。

### 1.3 术语表

| 术语 | 含义 |
|---|---|
| 产品／项目 | 平台两级组织。产品位如「安防监控」，其下挂具体项目（如 fgv100）；两者均有 kebab-case 的 slug 标识 |
| 工作副本 | 平台在 `products/<产品>/<项目>/` 维护的 SVN 检出目录，**只读**，浏览页看到的就是它 |
| codegraph 索引 | 每个项目独立的代码知识图谱（`.codegraph` 目录），符号检索、调用链、影响面都依赖它 |
| revision（r 号） | SVN 的全局版本号；历史页、评审、通知都以它定位一次提交 |
| 同步（sync） | 平台拉取 SVN 更新并入库提交记录的队列任务（BullMQ 队列 `svn-sync`） |
| 订阅 pattern | 订阅与评审路由共用的路径匹配表达式：`*` 不跨目录，`**` 跨目录；按**项目相对**路径写 |
| 评审状态机 | pending（待评审）→ reviewing（评审中）→ approved／rejected（终态）；首表态自动进入 reviewing，全票通过或任一驳回即终态；仅被指派评审人可表态（admin 非指派同样 403，无一票定稿权） |
| PAT | 个人访问令牌（`kbp_` 开头），MCP 接入的 Bearer 凭据，明文只显示一次 |
| MCP | Model Context Protocol；平台以 HTTP 只读工具形式向 Claude Code 等客户端提供检索能力 |
| 站内信 | 通知中心里的站内消息；所有通知必写站内信，推送渠道只是叠加 |

## 2 软件概述

### 2.1 软件定位

本平台是多产品线 SVN 代码的统一知识库底座：以每项目独立的 codegraph 索引为核心，向团队提供检索、浏览、历史、AI 问答等只读查阅能力，并围绕提交流转提供「监听 → 影响面 → 通知 → 人工评审 → AI 初审参考」的闭环。平台对 `products/` 数据区只做 svn 维护操作，任何功能都不改动产品代码。

### 2.2 功能清单

| 模块 | 主要功能 | 使用者 |
|---|---|---|
| 产品与项目管理 | 产品位增改、建项目、SVN 凭据接入、同步与索引触发、同步事件时间线 | admin |
| 代码检索 | 符号／全文检索、调用者与被调用链、命中跳转源码行 | 全部用户 |
| 代码浏览 | 目录树懒加载、语法高亮、行级定位链接分享 | 全部用户 |
| 提交历史 | 提交列表过滤、单提交 diff、两版本对比、缓存回源同步 | 全部用户 |
| 代码问答 | 按项目的多轮会话问答，流式回答＋引用锚点＋防幻觉降级 | 全部用户 |
| 提交通知 | 项目内路径订阅、企微／钉钉／邮件推送、站内信兜底、静默时段 | 全部用户（渠道配置为 admin） |
| 评审工作流 | 自动建评审、路由指派、行级评论、多票表态流转、超时提醒与升级 | 被指派评审人表态（查看对全部用户） |
| AI 初审 | 两种引擎产出参考意见，只写评论、无状态变更权 | 全部用户查看，admin 配置 |
| 个人访问令牌 | PAT 生成（明文一次性展示）、列表、吊销 | 全部用户 |
| MCP 接入 | 三只读工具（检索／SVN 历史／项目清单），PAT 鉴权 | 全部用户 |
| 定制台账 | 条目维护、修订关联、CSV／文件夹批量导入、文档上传（平台托管） | 管理员／项目管理员／录入员 |

## 3 运行环境

### 3.1 服务端

| 项目 | 要求 | 依据 |
|---|---|---|
| 操作系统 | Linux（容器路径按 Linux 镜像构建） | `ops/Dockerfile.node` |
| Node.js | ≥ 22.5（容器镜像 node:22-alpine） | `package.json` engines |
| pnpm | 9.15.0（packageManager 锁定，`corepack enable` 启用） | `package.json` |
| Docker／Compose | 能运行 compose v2（全栈部署路径需要） | `ops/docker-compose.yml` |
| PostgreSQL | 15（compose 镜像 `postgres:15`） | `ops/docker-compose.yml` |
| Redis | compose 镜像 `redis:latest` | `ops/docker-compose.yml` |
| svn 客户端 | 平台直接调用 `svn` 命令行；容器内已装 subversion，本地开发需自行保证在 PATH | `packages/svn-client/src/client.ts` |
| codegraph CLI | 索引必需；容器内已全局安装，本地开发需在 PATH | `ops/Dockerfile.node` |
| nginx | web 容器镜像 `nginx:alpine` | `ops/Dockerfile.web` |

### 3.2 客户端

现代桌面浏览器（Chrome／Edge／Firefox 近期版本即可）；问答页与评审页使用流式渲染与分页表格，无额外插件要求。

## 4 安装与部署

部署前先准备 `.env`：`cp ops/.env.example .env`，至少填 `KB_MASTER_KEY`（32 字节 base64，生成命令见 deploy.md「密钥与引导」节）、`KB_SESSION_SECRET`、`KB_ADMIN_USER`／`KB_ADMIN_PASSWORD`。完整变量表以 [`deploy.md`](./deploy.md) 为权威，本节只列步骤。

### 4.1 路径 A：本地开发环境

```bash
corepack enable --install-directory ~/.local/bin   # 启用锁定的 pnpm 9.15.0
pnpm install                                       # 安装依赖
pnpm dev:pg                                        # 仅启动 postgres + redis 两个容器
pnpm migrate                                       # 执行数据库迁移（TypeORM migration:run）
pnpm dev:api                                       # 启动 api（NestJS，端口默认 3000，KB_API_PORT 可改）
pnpm dev:worker                                    # 启动 worker（BullMQ 消费者，无监听端口）
pnpm dev:web                                       # 启动 web 前端（Vite，端口 5173）
```

注意两点：

1. api 监听端口取 `KB_API_PORT`（未设为 3000，见 `packages/shared/src/config.ts`）；web 开发服务器把 `/api` 代理到 `KB_API_PORT`（未设指向 3100，见 `apps/web/vite.config.ts`）。两者必须一致，否则登录页会报网络错误。
2. `pnpm dev:pg` 只拉起数据库与队列两个基础容器，业务进程全在宿主运行；首次启动前必须先 `pnpm migrate` 建表。

### 4.2 路径 B：全栈容器部署

```bash
docker compose --env-file .env -f ops/docker-compose.yml --profile full up -d --build
```

该命令启动六个服务：postgres、redis、api、worker、mcp、web。web（nginx :8080）反代 `/api` 到容器内 api（恒 3000），并把构建好的前端静态文件一并伺服。首次部署后进入 web：`http://<主机>:8080`。

### 4.3 部署后冒烟验证

```bash
API_URL=http://127.0.0.1:<api端口> pnpm smoke
```

冒烟脚本断言两件事：api `/health` 返回 pg 与 redis 均 `up`；Redis 中 `svn-sync` 队列已有 worker 连接。全部通过输出 `[smoke] PASS`。

## 5 初始化与登录

### 5.1 首个管理员的产生

首个管理员**不是界面注册的**，由 api 进程启动时的种子逻辑产生（`apps/api/src/bootstrap/seed.ts`）：当 `users` 表为空且环境变量 `KB_ADMIN_USER`／`KB_ADMIN_PASSWORD` 已配置时，自动插入一个 `role=admin` 的账号（密码按 bcrypt 哈希落库），同时在 `products` 表初始化四个产品位（surveillance、router、industrial-pc、mcu）。种子是幂等的：表非空时跳过。

若 `users` 表为空而这两个变量未配置，api **启动直接失败**并提示「无法引导首个管理员」——这是部署期最常见的拒启原因之一，补齐变量重启即可。

### 5.2 登录平台

1. 打开平台地址：本地开发 `http://127.0.0.1:5173`；容器部署 `http://<主机>:8080`。
2. 未登录会自动跳到登录页（路由 `/login`，标题「产品代码知识库」）。
3. 输入用户名与密码，点「登录」按钮（或密码框内回车）。
4. 预期结果：进入项目列表页（`/`）；顶部导航显示：项目、检索、问答、评审、订阅设置、个人设置、通知（带未读角标）；admin 另见「产品管理」。
5. 登录失败统一提示「用户名或密码错误」，不区分账号不存在与密码错误。

### 5.3 关于账号管理（如实说明）

当前版本**没有**修改密码与新增用户的界面和接口（api 的用户面仅有管理员用户检索 `GET /admin/users`）。首个管理员由 5.1 节种子产生；其余账号目前需要数据库管理员直接写库（`users` 表，`password_hash` 列存 bcrypt 哈希，cost 12）。

## 6 功能操作说明

以下各节统一按「前置条件 → 操作步骤 → 预期结果 → 注意事项」编写。

### 6.1 产品管理与项目接入（admin）

**前置条件**：以 admin 登录。

**操作步骤**：

1. 顶部导航点「产品管理」（`/products`）。
2. （可选）新增产品：底部表单填 slug（小写 kebab-case）与名称，点「新增产品」。
3. 在产品行点「建项目」，弹出「新建项目」对话框。
4. 填写：项目 slug（小写 kebab-case）、项目名称、SVN 地址（`https://…`）；凭据区留空即匿名只读，按服务器要求组合填写：
   - **Basic 鉴权**：用户名／密码（必须成对提供）；
   - **自签／私有 CA**：粘贴 CA 证书链 PEM（≤100KB）——服务器证书不受公开 CA 信任时必填；
   - **mTLS（服务器还要求客户端证书，如 four-faith 内网 SVN）**：选择客户端证书 `.p12`／`.pfx` 文件（前端读成 base64 上传，≤100KB）＋ 证书密码（无密码的 p12 可留空）。三件套按需组合，可以只配 Basic、只配 CA、或 Basic＋CA＋客户端证书全配。
5. 点「创建」。回到项目列表页（`/`），在该项目行点「导入」（首次）或「同步」（增量），均返回入队提示。
6. 点「详情」进入项目详情页（`/projects/<id>`）：可见 SVN 地址、工作目录、revision、凭据掩码与同步历史时间线；admin 另有「同步」「重建索引」按钮。

**预期结果**：项目列表页按产品分组展示各项目，SVN 状态与索引状态徽标随任务推进变化（页每 5 秒自动刷新）；导入完成后 revision 列出现数值，索引状态变为健康。

**注意事项**：SVN 凭据加密存储、界面上只回掩码（列表/详情按「已配置 <用户名掩码> · CA证书 · mTLS」回显已配了哪几件）；轮询间隔、静默时段、自动评审、AI 引擎等项目级配置走 `PATCH /admin/projects/:id`，详见 [`deploy.md`](./deploy.md) 变量表与各专题文档；索引失败不阻断 SVN 数据入库（`index_status=error` 可单独重建索引）。

**停用/恢复项目**：项目详情 → 管理卡「维护状态」→「停用」（可填停用原因）。停用后：列表页该项目归入「已停用（N）」折叠组（默认收起），详情页顶部出现黄色横幅；轮询/同步/hook 唤醒停止；导入、同步、重建索引返回 409。恢复后一个对账周期（默认 10 秒）内自动恢复轮询。

### 6.2 代码检索

**前置条件**：至少一个项目索引状态健康。

**操作步骤**：

1. 顶部导航点「检索」（`/search`）。
2. 左侧下拉选择项目。
3. 在页签「符号」与「全文」之间选择方式（默认符号）。
4. 输入框填符号名或关键字，点「检索」或回车。
5. 结果行上点「调用者」／「被调用」展开该符号的上下游引用。

**预期结果**：每条命中显示类型标签、名称与 `文件:行`；点名称跳到浏览页对应行；展开的引用列表同样可点跳转。

**注意事项**：中文全文检索只能**按标点切段的整段精确匹配**（如注释里以逗号隔开的完整一句），段内子串不命中——中文场景优先用符号检索；结果条数上限 50。深度用法见 [`user-guide-search-browse.md`](./user-guide-search-browse.md)。

### 6.3 代码浏览

**前置条件**：项目已同步（浏览的是工作副本现状）。

**操作步骤**：

1. 从检索结果点定位链接进入，或在浏览器直接访问 `/browse/<产品slug>/<项目slug>/<路径>`。
2. 左侧目录树逐层点开（懒加载），顶部过滤框可按名称过滤**已加载**节点。
3. 点文件名，右侧打开带行号与语法高亮的源码。

**预期结果**：地址形如 `/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513` 的链接会自动滚动到第 513 行并高亮——该 URL 可直接复制分享。

**注意事项**：文件大于 1MB 拒绝预览（413）；二进制文件（首 8KB 含 NUL 字节）拒绝预览（415）；路径越界返回 403。这类文件请用 SVN 客户端查看。

### 6.4 提交历史与 diff

**前置条件**：项目已同步过至少一次。

**操作步骤**：

1. 浏览器访问 `/history/<产品slug>/<项目slug>`（该页无导航入口，直接输 URL 或用分享链接）。
2. 顶部过滤栏填作者、日期区间或提交说明关键字，点「查询」。
3. 行右侧点「查看 diff」进入该 revision 的 **diff 详情页**（`/diff/<产品slug>/<项目slug>?rev=<revision>`）：左侧文件树列出改动文件，点文件行在右侧查看该文件的新旧并排差异；「返回」回到历史页时保留原过滤条件。
4. 需要区间对比时，在「对比」区填两个 revision（起始→结束），点「对比」，同样进入 diff 详情页查看区间累积差异。
5. **单文件历史**：在浏览页打开某文件后点右上「History」按钮，跳到历史页并只显示该文件的提交（地址带 `?path=<项目相对路径>`，列表顶部路径标签可点 × 清除，回到全项目历史）。
6. **加入评审**：整工程历史模式下，行右侧的评审按钮两态——该 revision 尚无评审时为「加入评审」（点击把这笔提交挂进评审流程，稍候评审建好后按钮变为「查看评审」）；已有评审时为「查看评审」链接，直达评审详情页。项目是否开启自动评审不影响手动加入；单文件历史模式不提供该按钮。

**预期结果**：列表按 revision 倒序分页（每页 50 条）；diff 详情页新增／删除行着色区分；diff 数据按需落库，首次打开某修订若尚未拉取，页面显示「正在从 SVN 拉取 diff」并自动轮询（通常几秒到几十秒）。

**注意事项**：列表顶部的「数据截止于 …」表示缓存新鲜度；出现「正在回源同步」提示条时页面每 5 秒自动刷新直至追上。SVN 不可达时**列表照常**，diff 详情页显示拉取失败原因与「重试」入口（失败行带冷却窗，窗口外自动重试）。评审语义见 [`review-workflow-guide.md`](./review-workflow-guide.md)；详见 [`user-guide-search-browse.md`](./user-guide-search-browse.md)。

### 6.5 代码问答

**前置条件**：项目索引健康；管理员已配置 LLM 端点（否则问答走降级，见注意事项）。

**操作步骤**：

1. 顶部导航点「问答」（`/qa`）。
2. 左上角下拉选择项目（切换项目即切换检索范围与会话列表）。
3. 在底部输入框输入问题，Enter 发送（Shift＋Enter 换行）；首次提问若未选会话会自动新建。
4. 会话列表中点会话标题继续历史对话；点会话右侧「删除」并确认后删除该会话。

**预期结果**：回答流式渲染；引用到的符号渲染为可点链接（形如 `/browse/…#L行号`）；逐字重复的上一问直接回放并标注「缓存回放」。

**注意事项**：提问尽量用代码里的英文标识符；出现黄色「模型暂不可用」横幅表示本轮降级为纯检索结果（正常降级）；回答「未在知识库中找到」是正常应答而非故障；超并发会收到 429。会话与缓存语义详见 [`qa-guide.md`](./qa-guide.md)。

### 6.6 提交通知订阅与通知中心

**前置条件**：订阅为用户自服务；要收到推送还需管理员配置项目渠道（仅 API，见 [`notify-channels-setup.md`](./notify-channels-setup.md)）。

**操作步骤（订阅）**：

1. 顶部导航点「订阅设置」（`/settings/subscriptions`）。
2. 「新增订阅」卡片：选项目、填路径 pattern（留空＝整个项目，例 `app/video/**`），点「添加」。
3. 「投递地址」卡片：填写邮箱地址并点「保存」；可随时「清除」（企微/钉钉渠道暂屏蔽，页面只提供邮箱输入，后端实现保留）。
4. 「我的订阅」表中可删除已有订阅。

**操作步骤（通知中心）**：

1. 顶部导航点「通知」（`/notifications`）。
2. 开关「只看未读」过滤；单条点「标记已读」，或右上「全部已读」；点通知本身会跳转其链接并顺带标已读。

**预期结果**：新提交按同步批次聚合为一条通知；未读条目左侧蓝条，告警级红条；导航「通知」上的角标为未读数。

**注意事项**：pattern 支持 `*`（不跨目录）与 `**`（跨目录），不支持花括号与方括号，一律按**项目相对**路径写；站内信永远写入（即使静默期或渠道全失败），推送失败不影响站内信。静默时段等深度配置见 [`notify-channels-setup.md`](./notify-channels-setup.md)。

### 6.7 评审工作流

**前置条件**：管理员已开启项目 `autoReview` 并配置评审路由或默认评审人——在项目详情页「自动评审」卡片（开关＋评审/升级时限）与「评审人设置」卡片（默认名单＋路由规则）维护即可，REST 形态为 `PATCH /admin/projects/:id` 与 `PUT /admin/projects/:id/review-routes`（卡片与 REST 等效，同一后端），见 [`review-workflow-guide.md`](./review-workflow-guide.md)。

**操作步骤（评审人）**：

1. 顶部导航点「评审」（`/reviews`），打开「待我评审」开关可只看指派给自己的。
2. 点行或「查看」进入评审详情（`/reviews/<id>`）。
3. 查看变更文件、影响面与变更内容（diff）。
4. 状态为「待评审」时直接点「通过」或「驳回」表态即可——首位评审人的表态会自动把评审推进到「评审中」，没有单独的「开始评审」动作；全员通过或任一驳回即完成终审。
5. 写意见：在「意见」区的小表单里选文件、填行号与正文提交行级评论；已有锚点行上也可点「在这一行写评论」就地输入。

**预期结果**：状态按 pending → reviewing → approved／rejected 流转；终态后系统自动通知提交人（站内信标题形如「评审通过：<项目> r<revision>」）。

**注意事项**：只有被指派评审人能表态流转（admin 非指派同样 403，无一票定稿权；其他人 403）；已表态过再投收到「已表态过，不可重复表态」（409）；已终态再流转收到「状态不允许该流转」（409）；评审页「变更文件」与评论锚点均按项目相对路径展示与匹配（非仓库根锚定）；详情页的变更文件、影响面、评论对任何已登录用户可见可写。

### 6.8 AI 评审查看

**前置条件**：管理员已开启 AI 初审并配置引擎（项目详情「AI 初审」卡片，或 `PATCH /admin/projects/:id`——两者等效，见 [`ai-engine-setup.md`](./ai-engine-setup.md)）。

**操作步骤**：

1. 在评审列表页看「AI 状态」列：待初判／初判中／已初判／部分完成／不可用／失败。
2. 进入评审详情页，「意见」区中 AI 意见默认折叠为摘要条（显示条数与严重／警告／建议计数，保留「AI 生成仅供参考」警示），点击「展开」可查看带「AI 生成（引擎名）」标注的评论并按等级过滤；人工「评审建议」紧随其后。每条 AI 意见可「采纳」（打开合并编辑框：上方只读框引用 AI 原文不可修改，下方输入可选采纳评论，提交后生成含引用的本人评论，评审建议中分区展示且编辑时 AI 引用只读）或「忽略」；变更文件 diff 中展开的行内 AI 意见同样提供「采纳」入口。

**预期结果**：`ai_state=done` 且无意见表示「AI 看过了、没问题」；`unavailable` 表示「没看成」（未配引擎、引擎故障或失败）——两者是不同含义。

**注意事项**：AI **只写评论、无状态变更权**，评审照常人工流转；AI 意见仅供参考。两种引擎在大提交上都可能降级（`unavailable`），这是 fail-safe 设计而非故障。详见 [`ai-engine-setup.md`](./ai-engine-setup.md) 与 [`review-workflow-guide.md`](./review-workflow-guide.md) 第七节。

### 6.9 个人访问令牌（PAT）

**前置条件**：已登录（任何角色）。

**操作步骤**：

1. 顶部导航点「个人设置」（`/settings`）。
2. 点「生成令牌」，在弹出框输入名称（如「本机 CLI」）并确认。
3. 「令牌已生成」弹窗中点「复制」保存明文，随后点「我已保存，关闭」。
4. 列表中可见每枚令牌的前缀、最近使用时间；点「吊销」并确认可随时作废。

**预期结果**：令牌形态 `kbp_` 开头共 47 字符；明文**仅弹窗这一次展示**，关闭后任何界面不再出现；吊销即时生效，用该令牌的请求立刻 401。

**注意事项**：明文丢失只能吊销后重新生成（库里只存哈希，无人能找回）；PAT 只用于 MCP 接入，不能调用管理端点。安全设计详见 [`pat-management.md`](./pat-management.md)。

### 6.10 MCP 客户端接入（Claude Code）

**前置条件**：MCP 服务可达（容器部署默认宿主端口 3100，本地开发建议 3110）；已按 6.9 生成 PAT。

**操作步骤**：

1. 在装了 claude CLI 的机器上执行（端口与 token 按实际替换）：

```bash
claude mcp add -t http kb http://127.0.0.1:3110/mcp -H "Authorization: Bearer kbp_你的令牌"
```

2. 验证连接：

```bash
claude mcp list
```

3. 预期输出含 `kb: … (HTTP) - ✔ Connected`。此后即可在会话中使用三只读工具：`kb_explore`（符号／全文／调用链／影响面）、`kb_svn_history`（提交历史与 diff）、`kb_projects`（项目清单）。
4. 换 token 或不再使用时：`claude mcp remove kb`。

**注意事项**：PAT 失效统一回 `401 {"error":"invalid_token"}`；调用限流默认 30 次／分钟（突发 10），超限 429；`kb_svn_history` 的 log 直读同步缓存、不补队，输出附 `asOf` 提示数据截止时刻。完整契约与 curl 直发示例见 [`mcp-access-setup.md`](./mcp-access-setup.md)。

### 6.11 定制台账与文档上传

**入口**：项目详情页右栏「定制台账」卡，或直接访问 `/projects/:id/customizations`（管理员、项目管理员）。专职录入员使用 `/customization-entry`，只能查看和编辑自己创建的条目。

**维护条目**：

1. 新建/编辑：填定制号、型号（可多项）、定制日期；摘要、类别、客户、状态、发布记录可后补。三元组「定制号 + 型号 + 定制日期」唯一，重复会被 409 拒绝。
2. 关联修订：详情卡点「从提交历史选择」，按关键词/作者检索、分页多选后批量挂载；未同步的修订号会被拒绝（等同步后重试）。
3. CSV 导入：下载模板（含 BOM 与 12 列表头），填好后在「CSV 导入」弹窗上传。已存在条目整行跳过，绝不覆盖；编码支持 UTF-8/GBK，日期支持 `YYYY-MM-DD`、`YYYY/M/D`、`YYYYMMDD`。

**文件夹批量导入（建档 + 挂文档一次完成）**：

1. 按模板整理本地文件夹：根目录 `backlog.csv`（先建档），其余文件按 `定制号/型号/定制日期/` 三级目录放置；日期目录下可再嵌子目录。
2. 点台账工具栏「文件夹导入」选择该文件夹。系统先在浏览器本地列出**待传清单**（路径/归属条目/大小/批次），层级不对、日期非法或后缀不支持的文件标红。
3. 核对后提交。大文件夹会自动按累计 ≤40MB 分批上传并显示整体进度与当前批序号，无需手动分批；上传期间按钮禁用。
4. 完成后同一张清单表就地显示每个文件的成功/跳过/失败与中文原因。某批失败时已完成批次的文件已落库，界面会提示已完成几批，避免重复提交。

**文档上传限制**：单文件 ≤50MB、每条目 ≤20 个；默认支持 30 种后缀（办公文档、归档、图片、音视频、固件 bin），另有魔数校验防改后缀。若需额外类型：

- 单次导入：在包根放 `filetypes.txt`，逗号或换行写追加后缀（`#` 开头为注释，如 `crt,key,pem`）；只对本次导入生效。
- 全局放宽：管理员设置 `KB_DOC_EXT_WHITELIST`（逗号分隔）并重启 api，详见 [`deploy.md`](./deploy.md)。

**注意事项**：重复提交幂等（条目/同名文件跳过，不覆盖）；不同子目录下的同名文件可共存，展示名保留子路径、下载只取末段；仓库路径/外链文档形态已于 2026-10-28 移除，现仅平台上传件。完整规则见 [`customization-ledger.md`](./customization-ledger.md)。

## 7 日常维护

### 7.1 同步与索引

- 平台侧：项目列表页「同步」「导入」「重建索引」按钮，或 `POST /admin/projects/:id/sync｜import｜reindex`；同步队列为 `svn-sync`，同项目单飞行、失败自动重试 3 次。
- 索引同步：常规 SVN 变更只给项目打 `index_dirty` 标记，不在同步链路执行 codegraph；每日凌晨 2 点（`Asia/Shanghai`）由独立 `index-sync` 队列仅对有变更且启用、健康、无在途 codegraph 的任务做 `codegraph sync`（超时默认 4 小时，可用 `KB_INDEX_SYNC_TIMEOUT_MS` 调整）；首次导入与管理员「重建索引」仍立即执行，不打断正在运行的旧 codegraph 任务。全量构建/重建的 `codegraph` 超时默认 4 小时（`KB_INDEX_BUILD_TIMEOUT_MS` 可调），失败审计会保留最后阶段输出；worker 容器启用了进程回收（`init: true`），避免超时后僵尸进程与锁残留。
- 宿主侧（仓库管理员手工维护工作副本时，根 README 口径）：目录内 `svn update --trust-server-cert-failures unknown-ca` 增量更新；中断锁死后先 `svn cleanup`；结构或 exclude 变更后 `codegraph index --force <项目目录>` 整体重建，仅代码变更用 `codegraph sync <项目目录>`。

### 7.2 同步事件排查

所有同步、索引、凭据、通知、评审、AI 动作都记入 `sync_events` 审计表（不落明文凭据）。排查入口：项目详情页的「同步历史」时间线（admin 可见），或 `GET /admin/projects/<id>/events`。项目行 `status=error` 时「失败原因」列给出摘要。

### 7.3 问答缓存

`qa_cache` 按保留天数自动清理：默认 30 天（`KB_QA_CACHE_TTL_DAYS`），由 api 进程周期删除过期行，无需人工清理；降级答案不进缓存。代码版本前进后旧缓存自然失效。

### 7.4 日志

api／worker／mcp 均输出到**标准输出**（未配置文件日志）。容器部署用 `docker compose --env-file .env -f ops/docker-compose.yml logs -f api`（或 worker／mcp／web）查看；本地开发直接看各终端窗口。

### 7.5 数据备份

```bash
docker compose --env-file .env -f ops/docker-compose.yml exec postgres pg_dump -U kb kb > backup.sql
```

`products/` 数据区由 SVN 管理、不在备份范围（平台只读原则）。

## 8 常见故障与处理

| 现象 | 原因 | 处理 |
|---|---|---|
| api 启动失败：提示无法引导首个管理员 | `users` 表为空且未配 `KB_ADMIN_USER`／`KB_ADMIN_PASSWORD` | 补齐两变量重启（仅首次需要） |
| api／worker 启动即拒 | `KB_MASTER_KEY` 缺失且库中已有密文 | 恢复原主密钥；确实换钥须先清空全部凭据（见 deploy.md「密钥与引导」） |
| 历史／评审页 diff 报「SVN 不可达（503）」 | SVN 服务器或网络不可达 | 列表与站内数据不受影响；恢复网络后点重试 |
| 问答返回 429 | 全局并发超上限（默认 4，单用户恒 1） | 稍等上一轮流结束再问；要扩容改 `KB_QA_MAX_CONCURRENT` |
| MCP 调用返回 429 | 按用户令牌桶限流（默认 30 次／分钟） | 降低调用频率；计数进程内、重启清零 |
| MCP 一律 401 invalid_token | token 缺失、打错或已吊销（三者同文案） | 重新生成 PAT 并 `claude mcp remove kb` 后重加 |
| PAT 明文丢了想再看 | 明文仅生成时展示一次，库里只有哈希 | 吊销旧令牌、生成新的 |
| 中文全文检索查不到确定存在的句子 | 中文按标点切段整段匹配，段内子串不命中 | 换整段（含标点边界）或改用符号检索 |
| MCP／历史看不到最新提交 | log 直读 commits 缓存、不补队，数据滞后 | 看 `asOf` 提示；等同步任务追上或手动触发同步 |
| 浏览页提示文件过大／二进制 | 大于 1MB（413）或二进制嗅探命中（415） | 预期限制，用 SVN 客户端查看该文件 |
| 改了新 `KB_*` 变量但容器行为不变 | compose 是显式白名单、无 env_file | 把变量追加进 `ops/docker-compose.yml` 对应段并重建 |
| 建了提交但没出现评审 | 项目未开 `autoReview`，或该 revision 已有评审（唯一约束） | 查 `sync_events` 有无 `auto_review_disabled`；确认开关 |
| 路由规则配了却指派给默认评审人 | pattern 带了仓库根前缀（应按项目相对写） | 改成 `app/video/**` 这类项目相对 pattern，静默回落即消失 |
| 通知审计 `pushed=0` 以为没人收到 | 静默期 `info` 级跳过推送，但站内信已写入 | 看 `quiet` 字段区分；告警级不受静默限制 |
| 登录一直「用户名或密码错误」 | 统一 401 文案，不区分账号与密码错误 | 核对种子变量配置的账号；密码无法找回只能重置库中哈希 |

## 9 附录

### 9.1 端口速查表

| 端口 | 服务 | 说明 |
|---|---|---|
| 5173 | web（本地开发） | Vite dev server，`/api` 代理到 api |
| 8080 | web（容器） | nginx 反代＋静态前端，`KB_WEB_PORT` 可改 |
| 3000 | api | 本地默认 3000（`KB_API_PORT` 可改）；容器内恒 3000 |
| 3100 | mcp | 容器内恒 3100，宿主映射由 `KB_MCP_PORT` 插值；本地直跑建议 3110 |
| 5432 | postgres | `KB_PG_PORT` 可改（本地避让宿主常用 5433） |
| 6379 | redis | `KB_REDIS_PORT` 可改 |

### 9.2 常用命令速查

```bash
pnpm dev:pg        # 起 postgres + redis
pnpm migrate       # 数据库迁移
pnpm dev:api       # 起 api
pnpm dev:worker    # 起 worker
pnpm dev:web       # 起 web 前端（5173）
pnpm dev:mcp       # 起 mcp（本地开发）
pnpm build         # 全量构建
pnpm test:unit     # 单元测试
KB_IT=1 pnpm test:int   # 集成测试（需真实 PG + Redis）
API_URL=http://127.0.0.1:3000 pnpm smoke   # 冒烟验证
```

### 9.3 文档索引

| 文档 | 内容 |
|---|---|
| [`user-guide.md`](./user-guide.md) | 平台功能总览与文档地图（快速上手入口） |
| [`architecture.md`](./architecture.md) | 平台总体架构、数据流与设计决策溯源 |
| [`deploy.md`](./deploy.md) | 部署手册：拓扑、密钥、完整环境变量表、回归基线（变量权威） |
| [`user-guide-search-browse.md`](./user-guide-search-browse.md) | 检索／浏览／历史三件套用户指南 |
| [`customization-ledger.md`](./customization-ledger.md) | 定制台账：条目/修订/CSV 与文件夹导入、上传件与白名单 |
| [`qa-guide.md`](./qa-guide.md) | 代码问答使用指南与 `KB_QA_*` 配置 |
| [`mcp-access-setup.md`](./mcp-access-setup.md) | MCP 接入配置与三工具契约 |
| [`pat-management.md`](./pat-management.md) | 访问令牌管理与安全设计 |
| [`notify-channels-setup.md`](./notify-channels-setup.md) | 企微／钉钉／邮件渠道配置、静默时段、凭据轮换 |
| [`review-workflow-guide.md`](./review-workflow-guide.md) | 评审链路、状态机、pattern 语义、超时与回流 |
| [`ai-engine-setup.md`](./ai-engine-setup.md) | AI 两引擎配置、预算、健康探测与已知限制 |
| [`e2e-search-browse.md`](./e2e-search-browse.md) | 检索浏览链路 E2E 实测记录 |
| [`e2e-fgv100.md`](./e2e-fgv100.md) | FGV100 首项目导入实测记录 |
| [`e2e-commit-notify-review.md`](./e2e-commit-notify-review.md) | 提交—通知—评审链路 E2E 实测记录 |
| [`e2e-error-injection.md`](./e2e-error-injection.md) | 故障注入实测记录 |
| [`e2e-ai-qa-and-mcp.md`](./e2e-ai-qa-and-mcp.md) | 问答与 MCP 链路 E2E 实测记录 |
