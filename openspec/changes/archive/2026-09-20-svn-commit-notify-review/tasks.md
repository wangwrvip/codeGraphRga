## 1. 提交监听

- [x] 1.1 projects 扩展：last_synced_rev、轮询间隔、自动评审开关；watch 调度器（BullMQ repeatable）+ 游标推进单测
- [x] 1.2 hook webhook 端点（唤醒信号 + 幂等验证）
- [x] 1.3 watch 链路串联：svn update → 增量索引 → commits 入库（复用 change 2 管道）

## 2. 影响面

- [x] 2.1 impact 任务：变更文件+diff 行区间 → codegraph 符号映射 → getImpactRadius/affected 聚合；文件级降级；结果存 commits.impact
- [x] 2.2 影响面查询 API + 评审页展示组件（符号、调用方、定位链接）
  - **⭐ T15 必办**：`ImpactPanel.vue` 与 `fetchCommitImpact()` 在 T7 交付时**生产路径无调用方**（组件已交付但无人用不会以任何测试失败的形式出现）。T15 必须在评审详情页**挂载 `ImpactPanel` 并接 `fetchCommitImpact`**，且**用测试确认它真被渲染**（而非仅人眼冒烟）。
    - **T15 收口后的实际口径（审查 Important 1，须写入 T21/T22 已知限制）**：详情页**已挂载** `ImpactPanel` 并**已接** `fetchCommitImpact(projectId, revision)`；但「真被渲染」这一层是**接线断言 + `vue-tsc`**，**无渲染级验证**——本仓没有组件测试基建（`vitest.config.ts` 是 `environment: 'node'`、无 jsdom/@vue/test-utils），`build-script.spec.ts` 已写明「构建期 `vue-tsc` 是组件模板与 props 类型唯一的自动化防线」。T15 期间实现者曾自建一套 SFC 编译 + SSR 挂载框架（`@vue/compiler-sfc` + `@swc/core` + `@vue/server-renderer`），协调者**裁定删除**（详见检查点）：它撞本仓已写明的「.vue 不做单测」决定、需新增 3–4 个 devDependency（`@vue/server-renderer` 在 pnpm 严格布局下取不到，正是它卡住的直接原因），且当时是**一条躺在工作树里跑不过的红用例**。置换为 `apps/web/src/views/review-detail-wiring.spec.ts` 的 6 条**源码断言**（照 `impact-types.spec.ts` 既有口径），已反向验证：拆挂载点/切断取数/换常量入参**均一次变红**。
    - **该框架若将来确需**：应作为**独立任务**引入 jsdom/@vue/test-utils（含依赖与 CI 成本评估），而不是让某个任务顺带自建。
  - **⭐ 降级语义不同构（勿混）**：影响面接口**恒 200**（`impact IS NULL` → 合成 `level:'unavailable'` + `reason:'尚未计算'`），而 diff 接口 svn 不可达时 **503**。同页并存时，别让影响面的 200 掩盖 diff 的 503——评审页需分别呈现两种降级。
  - **⭐ 部署回归（交最终审查，务必在跑 `--profile full` 前处理）**：T7 给 `apps/web` 的 build 加了 `vue-tsc --noEmit` 后，**`ops/Dockerfile.web` 的镜像构建会硬失败**——该 Dockerfile 只拷 `packages/shared` 源码、从不构建它，而 `@kb/shared` 的 `types` 指向被 gitignore 的 `dist/index.d.ts`。实测（移走 `dist`）：`vite build` exit 0、`vue-tsc --noEmit` exit 2（`TS2307: Cannot find module '@kb/shared'`）。修法：镜像内先构建 shared（或改用 `pnpm -r build`，兄弟 `Dockerfile.node` 就是这么做的）。影响：本地 `pnpm -r build`/测试不受影响，仅容器路径。
  - **⭐ 同类残留（M-1 未覆的边缘）**：`impact-rows.ts` 的 `callersNote` 仍裸读 `file.callers.length`，而 `ImpactPanel.vue` 对每个文件**无条件**调它；`files` 是数组但元素内 `callers` 非数组时**渲染期抛错**（打掉整个评审页）。需与 `files`/`symbolCount` 同级加固并补用例。

## 3. 通知

- [x] 3.1 渠道抽象 NotifierChannel + 企微/钉钉/邮件三实现（凭据加密复用）+ 站内信兜底
  - **⭐ 后续任务必办（T9/T10/T16）**：① 渠道 test 端点**限速**归 7.1（须显式含 `POST /admin/projects/:id/channels/:kind/test`）；② **email 未实现 STARTTLS**，`secure:false` 时 base64 凭据走**明文 TCP** → 归 6.3 手册 + UI 警告（注：不能在 `verifyConfig` 里加警告文案——它返回非 null 即「渠道不可用」，会直接判死明文 SMTP 渠道）；③ worker 的内联 INSERT（`watch-worker.service.ts`）改用 `@kb/shared` 的写入面（否则三份写入 SQL）；④ 「send 抛错 → 站内信真被调用」这条**生产接线在 T10 之前不存在**，需 T10 用测试确认；⑤ 管理端「enabled 前强制一次成功 test」归 T16。
  - **⭐ 本轮引入的诊断性回归（交最终审查）**：`channel-test.runner.ts` 的异常折叠把非 `ChannelSendError` 的诊断**整个丢弃**（通用文案进 warn、底层原因哪里都没记）。触发场景恰是管理员用该端点诊断的典型错配：`fetch` 被拒（DNS/TCP/超时）与 `res.json()` 遇 HTML。修法：保留通用响应，同时按 debug 级记录**已消毒且抹凭据**的原始错误。
  - 其余记账：`inbox.ts` 的 `link === null ? null : clip(link)` 对 `undefined` 会抛（类型调用方不可达，稳妥写法 `link ? clip(...) : null`）；`wecom.channel.ts`/`dingtalk.channel.ts` 各有一处注释仍写「错误带 errcode/errmsg」（已被代码推翻）；`body` 在 TEXT 列上仍按 1000 截断（与 worker 口径对齐，T16 读取面需知）。
- [x] 3.2 聚合渲染（同批 revisions 一条 markdown，含影响面摘要与评审链接）+ 订阅过滤（项目/路径 pattern）+ 夜间静默
  - **T9 已交付**（`bfa8a15`，审查有条件通过 → 修复轮 1/1 处理 I-1/I-2/I-3）。
  - **⭐ T10 必办（否则 T9 的配置入口是假的）**：`renderBatch` 必须显式传 `ctx.maxRevs = cfg.notify.maxRevsPerMessage`，并加一条「env 覆盖生效」用例。审查者独立复核：`maxRevsPerMessage` 全仓**生产读取方为 0**（只有 `config.ts:82` 定义与测试 fixture），而 T10 计划正文第 1262 行的调用示例**没写 `maxRevs`** —— 照抄计划正文即重现「文档承诺可调、实际无效」。
  - **⭐ T10 必办（I-2 的落点侧）**：站内信正文预算。`renderBatch` 已支持正文预算（T9 修复轮），T10 写站内信时须传 `INBOX_MAX_BODY` 量级的预算，使**持久化的那一行**不会「看起来完整、实际丢了大半」。注意 `notifications.body` 是 **TEXT**（无列宽约束），T8 的 1000 只是防御约定——所以「正文按预算折叠到完整」是正解，「抬上限」不是。
  - **⭐ T9 修复轮 TDD 教训（T10 复用）**：正文拼接远端文本（commit message / author / 符号名）**必须先归一与转义**——实测多行 message 会注入空行与额外列表项、markdown 链接语法原样可点（三渠道都会渲染）。T10 若有任何新拼正文的地方，走 T9 的同一转义口径，不要另起一套。
  - **T9 deferred minor（交最终审查，勿在本轮顺手改）**：① `isValidPattern` 接受 `'/'`（归一为空串 ⇒ **语义反转成整项目订阅**）、`'./app/**'`/尾随空格（**永不命中**）② `maxRevs` 未夹紧正整数（`-1`→少列一条、`1.5`→列 1 条）③ **非法 tz 退化 UTC 且无任何信号**，方向与同函数非法 `HH:mm` 的 fail-open **相反**、落在「哑」侧（实测北京 10:00 判为静默 ⇒ 推送被吞）——**这是 T9 唯一方向反了的支路，值得最终审查裁决** ④ 目录前缀语义叠加通配符 ⇒ `app/*` 命中 `app/video/deep/a.c`、`'*'` 等于整项目（偏「吵」，方向可接受）⑤ 标题在邮件 Subject 与钉钉卡片标题里重复出现（观感）。
  - **T9 定向复查新增 6 条（复查判定「收口」，均记账转最终审查）**：
    - **R-1（我不同意它的 MINOR 定级，请最终审查复核）**：`**/` 标准语义**放大**了匹配器既有超线性回溯 —— 实测 `**/`×8 + 30 段路径 **438ms → 2863ms**，`**/`×10 + 30 段 **2575ms → >25s 超时**；而 `isValidPattern` 在 512 字符内放行约 170 组 `**/`。**可达性**：`POST /subscriptions` 对**任何登录用户**开放，pattern 只过 `isValidPattern`；worker notify 消费者 `concurrency=1` ⇒ 一个病理 pattern 可让**所有人的通知停摆**（「哑」）。**我的判断**：这是**已认证用户的 DoS 面**，不纯是性能注释；但触发还需**深达 ~30 段**的变更文件路径（真实仓库罕见），且超线性回溯是**既有**弱点、本轮只是放大，故批准收口不追加轮次。修法（若最终审查同意升级）：在 `isValidPattern` 里限制 `**/` 组数或改用线性匹配。**同源项**：与 M-1（校验太弱）同属一个函数，与 T13 接线强相关，宜一并裁决。
    - **R-2（高频观感损伤，勿当纯观感略过）**：转义在不认反斜杠的渲染器上**露出反斜杠**，且**邮件渠道是确定性的**（`email.channel.ts:127` 发 `text/plain`）⇒ 常见的 `fix(auth): x` 在邮件里变成 `fix\(auth\): x`。企微/钉钉未联网核实。修复者「三渠道口径一致」只对「转义口径一处」成立，对**显示保真**不成立。根治需按渠道区分（markdown 才转义 / 纯文本不转义）。
    - **R-3**：`maxRevs` **非法值**行为被本轮改动（`-1` 现在 0 条、原 4 条；`1.5` 现在 2 条、原 1 条）——修复者报告称「M-2 未动」**不等于行为未变**。
    - **R-4**：`symbol.url` 含 `(`/`)`/空格/`<`/`>` 时链接**完全消失**（降级纯文本，优于修复前指向错地址的半截链接）；根治点在 `buildBrowseUrl` 缺 percent-encoding。
    - **R-5**：`inline()` 的 `slice(0,200)` 可切在代理对中间（残留高代理 → 替换字符），但**不会让 INSERT 失败**（只有 NUL 会，本轮已正确处置）。
    - **R-6（已当场修）**：T10 简报的调用示例缺 `maxChars` —— 协调者已补进简报正文（见该文件 E/B 节）。
  - **⭐ T10 交付的审计口径（T13/T19 必读，首审 M-1）**：`NotifyResult` 的计数单位是**人**，不是渠道：
    - `pushed` = **成功推送到至少一个渠道的用户数**（作者同时配了三个渠道也只 `+1`）；
    - `fallbackInbox` = 计入「渠道投递失败」与「用户无可用渠道」，**不含**静默期被跳过的 `info` 用户；
    - 不变式 `pushed + fallbackInbox ≤ subscribers`，**差额 = 静默期跳过的用户数**。
    - ⚠ 反例（实测，勿踩）：静默期 + 3 订阅者 → `pushed=0, fallbackInbox=0`，而**3 行站内信都已写入**。
      故 T19 若把审计当「送达告警」读，**必须先看 `quiet`**，否则会把静默期用户误报为未送达。
    - ⚠ **T13 注意**：定向消息（指派／评审结果／告警）按设计是**短消息**，不要用 `notifyUsers` 发 `renderBatch` 造的聚合长文。
      站内信落点的预算护栏已在 T10 修复轮落地（`clipForInbox`，仅站内信侧生效；已由定向复查双向复现确认，见下方修复轮记录）。
- [x] 3.3 LLM commit 摘要（可选，失败降级原始 message）
  - **⭐ T11 派发前裁决（协调者，2026-09-18）**：T11 简报 Step 4 要求「摘要放进 markdown 的摘要行 + 保留原 message」，
    但简报的允许修改清单**不含** `packages/shared/src/render-batch.ts`，而 `BatchRev`（`render-batch.ts:6-11`）
    只有 `revision/author/date/message`、`revBlock`（`:121-127`）无摘要槽位——**照抄简报不可实现**；同时简报 Produces
    又要求 `summarizeCommits` 返回带 `summary` 字段的 `BatchRev[]`。裁决：**允许追加可选 `summary?: string` 并在
    `revBlock` 中渲染**「摘要行 + 保留原文（标注 AI 摘要仅供参考）」。依据：设计 §3.4 的 rev 列表本就含「摘要」列；
    `render-batch.ts` 是本 change 内 T9 新建文件（非 change 1/2/3 既有资产），改它不触回滚约束（同 A.3 改
    `watch-worker.service.ts` 的依据）。**硬约束**：`summary` 缺席时产物必须与今天**逐字相同**，T9 的
    `render-batch.spec.ts` 必须原样全绿。**代价若有误**：多约 10 行渲染代码 + 几条断言，易回退。
  - **⭐ T11 交付的 `@kb/llm-client` 口径（T17/T18 必读，T11 审查裁决）**：
    1. **`sessionId` 不会隐式复用**——省略即每次调用新生成 UUID。T17 若要求「同一次初审共用一个会话」，**必须显式传 `sessionId`**（用 `newSessionId()` 或自持一个）。接口注释里的「按 baseUrl+model 复用」是简报原文、**与实现相反**，以实现为准。
    2. **`chat` 只回 `content`；`reasoning_content` 一律丢弃**。`content` 为空 → **抛错**（不是返回空串）。
    3. **`maxTokens` 的实际口径**：调用方传的预算是「期望答案长度」，适配层按 ~4× 放大后下发；**未传时走客户端级默认预算**（`createLlmClient({maxTokens})`，生产由 `cfg.llm.maxTokens` 提供，缺省 1024 ⇒ 实际下发 4096）。想让「未传 = 1024 下发」成立，就要显式传 `maxTokens: 256`（256×4=1024）。**别按「未传即 1024」去估算成本与时延。**
    4. `chatStream` 在「只有 reasoning 没有 content」时**静默产出 0 增量**（与 `chat` 的抛错语义不对称）；调用方需自行判空。
       另：`chatStream` 的 deadline 是**整条流共享的总预算**（不是「每个 chunk 各给一次」的空闲超时）——长流式输出会被总预算截断。
    5. `health()` 打的是 `{baseUrl}/v1/models`，只回布尔、**不抛错**。
    6. **超时语义（T11 修复轮已收紧，T17/T18 可以依赖）**：deadline **覆盖整次调用直到 body 读完**——`chat` 的响应体解析与 `chatStream` 的每一次 `read()` 都在 `timeoutMs` 之内，超时**抛超时错**（不是 `AbortError`）。修复前该保证**不成立**（`chat` 对端卡住会永久挂起）。
  - **T11 修复轮（1/1）范围**：仅 `client.ts` 的 deadline 在响应头处即被清除（导致 `chat`/`chatStream` 的 body 消费脱管、对端卡住时永久挂起）这一条 Important；Minor 6 条一律记账转最终审查。

## 4. 评审工作流

- [x] 4.1 数据模型：reviews / review_comments（含 source 字段区分人工/AI）/ subscriptions；路由规则表
- [x] 4.2 评审状态机服务（pending→reviewing→approved/rejected，权限校验：仅指派人/admin）+ 自动建评审 + 结果通知提交人
- [x] 4.3 行级评论 API 与前端（复用 diff 组件，评论锚定行）
- [x] 4.4 路由规则引擎（pattern→评审人）+ 超时提醒（delayed job，可升级）
  - **⭐ T13 交付的硬约束（T14/T15/T19 必读）**：
    1. **状态流转的唯一出口是 `ReviewsService.transition()`**——自动建评审、结果通知、评论、前端都走它，**不得**绕过直接写 `reviews.status`。
    2. **`REVIEW_TIMEOUT_REMOVER` 已由 T13 替换为真实实现**（`reviews.module.ts` 用 `useFactory` 接队列），并有一条「终态后 remind 与 escalate **两个 job 真的被移除**」的集成断言把守。改该注入面时必须保住这条断言。
    3. **`NotifyJobData.direct?`**（可选）是 api→worker 的定向通知通道：api **不建渠道实现、不解密**（设计 §3.2 解密只在 worker），只投 `direct` job，由 worker 的 `notifyUsers` 推送。
    4. **队列 jobId 的 3 段约束**：`reviewTimeoutJobId(reviewId, phase)` 产出 `review-timeout:<id>:<phase>`。bullmq 对自定义 jobId 的校验是「含 `:` 则**分段必须恰好为 3**」（`Job.create`，`job.js:1073-1075`），否则抛 `Custom Id cannot contain :`。**`Queue.remove(jobId)` 与 `Job.remove()` 不校验**，故 `remove` 可直接用 3 段 id。
    5. **`aiReviewJobId` 等 2 段函数禁止当 bullmq jobId 用**（见 `dto.ts` 各自注释）；AI 任务靠 `ON CONFLICT` 等 DB 约束保证幂等，**不设自定义 jobId**。
    6. **api 侧入队必须走有界 Redis 探活**（`withFailFastRedis`，包住 `add`/`remove`）：探针的**总超时同时包住 `connect()` 与 `ping()`**——只 race `ping()` 是不够的，因为 ioredis 不把 `connectTimeout` 传给 socket，且 `connect()` 在 `nextTick` 就 resolve 而不等 `ready`（「TCP 可连但不回握手」时会无界挂起）。新增 api 侧队列入口时沿用同一包装。
- [x] 4.5 前端：评审列表/详情页、订阅设置页、通知中心
  - **⭐ T16 记账（交最终审查与 T22 文档）**：`badgeUnread` 是**只写不读**的 ref（`NotificationsView.vue:65`/`:109` 赋值，组件模板从不读它）；角标渲染在 `App.vue:11`，用 `App.vue` 自己的 `unread` ref（`:31`，`watchEffect` 独立取数）。⇒ **「通知中心内标已读 ⇒ 导航角标更新」这条接线不存在**，角标会**滞后到下一次路由跳转**才更新。根因（角标自治、跨组件不同源）**早于本 change 存在**，T16 只是新增了无人读的中间变量并放大了可见后果。
    - **最小改法（若最终审查决定修）**：新增 `apps/web/src/unread-state.ts`（比照仓内既有 `auth-state.ts` 先例）导出模块级 `ref(0)` 与 `refreshUnread()`；`App.vue` 改读共享 ref、`NotificationsView` 的 `badgeUnread` 改为 import 它（约 15 行、跨 2 既有 + 1 新文件）。
    - **⚠ 在此之前 `badgeUnread` 应视为无效接线**——它的赋值使代码读起来像「角标已联动」，实际不联动，**比完全不写更容易误导后来人**；且 `NotificationsView.vue:47-50` 的注释声称「角标立刻跟上，不必等下一次跳转」**与事实不符，注释本身尚未修正**。

## 5. AI 初审

- [x] 5.1 AIReviewer provider 接口 + llm-rag 实现（diff+impact+buildContext，8k 预算，结构化 Finding）
  - **⭐ T17 交付的复用口径（T18/T19 必读）**：
    1. `packages/shared/src/ai.ts` 的 `Finding` / `AIReviewer` / `ReviewInput` / `ContextSnippet` 是 T18/T19 的实现面。
    2. **`review()` 失败必须抛错、不得返回 `[]`** —— 空数组的语义是「AI 看过了，没问题」，与「AI 没看成」是两件事；T19 靠这个区分 `ai_state='done'` 与 `'unavailable'`。
    3. **`parseFindings` 返回 `{ findings, dropped, emptyArrayAnswer }`**；调用方**不得**再用裸正则重扫 raw 判「是否空数组答案」——**有效反例 `'[{"findings":[]}]'` 实测会把裸正则骗过**（内层 `[]` 命中），而解析层正确判 `false`。
    4. **`sessionId` 不会隐式复用**（T11 口径）⇒ 重试共用会话**必须显式传**。
    5. **`codegraph-source.ts` 的三分法**：命令失败 → `[]`；非 codegraph 输出（符号未找到）→ `[]`；**有 `Location:` 但格式不匹配 → 抛 `UnparsableCodegraphOutputError`**。
    6. **⚠ T19 必办（I-1 的保留意见）**：`contextProvider` 失败时本层只发 `console.warn`（**无 Logger、无聚合、无告警钩子**）⇒ **「生产上是否被看到」完全取决于部署侧是否收集 worker stdout**。**T19 装配时应把该信号接到项目级审计/告警**，否则「格式漂移可观测」只到「有信号」、未到「有人看」。
    7. **`pickContext` 只保序、不重排**（排序在 `LlmRagReviewer.prioritize`）——简报那句「`pickContext(..., 符号源码优先)`」**措辞有误**（`ContextSnippet` 不含变更/调用方信息，纯函数层面无法判定）⇒ **后续任务不要照简报写出第二个排序点**。
  - **记账（转最终审查）**：`pickContext` 的预算口径是「text 长度之和」、**不含片段头 `### path:line` 的渲染开销** ⇒ 「绝不越预算」在它上面**不严格成立**（`flattenDiff` 是严格的）；`formatImpact` 无用例；测试里写死 `8192/4096` 而非取 `@kb/shared` 常量；`Finding` 与 T14 的 `ReviewFindingInput` 是**两处独立声明**（**单向可赋值**：`Finding` 可赋给后者 ⇒ T19 可直接传 `Finding[]` 无需转换；反向不行，`path` 可空性不同）⇒ 未来漂移不会报错。
- [x] 5.2 claude-headless 实现（claude -p --output-format json + codegraph MCP + 代理/认证配置化）+ 健康检查与自动回退
  - **⭐ 简报有两处外部事实错误，协调者实测修正（T18 已按修正落地）**：① **`codegraph mcp` 不存在**（`error: unknown command 'mcp'`），真正的 MCP 命令是 **`codegraph serve --mcp`**；② **`-p/--path` 是 optional**（帮助文本「uses rootUri from client」）⇒ **workdir 不作为 `--path` 传给 codegraph，而走 `run` 的 `cwd`**。本机 claude 用户级配置实测即 `Args: serve --mcp`（无 `-p`）、`✔ Connected`。两处修正已被**硬断言**钉住（`toEqual`/`toBe` 逐字），且经反向验证（把 args 改回简报原文 `['mcp','--path','/tmp']` ⇒ 2 例变红）。
  - **⭐ T19 必办（T18 审查确认的真实缺口）**：**`diffBudget` 未透传给 `ClaudeHeadlessReviewer`**——`engine-registry.ts` 把 `ctx.diffBudget` 给了 `LlmRagReviewer`，构造 `ClaudeHeadlessReviewer` 时**没传**，引擎内用模块常量 `4096`（`claude-headless.reviewer.ts`）⇒ **部署调大 `KB_AI_DIFF_BUDGET` 时两引擎对同一 diff 截断不同**，「预算可配置」在 claude-headless 这条路上是**假的**。T19 装配时必须注入。
  - **T19/T22 记账**：① **降级不可逆且无人工恢复口**（只能重启 worker），需 T22 文档记录；② 降级告警与审计的 `project_id` 取**当前初审项目**，多项目共用 worker 时归属随触发顺序而变；③ 真实链路探测耗时未验证（全部注入 `run`），与设计 §10「claude-headless 仅冒烟、不作验收依据」一致；④ `health()` 复用 `timeoutMs` 而非简报写的独立 10s（报告已披露取舍理由，判断合理）。
  - **记账（转最终审查）**：`engine-registry.spec.ts:166` 是 `:221` 的**重复**（循环不增加覆盖）且标题「新建注册表」与内容错位（只建一个）；`engine-registry.ts` 类内注释「每次 get 都重建会绕开进程内状态」**不准确**（那些状态全在注册表实例上、不在被缓存的 reviewer 上）；`FakeNotify.notifyUsers` 少一个 `link` 参（因 spec 被 tsconfig 的 exclude 排除且项目无 typecheck 脚本，**该偏差不会被类型检查捕获**）；默认 `spawnRun` 的 `cwd ??` 回落分支无覆盖。
- [x] 5.3 AI 意见落 review_comments（source=ai，引擎名标注）；AI 无状态变更权的权限测试
  - **⭐ T22 必办（T19 复查发现的「条件性升级」陷阱）**：T19 的「无路可退」判据是 `!probe.ok && reviewer.engine === requested`。而 `EngineRegistry` 对**非 `claude-headless` 的一切值**（含空串、未知名）都 `resolve` 到默认引擎，`probe` 也**只探默认引擎** ⇒ 当 `projects.ai_engine` 是**未知名**时，`reviewer.engine ('llm-rag') !== requested ('未知名')` 被判成「发生了回退」⇒ **初审照跑**，哪怕 llm-rag 本身不健康（实测输出 `state:'done'`、`reviewCalls:1`、**无降级审计**），与「探不通 ⇒ 不调 `review()`」的用例承诺相反。
    - **今天不可达**：`projects.ai_engine` **无 CHECK 约束**（迁移只写 `VARCHAR(32) NOT NULL DEFAULT 'llm-rag'`）、且**当前无任何 API 写入口**（已 grep 确认）。
    - **⇒ T22 加项目级配置写入口时，若允许 `AI_ENGINES` 之外的值，本陷阱立即变成真缺陷。** T22 必须二选一：① 把 `ai_engine` 的取值**约束在 `AI_ENGINES`**（DTO 校验 + 数据库 CHECK）；或 ② 修 T19 的判据（**让 `probe` 回报它实测的引擎**，再与 `reviewer.engine` 比，而不是拿 `requested` 比）。
    - **⚠ 修法警告**：**不要简单地把 `probe` 调两次**——`probe` 带连续失败计数的副作用（`engine-registry.ts`），双探会打乱阈值语义。
  - **记账（转最终审查）**：① **`degrade()` 的审计 `engine` 字段在回退路径上会指错引擎**（`ai-review.processor.ts` 用 `row.ai_engine` = **被请求**的引擎；「请求 claude-headless → 实际跑 llm-rag 且 llm-rag 失败」时审计写 `claude-headless`，而真正失败者无处可查——评论表此时为空）。判据：`reviewer.engine` 在手，`degrade` 却没接该参数。② **`alerted` 去重是进程级、跨项目**（`AiReviewWorkerService` 每进程一个 processor），而 T18 的 `fallbackAlerted` 是**每项目一个注册表**；收件人 `adminUserIds` 又是**同一批全局 admin**、告警正文只写触发那条的项目名与 revision ⇒ **A 项目首次故障的告警会吃掉 B 项目同原因同引擎的首次告警**。键里加 `projectId`（或把告警范围限回项目）可同时保住去重与归属。③ 修复者的去重键理由（「瞬时故障不该吞掉引擎故障告警」）**只成立一半**：`reason` 只有两个取值，跨 reason 确实挡住了；但**同一 reason 内不同根因仍互相吞**（首次是 diff 取不到、其后真·LLM 502 长期失败 ⇒ 后续全静默、只剩审计）。
  - **另记（记账）**：`reviews.ai_engine` 的语义被 T19 修复**改写**了——T13 定义是「建评审时的快照」，运行后现在变成「最后一次请求的引擎（按当时项目配置）」，而**实际干活的引擎只记在 `review_comments.engine`**。用户可见面已核：`review.ai_engine` 全仓只有 api 回传、**web 里无任何渲染点**（前端引擎名一律取自评论）⇒ 当前无用户可见错误。

## 6. 验证与收尾

- [x] 6.1 集成测试：svnadmin 临时仓库模拟多提交（hook+轮询两路）→ 聚合通知 → 评审闭环 → 超时提醒
  - **⭐ T20 抓到的跨任务缺陷（已修，最高价值产出）**：`commits.changed_files` 落的是 svn log 的**仓库根锚定**路径（实测形态 `/trunk/<...>/<项目>/x.c`），而**订阅匹配（`glob` 契约）与评审路由都用项目相对** ⇒ **路径订阅静默漏通知、评审路由静默回落默认评审人**（两条静默失效，且跨任务的接缝无任何用例覆盖：T9/T13 的单测夹具都按**项目相对**造，永远看不见坐标系问题；`review.processor.ts` 当时**根本没有 spec**）。
    - **修法**：两个读侧处理器用 `toProjectRelativePath(project.svn_url, …)` 归一。**写侧**（`svn-sync.processor.ts`）未改——它是白名单例外 13 且**例外范围仅限游标守卫**；且**库里已有历史数据是仓库根锚定** ⇒ 写侧只能救新提交、**历史行仍错** ⇒ 读侧归一无论如何都必须做。**协调者裁决：接受读侧修法。**
    - **根治需另立任务**：写侧归一 + **历史数据回填** + api 侧展示（`GET /reviews/:id` 的 `changedFiles` 仍回仓库根锚定；评审页只当文本标签渲染，**既无实现修复也无断言锁**——`full-loop.int.spec.ts` 用 `endsWith` 刻意放过）。
  - **记账（转最终审查）**：① `toProjectRelativePath` 是**子串匹配而非边界匹配** ⇒ 外来路径恰好含项目段同名目录时会过度剥离（既有语义），**且本轮把它应用到整批 `changed_files`（含越界文件）使面变宽**；且它**并非普遍幂等**（实测 `/trunk/…/<项目>/a/<项目>/b.c` ⇒ 一次 `a/<项目>/b.c`、两次 `b.c`）。② 影响面把 `kind='import'` 节点（如 `#include <stdio.h>`）当「改动符号」⇒ 噪声进通知与评审页（`SqliteNodeLookup` 只过滤 `kind<>'file'`）。③ `stepIndex` 在索引健康时 `skip-healthy` ⇒ **新提交里的新增文件可能永远不进索引**（影响面只剩文件级降级）——交 T21 顺带观察。④ 简报「同步失败产生的 alert 仍推送」与 T5 实现口径不符（watch 终态告警走 `writeInboxToAdmins`，只落站内信不经渠道）。⑤ `test:int` 本机真打外部 LLM 端点 ⇒ 非 hermetic、有花费，CI/无网机器会假红（`LLM_READY` 只看变量存在）。⑥ `full-loop` 两条测试自身脆点（唤醒键窗口、`ai_state='pending'` 竞态）。
- [x] 6.2 FGV100 真实提交全闭环实测（含 AI 初审两种引擎各一次）
  - **⭐ 执行方式：用户裁定「方式 A（只读闭环）」**（2026-09-19）——**未向任何共享 SVN 仓库写入**（`svn info` 复核 `Last Changed Rev: 4156` 未变）。设计 §10 的「真实提交不可撤销」未决项**按方式 A 消解**。E2E 记录：`docs/kb-platform/e2e-commit-notify-review.md`（`a3b811b`）。
  - **⭐ T21 查出 6 条缺陷 + 复核者另发现 2 条，用户裁定分两批修，均已收口**：
    - **第一批**（`e59aa89`/`1bb76c0`/`31e46c1`）：**N1**（绕过 watch 的同步静默吞批次——手动同步/历史回源推进游标却不产批次 ⇒ 那些 revision **永远不被算影响面、不通知、不建评审**，且污染 D1 的恢复动作）＋**D1**（`status='syncing'` 无过期接管 ⇒ watch 路径**永久死亡**；**验收阻断项**）＋**D2**（重放被静默丢弃 + **审计谎报成功**）。**活体证据**：修复的租约接管在真实库生效后，卡死数小时的 `projects(id=4)` 自愈为 `ready`。
    - **第二批**（`0f30147`/`ef9eeea`）：**D3**（影响面只按 name 剔除自身 ⇒ 误丢首项）＋**N2**（`formatImpact` 对每符号重印整份 caller 列表 ⇒ 提示词 Σ 膨胀：617 条印成 5,118 次、单段 296,680 字符，**是 D4 的 E2BIG 真因**）＋兜底三项（compose 漏 `KB_AI_IMPACT_BUDGET` / NaN 使守卫整体失效 / 默认 4096 让调用方列归零）。
    - **记账转最终审查**：**D4**（claude-headless 单条 argv 传 prompt ⇒ E2BIG；设计 §10 已声明该引擎不作验收依据）／**D5**（llm-rag 输出预算偏小 ⇒ 约 **1/9** 概率性降级，**fail-safe**：抛错→`unavailable`，不产出错误结论）／**D6**（claude-headless 无锚点校验 ⇒ 不存在的路径落库）。
  - **另记（转最终审查/后续任务）**：① **归属改造**（把 caller 归属到具体符号）是 N2 的根治但是宽面改动（动 `ImpactFile` 形状 + **存量 152 条 jsonb** + web 面板 + 两个 API，**写侧读侧必须同批上线**）⇒ **建议另立任务**；② `config → 装配面` 那一跳无断言覆盖（与 `diffBudget` 同处境，**同类第二次**）；③ `job.retry()` 也落在 `attempt>0` 侧 ⇒ 已 completed 的下游不重投（**判为期望行为**，运维重发应删 job 或回拨游标）。
- [x] 6.3 文档：评审流程指南、通知配置手册（企微/钉钉/邮件）、AI 引擎配置与边界说明
  - **T23 已交付**（`eec1bf1`）：`docs/kb-platform/{review-workflow-guide,notify-channels-setup,ai-engine-setup}.md` + `deploy.md` 变量表/回归基线 + `CLAUDE.md`/`AGENTS.md` 同步。**22 个任务积累的已知限制已全部落点**（含 email 明文 TCP、`**/` 零或多层目录、post-commit 需容忍 429、两引擎在真实提交上的不可靠性、UI 无机器验证、路径坐标系易踩等）。
  - **必写进「已知限制」**：① UI 的**渲染与浏览器交互无机器验证**——本仓 E2E 标准是「REST 驱动 + 构建产物 + 路由断言」，`.vue` 组件不做单测，模板/props 类型由构建期 `vue-tsc` 把守；评审页的接线由源码断言把守（`review-detail-wiring.spec.ts`）。
  - **必写进「已知限制」**：② **评审详情页未实现「点击 diff 行 → 打开评论输入框」**（简报字面要求）。约束不得修改 `DiffViewer.vue`，而它的行号是无 DOM 锚点的 `<span class="ln">`、且文件头 `@click(toggle)` 在冒泡路径上；在「不改 DiffViewer」前提下无法干净实现，故退为「文件+行号清单 + 锚点按钮」。若要满足原要求，需另开任务允许改 `DiffViewer`（加行级锚点）或换渲染方案。
  - **必写进手册（T15 实测证伪，勿再传播）**：③ 路由**顺序**不是正确性前提——vue-router 4.6.4 的 scorer 让**静态段优先于参数段**，把 `/reviews` 放在 `/browse/:productSlug/:projectSlug/:path(.*)?` **之后**仍能正确匹配（换成裸 `*`、`:path(.*)*`、`/:a/:b/:path(.*)?` 等更宽通配结论都不变）。`routes.spec.ts` 里那条顺序断言只是**顺序约定**，不是守卫；真正咬住缺陷的是三条匹配断言（删掉路由整行时会变红）。**此前代码注释里「顺序错会被通配吃掉」的因果是错的，已更正。**
  - **必写进手册**：T8 记账② email 未实现 STARTTLS，`secure:false` 时 base64 凭据走**明文 TCP**；**不得**在 `verifyConfig` 里加警告文案（返回非 null 即「渠道不可用」，会判死明文 SMTP 渠道），只能在手册与 UI 层面告知。
  - **必写进手册**：T8 记账① 渠道 test 端点限速归 7.1，须显式含 `POST /admin/projects/:id/channels/:kind/test`。
  - **必写进手册（T10 实测）**：`**` 为标准 glob 语义，`**/` 匹配**零或多**层目录（`**/*.c` 命中根级 `a.c`）。管理端 pattern 输入说明须与此一致，否则用户按错误直觉写 pattern 会**静默漏通知**。

## 6.5 平台既有缺陷（T10 实测发现，**非本 change 引入**，交最终审查与用户裁决）

> **通用机制（已实测，协调者复核）**：typeorm 裸 `query()` 对 **UPDATE/DELETE** 返回 `[rows, rowCount]` 二元组
> （与是否带 `RETURNING` **无关**；typeorm 0.3.31 `driver/postgres/PostgresQueryRunner.js:198-203`）。
> 真库实测（5433，用 `WHERE id=-1` / `name=name` 零副作用探针）：
>
> | 语句 | 返回值 | 陷阱 |
> |---|---|---|
> | `UPDATE … RETURNING` 匹配 0 行 | `[[], 0]` ⇒ `r[0] = []` | **`Boolean([]) === true`** ⇒ `if (!r[0])` **永不成立**，守卫是**死代码** |
> | `UPDATE … RETURNING` 匹配 ≥1 行 | `r[0] = [{…}]`（**数组**） | 直接 `return r[0]` 返回的是**数组**，与 `SELECT` 路径的**对象**形状不一致 |
> | `DELETE` 匹配 0 行 | `[rows, 0]`，`length === 2` | 按 `.length` 判「删掉了」**恒真** ⇒ 越权删除静默成功 |
> | 对照 `SELECT` | 直接是行数组 | 只有 SELECT 是直觉形状 |
>
> **T10 已按此修掉自己那处**（越权删除，改用 `getRepository().delete()` 读 `affected`；api 集成用例 3 抓到）。以下两处为**既有代码**，本 change 不修但要记账：

- **记账**：**既有缺陷 A（正确性，中危）**：`apps/api/src/products/products.service.ts:36-38` —— `update()` 的
  `if (!r[0]) throw 404` 在 `r[0] = []` 下**永不触发**（产品不存在时静默失败，不报 404）；
  且匹配成功时 `return r[0]` 返回的是**数组** `[{id,slug,name,status}]`，与 `SELECT` 分支返回的**对象**形状不一致
  ⇒ `PATCH /products/:id` 的响应体形状不稳定。**注**：该文件不在本 change 白名单，属既有资产。
- **记账**：**既有缺陷 B（同型，低危）**：`apps/api/src/projects/projects.service.ts:126` 同写法
  （`!r[0]` 守卫同样永不成立）；但该函数随后 `return this.get(id)` 走重新查询，
  故**仅在读己写（read-your-writes）语义上有理论影响，实际返回形状正确**。T22 会改本文件，届时顺带评估。
- **另记**：`apps/api/src/auth/pg-session.store.ts` 的 DELETE/UPDATE 与
  `apps/api/src/notifications/channels.service.ts:81` 的 DELETE **不判行数**，正确无隐患（作对照）。

### 6.5.1 同类形状防御缺失（T15 hotfix 发现，**非本 change 引入**，交最终审查）

- **`packages/shared/src/render-batch.ts:118` 的 `impactLine` 裸读 `impact.files.flatMap(...)`**（元素级有
  `f.symbols ?? []` / `f.callers ?? []`，但**没防 `files` 本身**）。`impact` 源自 `jsonb` 列的原样 cast
  （`notify.processor.ts` 的 `CommitRow.impact`），无运行时校验。
  - **⚠ 后果（勿轻描淡写）**：它在**通知投递路径**上。`renderBatch` 是 `await this.deliver(...)` 的**实参**、
    在 `deliver` 之前**同步**求值且**不在任何 try/catch** 中 ⇒ 抛错时 `deliver()` **从未被进入**：
    **站内信一行都不写、三渠道全不投**，且要 **3 次重试耗尽**才走 `handleJobFailed` 留审计。
    **不是「一个页面崩了」的量级，是整批投递全损。**
  - **可达性（协调者与复查者独立核过，当前不可达）**：`computeImpact` 的产出点共**四处**
    （`compute.ts:57` 正常、`:60` 异常降级、`impact.processor.ts:188-193` 的 `computeOne` catch、
    `:168` 的 `markUnavailable`）**全部产出 `files` 数组**；写 `commits.impact` 的**唯一**路径是
    `impact.processor.ts:99` 与 `:170` 两处 `UPDATE`，写的都是上述产物。另已排除一条最可能的污染源：
    `svn-sync.processor.ts:86` 的 `INSERT INTO commits` **不列 `impact`**、`:88` 的 `ON CONFLICT DO UPDATE`
    **不更新 `impact`** ⇒ **重同步不会写坏或清空该列**。
  - **裁决：不在 T15 阶段插队修，转最终审查**。理由：**正常生产路径不可达**（需 DB 里先存在形状不符的
    `impact`，而本仓代码做不到）。**但触发条件罕见 ≠ 后果轻微**——两件事分开记账。
    **若最终审查发现任何第二条写点，或 DB 侧接受外来写入（运维手工 SQL、将来的数据迁移），本裁决应立即翻转为「现在就修」**，
    修法可直接复用 T15 的模式：`Array.isArray(impact.files) ? impact.files : []`。
- **对照（已修，可作模式参考）**：`apps/web/src/components/impact-rows.ts:52` 的 `callersNote` 同类裸读
  **已在 T15 hotfix 修复**（`8897989`）——它当时**可达**（T15 把 `ImpactPanel` 挂上详情页后每次打开都执行），
  且漏的正是同文件 `symbolCount`/`panelState` 已有的 `Array.isArray ? : []` 防御。
  **该缺陷有两种表现，第二种更隐蔽**：`null`/`undefined` 抛 `TypeError` 打掉整页；而**字符串**（如 `'oops'`）
  **不抛错**，但 `'oops'.length > 0` 为真 ⇒ **被静默判成「有调用方」**（页面显示空白的调用方段落，无从察觉）。
  该缺口正是复查者列出的 Minor 6：新用例两路 `reason` 用了与 `??` 默认值**同字面值**的字符串，
  锁不住「`reason` 透传」语义（**既有盲区**，`:62-64` 同病，本轮未扩大）。

## 7. 项目级配置面（范围扩展，2026-09-18 经用户确认追加）

> 原计划《全局约束》白名单第 11 项声明可改 `apps/api/src/projects/{dto,view,service}`，但原 22 个任务无一认领；而 `commit-watch-notify` 的「间隔项目级可配」「静默时段」、`code-review-workflow` 的「时限与提醒渠道项目级可配」「自动评审开关」等 SHALL 要求依赖该配置面，T4 亦查出 hook token 无配置入口。

- [x] 7.1 项目级配置读写：扩展 `PATCH /admin/projects/:id`（watch 间隔钳位 [10,86400] / 静默时段 / 自动评审 / 默认评审人 / 评审时限与升级 / AI 引擎与开关 / hook token 由管理员提供且长度 ≥16、只回掩码）；同步 `toViewRow`、`toProjectView` 与 DTO 三处投影；`/api/hooks/` 增加限速
  - **⭐ T22 交付（`b55d2a6`）**：`PATCH /admin/projects/:id` 扩 10 字段（watch 间隔钳位 [10,86400] / 静默时段 / 自动评审 / 默认评审人 / 评审时限与升级 / AI 引擎与开关 / LLM 摘要 / hookToken ≥16 且 `null` 清除）+ 三处投影（DTO/toViewRow/toProjectView）+ `ops/nginx.conf` 对 `/api/hooks/` 限速（10r/s + burst 20）。
  - **⭐ T22 关闭了 T19 遗留的「未知名引擎」陷阱**：`@IsIn([...AI_ENGINES])` 约束取值；全仓 grep 确认 `projects.ai_engine` 的**生产写路径只有两条**（PATCH 已守住；`create()` 的 INSERT 列清单无该字段、走 DB DEFAULT），worker 侧所有项目行写入均不碰 `ai_engine`；两处 `reviews.ai_engine` 值源于同一 `SELECT`，一并收口。**残留**：无 DB CHECK ⇒ 运维直接改库仍可写非法值（需新迁移，`packages/db/**` 不在白名单）。
  - **⭐ T22 抓到并修掉一类「假通过」**：3 条「非法值 → 400」用例**通过的原因不对**——`whitelist` 剥掉未声明字段后 service 的「无可更新字段」也回 400 ⇒ **一条 DTO 约束都没有它们照样绿**；改强为断言 `message` 是**数组**（校验层形状）+ 报错点名该字段。**审查者 3 组独立注入确认改强后真能咬住**（含 `expected 200 to be 400` 证明非法 token 真会落库）。
  - **记账转最终审查**：① **`QuietHoursDto.tz` 只校验「非空字符串 ≤64」、不校验 IANA 时区** ⇒ `quiet-hours.ts` 捕获 RangeError 后**按 UTC 判定** ⇒ 管理员打错时区会让通知在错误时段被**静默**（**与 T9 记账 ③ 同一个洞**；class-validator 自带 `@IsTimeZone()`，一个装饰器可关）；② `POST /admin/projects`（create）**无 `hookToken` 入口** ⇒ 新建项目配 token 需两步（补它要改 `CreateProjectDto` 与既有 INSERT，**属新增分支而非追加**，超出白名单）；③ nginx 限速**只在 web 前置层**，`ops/docker-compose.yml` 直暴 api 端口 ⇒ 绕过 nginx 直连无限速（部署面知情项）；④ `defaultReviewerIds` 无 `@ArrayMaxSize`；⑤ `int spec` 一条「空 body → 400」用例标题点名消息但只断言状态码。
