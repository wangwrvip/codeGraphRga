# 知识库平台使用总览（功能地图）

本文档是知识库平台的**总入口**：先说清平台有什么、从哪里开始，再把每个功能用几行速览一遍，细节交给各专题文档（全量索引见文末第五节）。读者为平台的**最终用户与管理员**；部署与运维细节不在本文展开，见 [`deploy.md`](./deploy.md)。

平台账号分两种角色：**普通用户**与**管理员**（admin）。登录入口 `/login`，登录后从顶部导航进入各页面；所有面向源码的功能都是**只读**的，不会改动 SVN 工作副本。

---

## 一、平台是什么

知识库平台把团队分散在各 SVN 仓库里的产品代码变成**可检索、可浏览、可提问**的知识库：自动同步 SVN 提交、建立代码索引，在此之上提供检索/浏览/历史三件套、AI 代码问答、提交通知、评审工作流与 AI 初审，并经 MCP 协议把这些检索能力接入 Claude Code 等客户端。

| 功能 | 入口 | 适用角色 | 详见 |
|---|---|---|---|
| 检索 / 浏览 / SVN 历史 | 顶部导航「检索」`/search`；浏览 `/browse/…`；历史 `/history/…` | 所有登录用户 | [`user-guide-search-browse.md`](./user-guide-search-browse.md) |
| 代码问答 | 顶部导航「问答」`/qa` | 所有登录用户 | [`qa-guide.md`](./qa-guide.md) |
| 提交通知 / 订阅 | 「订阅设置」`/settings/subscriptions`；「通知」`/notifications` | 用户配订阅；管理员配渠道 | [`notify-channels-setup.md`](./notify-channels-setup.md) |
| 评审工作流 | 「评审」`/reviews` 与 `/reviews/:id` | 任何人可看可评论；指派人/admin 流转 | [`review-workflow-guide.md`](./review-workflow-guide.md) |
| AI 评审初审 | 评审详情页（AI 评论与 ai_state 标注） | 管理员配引擎；人人可读意见 | [`ai-engine-setup.md`](./ai-engine-setup.md) |
| PAT 与 MCP 接入 | 「个人设置」`/settings` + MCP 客户端 | 所有登录用户 | [`pat-management.md`](./pat-management.md) / [`mcp-access-setup.md`](./mcp-access-setup.md) |
| 产品 / 项目 / 同步管理 | 「项目」`/`；「产品管理」`/products`（仅 admin）；`/projects/:id` | 管理员 | [`deploy.md`](./deploy.md) |

---

## 二、快速开始

### 管理员：从零搭起一套

1. **部署**：按 [`deploy.md`](./deploy.md) 完成 dev 或 docker compose 全栈部署（密钥、端口、环境变量白名单都在该文档）。首次启动时，若用户表为空会按 `KB_ADMIN_USER`/`KB_ADMIN_PASSWORD` 自动创建首个管理员，并预置四个产品位。
2. **登录**：浏览器打开 web（dev 默认 `:5173`，compose 全栈默认 `:8080`），用首个管理员账号在 `/login` 登录。
3. **接入第一个 SVN 项目**：顶部导航「产品管理」→「新增产品」→ 在对应产品行点「建项目」，填项目 slug、名称、SVN 地址与凭据（用户名/密码，证书 PEM 可选）。
4. **触发导入**：回到「项目」页，在该项目行点「导入」——首次会检出工作副本（已有健康工作副本与索引则直接接管）并建立代码索引。行内状态徽标显示 SVN/索引进度，失败原因直接列在表里；详情页 `/projects/:id` 有完整同步事件时间线与「同步」「重建索引」按钮。
5. **开始使用**：检索、浏览、问答随即可用；按需再配订阅通知、自动评审与 AI 初审（见第三节速览）。

### 普通用户：登录即用

1. 向管理员索取账号，在 `/login` 登录；
2. 在「项目」页确认目标项目已同步就绪（状态徽标与最新 revision）；
3. 到「检索」页选项目查代码，点结果里的定位链接直接跳到浏览页对应行；
4. 需要背景知识时用「问答」提问；想跟进提交就到「订阅设置」配订阅与个人投递地址；
5. 要把知识库接进 Claude Code，在「个人设置」生成 PAT（见 3.6）。

---

## 三、功能速览

### 3.1 检索 / 浏览 / SVN 历史

- 入口：顶部导航「检索」（`/search`）；浏览页 `/browse/<产品>/<项目>/<路径>#L<行号>`；历史页 `/history/<产品>/<项目>`。
- 检索分**符号检索**（按函数/类名查定义位置）与**全文检索**（搜注释与字符串字面量）；符号结果可展开「调用者/被调用」做上下游追踪。
- 每条结果是 `文件:行` 的**定位链接**；浏览页有目录树、语法高亮，`#L行号` 链接可直接复制分享（大于 1 MB 或二进制文件不预览）。
- 历史页按 revision 倒序展示提交，可按作者/时间段/关键字过滤、展开单提交 side-by-side diff、做两版本对比；数据来自缓存表，页面标注「数据截止」并会在滞后时自动回源同步。
- 限制一句带过：**中文全文检索只能按标点切段的整段精确匹配**（没有分词），中文场景优先用符号检索或路径定位。

详见 [`user-guide-search-browse.md`](./user-guide-search-browse.md)。

### 3.2 代码问答（`/qa`）

- 顶部导航「问答」进入；先选项目再提问，会话持久化（刷新/换机器都在），支持多轮追问（最多带 6 轮历史）。
- 回答**流式渲染**；文中提到的符号渲染成可点的引用链接（即浏览页定位链接）——点开链接看到的，才是 AI 真正「看过」的证据。
- 防幻觉三闸：AI 只基于检索回的材料作答；声称的符号逐句做**引用锚点校验**，对不上的整句剥离并提示；检索一无所获时直接答「未找到」而不编造。
- 「缓存回放」徽标＝逐字重复的问题命中缓存原样回放；黄色横幅「模型暂不可用」＝LLM 失败降级为纯检索结果——两者都是正常态，不是故障。
- 提问技巧：用代码里的英文标识符（符号名/函数名）提问，命中率远高于纯中文描述。
- 并发限制：全局同时 4 个问答、单用户同时 1 个，超限返回 429，稍后重试即可。

详见 [`qa-guide.md`](./qa-guide.md)。

### 3.3 提交通知 / 订阅

- 平台按项目轮询 SVN 新提交（间隔可项目级配置，也支持 hook 唤醒），**按同步批次聚合成一条通知**推给订阅者。
- 订阅入口「订阅设置」：选项目 + 路径 pattern。**pattern 按项目相对路径写**（如 `app/video/**`，不要带 `trunk/` 等仓库根前缀）；留空＝订阅整个项目；`*` 不跨目录、`**` 跨目录，不支持 `{}` 与 `[]`。
- 同一页面配个人投递地址（企微 userid / 钉钉手机号 / 邮箱）；渠道本身（企微/钉钉/邮件凭据）由管理员经 admin REST 配置，**目前没有管理端 UI**。
- 管理员可配项目级静默时段：`info` 级通知静默期只落站内信，`alert` 级告警不受限；渠道投递失败自动重试并降级站内信——**站内信永远写入且先于推送**。
- 通知入口「通知」（`/notifications`）：未读角标、逐条已读/全部已读。

详见 [`notify-channels-setup.md`](./notify-channels-setup.md)。

### 3.4 评审工作流

- 项目开启 `autoReview`（admin REST）后，每笔新提交**自动建评审**——一次提交最多一笔（数据库唯一约束保证），并按路由规则指派评审人；路由不命中时回落项目默认评审人。
- 路由规则按 pattern 指派（与订阅同一套匹配语义，同样按项目相对路径写），配置走 `PUT /admin/projects/:id/review-routes`，**没有管理端 UI**。
- 状态机 `pending → reviewing → approved | rejected`；**流转仅被指派评审人与 admin 可操作**；任何登录用户都能看评审、写评论（支持「文件 + 行号」的行级评论）。
- 超时自动提醒被指派人（默认 24 小时），再超时**升级**给全部 admin（alert 级）；超时只催办、不自动改状态。
- 定稿后结果通知提交人：SVN 用户名与平台账号**大小写敏感**精确匹配，映射不到时给全部 admin 写站内信兜底。

详见 [`review-workflow-guide.md`](./review-workflow-guide.md)。

### 3.5 AI 评审初审

- 项目级开关 + 引擎选择（admin REST）：`llm-rag` 为**默认引擎**（内网 OpenAI 兼容端点做单轮 RAG）；`claude-headless` 可选（委托本机 claude CLI 自行查码，目前仅冒烟、不作验收依据）。
- AI 意见以**预填评论**形式挂在评审页，带引擎来源标注；**AI 只写评论、没有状态变更权**——定稿永远在人手里，AI 失败也不阻塞评审流转。
- 评审行的 `ai_state` 要会读：`done`＝跑完了（意见为空＝看过且没问题）；`unavailable`＝**没看成**（未配置/引擎故障/失败）；`pending`＝尚未开始。
- 引擎失败一律抛错降级（fail-safe，不产出错误结论）；大提交上两种引擎都可能失败——「这笔提交没有 AI 意见」是正常且常见的结果。

详见 [`ai-engine-setup.md`](./ai-engine-setup.md)。

### 3.6 PAT 与 MCP 接入

- PAT（个人访问令牌）在「个人设置」（`/settings`）生成：`kbp_` 开头共 47 字符，**明文只在生成弹窗显示一次**，库里只存哈希；吊销即时生效；用 PAT 做的事都记在你名下，且仅限 MCP 三只读工具。
- MCP 服务为独立进程（HTTP stateless，唯一入口 `POST /mcp`），提供三只读工具：`kb_explore`（符号/全文/调用链/影响面检索）、`kb_svn_history`（提交历史与 diff）、`kb_projects`（项目清单）——没有任何写类或管理类工具。
- Claude Code 一句接入（PAT 从「个人设置」生成）：

  ```bash
  claude mcp add -t http kb http://<主机>:<端口>/mcp -H "Authorization: Bearer kbp_…"
  ```

- 限流：按用户 30 次/分钟（突发 10），超限 429；`kb_svn_history` 的 log 直读平台缓存表、不回源补同步，输出附 `asOf` 提示数据新鲜度。

详见 [`pat-management.md`](./pat-management.md) 与 [`mcp-access-setup.md`](./mcp-access-setup.md)。

### 3.7 管理面（产品 / 项目 / 用户）

- 「产品管理」（`/products`，仅 admin 可见）：新增产品、建项目（SVN 地址 + 用户名/密码/证书 PEM）、停用/启用产品。
- 「项目」（`/`）：按产品分组展示各项目 SVN/索引状态、最新 revision、失败原因与凭据形态；admin 行内有「导入/同步」，详情页 `/projects/:id` 可看同步事件时间线并触发「同步」「重建索引」。
- 项目级设置（渠道凭据、评审路由、AI 引擎、静默时段、watch 间隔、hook token 等）统一走 `PATCH /admin/projects/:id` 等 admin REST——**这些配置目前都没有管理端 UI**，需带管理员会话用 HTTP 客户端操作。
- 用户面较薄：用户清单检索走 `GET /admin/users`（只回 id/用户名/角色）；除部署时自动创建的首个管理员外，**暂无注册页或建号接口**。

---

## 四、常见问题

**分享的浏览页定位链接，同事打不开？**
对方需已登录平台（未登录访问任意页面都会被带回 `/login`）且能访问该项目；链接里的 `#L行号` 打开后会自动滚动到对应行。

**PAT 明文忘了存，找得回吗？**
找不回——明文只显示一次，任何接口都不再回显。直接在「个人设置」吊销旧令牌、重新生成一枚，再给客户端换绑（`claude mcp remove kb` 后用新令牌重新 `claude mcp add`）。

**问答或 MCP 请求收到 429？**
都是并发/限流保护：问答全局同时 4 个、单用户同时 1 个；MCP 按用户 30 次/分钟（突发 10）。稍后重试即可，无需报障。

**MCP 查不到最新提交？**
`kb_svn_history` 的 log 只读平台缓存表、不回源补同步；以输出里的 `asOf` 为准判断新鲜度，或等 watch 同步追上（与历史页「数据截止」同口径）。

**中文全文检索搜不到确定存在的注释？**
中文只支持按标点切段的整段精确匹配（没有分词）。改用符号检索、按标点取整段关键词，或从目录树按路径找到文件人工查看。

**别人收到了推送，我没收到？**
依次检查：订阅 pattern 是否覆盖该提交路径（按项目相对路径写）、个人投递地址是否已填、项目渠道是否启用。静默时段内 `info` 级通知只落站内信不推送——先去「通知」中心看，站内信永远有。

**提交进来了，为什么没建评审 / AI 没意见？**
没建评审先查项目 `autoReview` 是否开启，以及该 revision 是否已有评审（一次提交最多一笔）。AI 面看 `ai_state`：`unavailable` 是「没看成」（引擎未配置或故障），`done` 且意见为空才是「看过没问题」——两者含义不同。

**通知角标数字不实时更新？**
已知限制：在通知中心标已读后，导航角标要等下一次路由跳转才刷新。

---

## 五、文档索引

本目录（`docs/kb-platform/`）全部文档：

| 文档 | 用途 |
|---|---|
| [`user-guide.md`](./user-guide.md)（本文档） | 平台功能总览与文档地图 |
| [`software-manual.md`](./software-manual.md) | 软件使用说明书：安装部署→逐功能操作步骤→维护与故障处理的完整手册 |
| [`architecture.md`](./architecture.md) | 平台总体设计：架构拓扑、数据流、数据模型与设计决策溯源 |
| [`deploy.md`](./deploy.md) | 部署手册：dev/compose 拓扑、密钥引导、环境变量白名单、回归基线 |
| [`user-guide-search-browse.md`](./user-guide-search-browse.md) | 检索/浏览/SVN 历史三件套的用户操作指南 |
| [`qa-guide.md`](./qa-guide.md) | 问答页使用指南：会话、引用锚点、降级语义与配置变量 |
| [`pat-management.md`](./pat-management.md) | PAT 的生成/列表/吊销与安全设计 |
| [`mcp-access-setup.md`](./mcp-access-setup.md) | MCP 接入配置：部署形态、鉴权、三工具契约与已知边界 |
| [`notify-channels-setup.md`](./notify-channels-setup.md) | 通知渠道（企微/钉钉/邮件）配置、加密轮换与静默时段 |
| [`review-workflow-guide.md`](./review-workflow-guide.md) | 评审流程：自动建评审、路由、状态机、超时升级与结果回流 |
| [`ai-engine-setup.md`](./ai-engine-setup.md) | AI 引擎配置与边界：两引擎对比、预算、健康探测与自动回退 |
| [`e2e-fgv100.md`](./e2e-fgv100.md) | E2E 实录：FGV100 真实项目接管式导入闭环 |
| [`e2e-search-browse.md`](./e2e-search-browse.md) | E2E 实录：检索/浏览/历史三件套 |
| [`e2e-error-injection.md`](./e2e-error-injection.md) | E2E 实录：同步失败注入 → 告警 → 恢复 |
| [`e2e-commit-notify-review.md`](./e2e-commit-notify-review.md) | E2E 实录：提交 → 通知 → 评审 → AI 初审全闭环 |
| [`e2e-ai-qa-and-mcp.md`](./e2e-ai-qa-and-mcp.md) | E2E 实录：问答与 MCP（Claude Code 实测接入） |
