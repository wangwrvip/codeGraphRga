# AI 引擎配置与边界说明（llm-rag / claude-headless）

本手册面向**管理员与运维**，讲清 AI 初审的两个引擎怎么配、怎么探活、故障时会发生什么，
以及**出网与隐私边界**。阅读前请先看评审侧文档
[`review-workflow-guide.md`](./review-workflow-guide.md) 的第七节（AI 意见怎么读）。

对应能力：`svn-commit-notify-review`（tasks.md 第 5 节、6.2、6.3）。实现：
`apps/worker/src/ai/`（引擎注册表、两个引擎、预算纯函数）+
`packages/llm-client/`（OpenAI 兼容适配层）。

---

## 一、两个引擎是什么

| | `llm-rag`（**默认引擎**） | `claude-headless`（可选） |
|---|---|---|
| 做法 | **单轮 RAG**：我们把 diff + 影响面 + 检索回的源码片段拼成一段**封闭上下文**，让内网 OpenAI 兼容端点产出结构化意见 | 把初审**委托给本机 `claude` CLI** 的一次非交互单轮调用，让它带 **codegraph MCP** 工具**自己去查代码** |
| 上下文 | 我们自己拼（`KB_AI_CONTEXT_BUDGET` 预算内裁剪） | CLI 通过 MCP 自行检索（**检索回的源码不进 prompt**） |
| 需要什么 | 一个能出网的（或内网）OpenAI 兼容端点 + `KB_LLM_*` 三件套 | 本机装 `claude` CLI + 完成认证 + `codegraph` 在 PATH + 出网代理 |
| 典型耗时 | 秒级～十几秒 | **约 165s**（真机实测） |
| 可定位性 | 好：意见锚到 diff 的真实行 | 好：意见指向真实文件与行号（与 `llm-rag` 共用锚点校验，见 §7.5） |
| 适用 | **生产默认**；内网端点、可预期、可审计 | 想在投产前**对比一次**质量、或作为人工评审的补充参考 |

**推荐：用 `llm-rag` 作为生产引擎。** `claude-headless` 自 2026-09-30 起可在容器内启用（**实验性**：镜像内置 CLI + `.env` 透传中转认证，见 §四；大提交 `spawn E2BIG` 限制仍在，见 §7），**不作验收依据**。

### 引擎选择是**项目级**配置

```
PATCH /admin/projects/:id { "aiReviewEnabled": true, "aiEngine": "llm-rag" }
```

- `aiEngine` 只能取 `llm-rag` / `claude-headless`（DTO 白名单 + 报错点名该字段）。
  这不是洁癖：注册表对**未知名**一律 resolve 到默认引擎，会让「无路可退」的判定失效，
  从而在默认引擎本身不健康时**照样跑初审**且不写降级审计——所以在写入口 400 掉它。
- 配置入口：项目详情「AI 初审」卡片（开关＋引擎选择，admin 与项目管理员可用），与上方 REST 等效（同一后端）；评审路由在项目详情「评审人设置」卡片维护；渠道配置仍 **REST-only**（见 [`notify-channels-setup.md`](./notify-channels-setup.md)）。
- `aiReviewEnabled=false` → 建评审时 `ai_state` 直接落 `unavailable`，**不排 AI 任务**。
- 引擎名在**跑初审时**才按当前项目配置解析——所以管理员改了引擎之后重投的初审按新配置走。

---

## 二、`llm-rag` 配置：`KB_LLM_*`

```bash
KB_LLM_BASE_URL=https://<你的端点>      # OpenAI 兼容的【原始根】，不带 /v1
KB_LLM_API_KEY=<密钥>
KB_LLM_MODEL=deepseek-v4.1-flash        # 示例
```

三件套**缺任一** ⇒ 平台认为「本部署没配 LLM」：worker 正常启动，只是不做 commit 摘要；
`llm-rag` 初审会抛「未配置 LLM 端点」→ `ai_state='unavailable'`。这是**正常降级**而非错误。

### 2.1 实测约束（本 change 真机验证过，照抄不会再踩）

1. **OpenAI 兼容根 = `{KB_LLM_BASE_URL}/v1`** ——适配层自己拼 `/v1`，**裸 base 下 `/models` 是 404**。
   所以 `KB_LLM_BASE_URL` 填到**端点根**即可（例 `https://opencode.ai/zen/go`），**不要**手写 `/v1`。
2. **每个请求必须带 `x-opencode-session` 头**，否则 **400 `MissingSessionID`**。
   适配层会**自动生成**（省略即每次新 UUID），调用方一般不用管。
3. **`reasoning_content` 永不当答案**：推理模型（如 `deepseek-v4.1-flash`）的 SSE 会
   **先发 `reasoning_content` 再发 `content`**，适配层**只把 `content` 当答案**。
   `content` 为空时适配层**抛错**（不是返回空串）。
4. **`max_tokens` 预算按 ~4× 放大**：调用方传的是「期望的答案长度」，适配层下发前
   乘 `LLM_BUDGET_MULTIPLIER`（4）并**兜底不低于 1024**。所以：

   | 调用路径 | 调用方传 | 实际下发 |
   |---|---|---|
   | AI 初审（`llm-rag`） | `800` | **3200** |
   | commit 摘要（可选） | `128` | **512** |
   | 调用方省略 `maxTokens` | —— | 客户端级默认（`KB_LLM_MAX_TOKENS`），**不放大** |

   > ⚠ **别按「传 800 就是 800」估算成本与时延。**
   >
   > `KB_LLM_MAX_TOKENS`（默认 1024）只在**调用方省略 `maxTokens`** 时生效；
   > 而现有两条生产调用路径**都显式传了预算**，所以它在当前代码里是**客户端级兜底**，
   > 调它对初审与摘要的实际下发值**没有影响**。
5. **`health()` 打的是 `{baseUrl}/v1/models`**，只回布尔、**不抛错**。
6. **超时覆盖整次调用直到 body 读完**（不只是「拿到响应头」——对端发完头后卡住不吐数据是
   网关/推理端点的常见故障形态）。超时**抛超时错**，请求级默认 `LLM_REQUEST_TIMEOUT_MS`（120s）。

### 2.2 `sessionId` 不会隐式复用

省略 `sessionId` = **每次调用新生成一个 UUID**。所以「同一次初审的重试共用一个会话」
必须由调用方**显式**传首次的 id。上游路由/缓存会因此分叉——这是实现口径，
不要按「按 baseUrl+model 复用」的直觉理解。

---

## 三、预算三兄弟：`KB_AI_*`

三个变量都是**数值型**，非法值（NaN / Infinity / 负数）会**回退默认值**
（空串同样回退——容器里 `${VAR:-}` 会把「没配」渲染成空串，而 `Number('')===0`）。
**`0` 是合法值**，表示「这一段不要」。

| 变量 | 默认 | 作用域 | 管什么 |
|---|---|---|---|
| `KB_AI_CONTEXT_BUDGET` | **8192** | `llm-rag` **专用** | 检索回的源码片段总量（`pickContext` 按顺序保序裁剪，不做半条截断） |
| `KB_AI_DIFF_BUDGET` | **4096** | **两引擎共用** | 塞进**单批** prompt 的 diff 文本量（`flattenDiff`，批内超预算则整段丢弃并追加「…（已截断）」） |
| `KB_AI_REVIEW_MAX_BATCHES` | **4** | **两引擎共用** | 分批评审批数上限（摊平总量超单批阈值时启用分批；超出文件标注未覆盖） |
| `KB_AI_IMPACT_BUDGET` | **8192** | **两引擎共用** | 影响面段落（`formatImpact`，逐符号印「符号 ← 调用方列表」） |

预算单位是 **UTF-16 字符数**（`String.length`），不是 token——只求「量级可控」。

> **ai-review-batching 对预算语义的升级**：`KB_AI_DIFF_BUDGET` 现在是**单批阈值**——摊平总量超过它的
> 提交不再「弃后续全部」，而是**按文件路径排序贪心分成多批、逐批评审后合并意见**，每批仍各享
> 三个段落预算的全额（批内超预算照样整段截断兜底）。批数上限由 `KB_AI_REVIEW_MAX_BATCHES`（默认 4）
> 控制：超出上限只评审字典序前 N 批，其余文件在评审页标注「未覆盖」。**它不是「三兄弟」的第四个预算**：
> 语义是严格正数（`positiveFromEnv`），`0`/负数/非法值一律回退 4——上文「`0` 是合法值」的规则
> 只适用于三个预算变量，不适用于它。

### 3.1 ⚠ `KB_AI_IMPACT_BUDGET` 的默认值是 8192，不是 4096（本 change 实测结论）

这个变量是 T21 新增的，默认值也**在 T21 被提到 8192**，理由是实测：

> 真实提交 **r4155**（9 个文件）在 `KB_AI_IMPACT_BUDGET=4096` 下，影响面段落只剩
> 「**56 个符号 + 0 条调用方**」；调到 **8192** 才给全「**64 个符号 + 122 条调用方**」。

也就是说 **4096 会把「调用方」这一列**（影响面最有价值的部分）**基本清零**。
影响面的设计用途正是「改了谁、谁会被影响」，所以默认值取 8192。

**请理解「默认值就是未显式配置时唯一的值」**：
`ops/docker-compose.yml` 里写的是 `KB_AI_IMPACT_BUDGET: "${KB_AI_IMPACT_BUDGET:-8192}"`，
而 compose 是**显式白名单式 env**（api 与 worker 共用 `environment: *appenv`，**全文无 `env_file`**）
⇒ **任何新 `KB_*` 变量不追加进 compose 就收不到**（本 change 曾因此漏掉这个变量，已补）。
仓库根 `.env` 里没写它也没关系，compose 那个 `:-8192` 已经给了默认值。

> **调大它之前先想清楚成本**：影响面段落进的是**两引擎的 prompt**。
> T21 实测 r4155 的 `formatImpact` 在无预算约束下产出 **296,680 字符**——
> 那是 `claude-headless` 的 `spawn E2BIG` 真因（见 §7.2）。
> 预算的三条纪律是：绝不越预算、条目整条粒度、先保符号行再把富余按行序分给调用方。
> 所以**预算越小越像「变更符号清单」，预算越大越像「符号 + 调用方」——降级是渐变的，不是开关。**

---

## 四、`claude-headless` 的前置条件

四条缺一不可：

### 4.1 装 `claude` CLI

- **容器部署：镜像已内置**（`ops/Dockerfile.node` 运行段 `npm i -g @anthropic-ai/claude-code@2.1.285`，钉版本、升级走显式改版本重建重传）；**裸机 dev 才需要自装**。
- 需要 CLI **在 worker 进程的 PATH 里**。
- 可执行文件名可用 `KB_CLAUDE_BINARY` 覆盖（默认 `claude`）。
- **探活是 `<binary> --version`**，要求输出里能匹配 `\d+\.\d+`（版本号）；
  「能跑但话不对」同样判 false。

### 4.2 完成认证（容器 = `.env` 配齐 `ANTHROPIC_*`）

CLI 自身的登录态（账号/token）由宿主环境持有，平台不代管。**认证过期 = 引擎不可用**，
由健康探测发现（见 §6）。

容器部署的认证走**内网 Anthropic 兼容中转**：`.env` 配齐以下变量，compose worker 段
原样透传（`ANTHROPIC_*` 是 claude CLI 原生变量名，平台仅透传不加工，worker 代码零改动）：

```bash
ANTHROPIC_AUTH_TOKEN=<中转站令牌>          # 令牌泄漏后在中转站换发，勿落文档/聊天
ANTHROPIC_BASE_URL=http://<中转IP>:3000
ANTHROPIC_DEFAULT_OPUS_MODEL=<映射模型>
ANTHROPIC_DEFAULT_SONNET_MODEL=<映射模型>   # 初审不带 --model，实际生效本档
ANTHROPIC_DEFAULT_HAIKU_MODEL=<映射模型>
API_TIMEOUT_MS=300000                      # CLI 侧超时；实际生效上限 = worker spawn 300s
```

**配齐才启用**：探测 `claude --version` 不需要认证、能通过，缺认证时初审真正调模型
401 → `unavailable`——比「探测失败」更迷惑，务必一次配齐。

### 4.3 `codegraph` 也在 PATH 里（MCP 服务）

平台给 CLI 写一份 MCP 配置，内容是：

```json
{ "mcpServers": { "codegraph": { "command": "codegraph", "args": ["serve", "--mcp"] } } }
```

三条实测修正（与某些文档/直觉不同，别改回去）：

- **`codegraph mcp` 不存在**（`error: unknown command 'mcp'`）——真正的 MCP 服务是
  **`codegraph serve --mcp`**；
- **`-p/--path` 是 optional**（`uses rootUri from client`）⇒ **不把 workdir 写进 args**，
  项目根由子进程的 **`cwd`** 确立（= 该项目的 `products/<产品>/<项目>/`）；
- **`--mcp-config` 必须真写进文件**：CLI 只接受文件路径，且**文件缺失时会静默降级成无 MCP**
  （不报错）——那会让初审「成功」却看不到任何源码，是最坏的一种静默。
  平台把临时配置文件落在 `mkdtemp` 目录下、调用结束即删，**绝不留进工作副本**（`products/` 只读）。

### 4.4 出网代理 `KB_CLAUDE_HEADLESS_PROXY`

```bash
KB_CLAUDE_HEADLESS_PROXY=http://192.168.50.32:7890
```

- **未配时平台会显式删掉**从父进程继承来的 `HTTP_PROXY`/`HTTPS_PROXY`：
  否则「本机恰好在跑代理」会悄悄改变行为。**代理只走显式配置。**
- `NO_PROXY` 始终钉住 `127.0.0.1,localhost`，免得内网端点被代理劫走。
- 子进程环境继承 `PATH`/`HOME`（不可丢），并设 `LC_ALL=C.UTF-8`。

单次调用超时 **300s**（CLI 带 MCP 起手慢），**探测与初审共用这一个值**
（给探测更短的上限只会让降级更容易被误触发）。容器内可配 `API_TIMEOUT_MS`
调 CLI 自身超时，但**实际生效上限仍是 worker spawn 的 300s**——超出的等待会被
spawn 掐断。

---

## 五、出网与隐私边界（**必读**）

### 5.1 发送了什么

| 引擎 | 发出去的 | **不发**的 |
|---|---|---|
| `llm-rag` | diff 文本片段（`KB_AI_DIFF_BUDGET` 内）+ 影响面摘要（符号名/路径/行号/调用方名）+ 检索回的**符号源码片段**（`KB_AI_CONTEXT_BUDGET` 内） | **完整文件**、SVN 凭据、hook token、通知渠道凭据、评审评论、用户信息 |
| `claude-headless` | diff 文本片段 + 影响面摘要（同左）+ 模型的 MCP **查询请求**（它自己决定查什么） | 同上；检索回的源码由**本地** codegraph 索引提供，**不经过外部服务**（查询本身会带上符号名/路径这类元数据） |

**凭据类的任何东西都不在发送内容里**——渠道与 SVN 凭据只在 worker 内存中解密用于投递/连接，
从不进 AI prompt。

### 5.2 当前端点状态

**当前配置的内网 LLM 端点（`KB_LLM_BASE_URL`）实际上是公网服务，且用户已知情同意。**
生产部署若对出网有要求，请：

1. 把 `KB_LLM_BASE_URL` 切到**内网** OpenAI 兼容端点（改 env + 重启 worker 即可，无需改代码）；
2. `claude-headless` 的整条链路（CLI + 模型服务）也需要按贵司的出网/合规策略评估——
   它比 `llm-rag` 多一条不确定的出网路径，这也是它**不作生产默认**的理由之一。

### 5.3 影响面的读侧提示

AI prompt 里的影响面来自 `commits.impact`，而该结构**可能带噪声**：
`kind='import'` 的节点（如 `#include <stdio.h>`）会被当成「改动符号」，
调用方一侧同理（实测 r4155 的 617 条 callers 里 `file` 223、`import` 245，
真正的函数/方法/类/结构体只有 149）。这会让 prompt 里出现与改动无关的条目——
**AI 意见的噪声有一部分来自这里，不是模型的问题**。

---

## 六、健康检查与自动回退

### 6.1 探测时机

每次跑初审时，编排层先 `probe(项目配置的引擎)`，再 `get(引擎)`。

- **`probe` 只探默认引擎（`llm-rag`）或 `claude-headless`**；
- 探测面**自身不抛错**（探测把调用方带崩是最没道理的失败模式），失败一律折成 `false`。

### 6.2 判定「无路可退」的判据

```
probe.ok === false  且  reviewer.engine === 请求的引擎   ⇒  才落 unavailable
```

`get()` 才是「这次实际该用哪个引擎」的**唯一事实源**：探不通只说明「想要的那个引擎不可用」，
还得看注册表有没有把它换成别的。

### 6.3 `claude-headless` 的自动回退

- **连续 2 次**健康探测失败（成功一次即清零）⇒ 在**本进程内**标记降级；
- 降级后 `get('claude-headless')` 一律返回 **`llm-rag`** ⇒ **AI 初审继续工作**；
- 同时写一条审计 `ai/error{reason:'engine-fallback'}` + 一条 `alert` 级 admin 站内信
  （**只发一次**：降级后每次探测都还失败，若每次都告警，收件箱会被同一条消息刷满）。

### 6.4 ⚠ 降级不可逆、且**没有人工恢复口**

**降级的标记活在 worker 进程的实例字段里**（不落库、不跨进程）——这是刻意的：
把可用性状态做成持久化事实需要一整套运维面（谁能手动恢复、多久重置），那是另一个任务。

**后果：一旦降级，唯一的恢复方式是重启 worker。**
重启后重新评估（探测成功就还用 claude-headless）。

### 6.5 初审失败的降级（与引擎降级是两件事）

任何一步抛错（引擎不可用、diff 取不到、LLM 502、解析失败…）都会收口成：

- `reviews.ai_state = 'unavailable'` + `ai_error`（前 500 字）；
- 一条 `alert` 级 admin 告警「AI 初审失败：<项目> r<rev>」——
  **按「原因 + 引擎」在进程内去重，只发一次**（审计**不去重**：审计是给排查用的，
  按次数记录才看得出「坏了多久、影响多少条评审」）；
- 一条 `ai/error{reason:'ai-review-failed'}` 审计。

**评审本身不受影响**：状态、指派人、评论一概不动。

---

## 七、已知限制（**请当作运维前提，而不是「将来会修」的承诺**）

### 7.1 `claude-headless` 仅冒烟、**不作验收依据**

设计 §10 已明确列此条。真实环境实测（T21）：

- **链路通**：在一笔小提交（r4152）上真实跑通，约 **165s**，产出的意见指向真实文件与行号，
  质量明显高于 `llm-rag` 那一轮；
- **但大提交上确定性失败**，见下条。

### 7.2 大提交上 `spawn E2BIG`（硬限制）

平台把**整段 prompt 作为单条 argv** 传给 CLI（`['-p', prompt, '--output-format','json', …]`），
而 Linux 单条 argv 上限 `MAX_ARG_STRLEN = 131,072` 字节。

```
实测 r4155：prompt ≈ 300,839 字符（其中 formatImpact 296,680）  ⇒ 两次尝试都 E2BIG
对照 r4152：prompt ≈   4,447 字符                                  ⇒ 成功
```

`KB_AI_IMPACT_BUDGET` 的 8192 默认值 + `KB_AI_DIFF_BUDGET` 的 4096 已经把 prompt 压在
上限之内（这正是 T21 把默认值从 4096 提到 8192 时**同时**保留预算纪律的原因），
但**若你把这两个预算调到很大的值，E2BIG 就会回来**。分批评审（ai-review-batching）落地后，
大提交的单批 diff 进一步被**单批阈值**兜住（默认 4096 字符量级），prompt 离 `MAX_ARG_STRLEN`
更远；分批也正是对大提交 E2BIG 与覆盖面缺失的**编排层**解法——argv 根治（把 prompt 走
文件/stream 而非 argv）仍属非目标、留待另一任务。

### 7.3 `llm-rag` 在大提交上约 **1/9** 概率降级为 `unavailable`

受控实验（T21，直打真实端点）结论：驱动因素是**真实 C/C++ diff**——
推理模型在真实产品代码上会花掉约 6,000–12,000 字符的 reasoning，把 `max_tokens=3200` 吃满，
`finish_reason='length'` 时 `content` 为空，适配层随即抛错。

- **不是提示词体积的问题**：把影响面截到 2000 字符后**仍然失败**；
  而把同一段纯文本重复到 30 万/60 万/120 万字符时**全部成功**（reasoning 仅 963–1580）。
- **失败的形态是 fail-safe**：抛错 → `unavailable`，**绝不产出错误结论**。
  「AI 没看成」与「AI 看过了没问题」在 `ai_state` 上是两个值，见评审侧文档 7.1。

**⇒ 请把「这笔提交没有 AI 意见」当作正常结果**，而不是故障信号。
要降低发生率，只能换更大的输出预算（当前是代码常量，不是 env，需改代码）。

### 7.4 `ai_error` 文案无法区分两类原因

`ai_error` 的构造只区分「content 为空」这一层，于是「上游返回体没有 `choices`」
与「reasoning 吃满预算导致 content 为空」会折叠成同一句话。
**排障时该文案不能用来区分这两类原因**，需要看上游端点的日志。

### 7.5 锚点校验：两引擎已共用（TASK-050 / OPT-07）

`claude-headless` 自 2026-12-16 起复用与 `llm-rag` 相同的 `anchorFindings`：
意见的 `line` 必须落在本次 diff 的变更行区间内且 `path` 属于本次变更文件，否则退化为整体意见
（`line=null`），并记录一条 `anchor` 日志；不再把越界行号或不存在的路径写进评审评论。
（历史版本无此校验，存量评论不回溯修正。）

### 7.6 告警归属可能不准

- 引擎自动回退的告警与审计，`project_id` 取**当前初审的那个项目**——
  多项目共用一个 worker 时，归属随触发顺序而变。
- 初审失败告警的去重键是「原因 + 引擎」而**不含 projectId**，收件人又是同一批全局 admin
  ⇒ **A 项目首次故障的告警会吃掉 B 项目同原因同引擎的首次告警**。

### 7.7 `reviews.ai_engine` 的语义已被改写

它原本是「建评审时的引擎快照」，现在变成「**最后一次请求的引擎**（按当时的项目配置）」；
**实际干活的引擎只记在 `review_comments.engine`**。
用户可见面已核实：API 会回传 `review.ai_engine`，但 web 端**没有任何渲染点**
（前端引擎名一律取自评论），所以当前没有用户可见的错误。

---

## 八、快速自检清单

部署完 AI 初审后，按顺序确认：

1. `KB_LLM_BASE_URL` 是**端点根**（不带 `/v1`），三件套齐全；
2. `PATCH /admin/projects/:id` 设 `aiReviewEnabled: true` + `aiEngine`；
3. 确认 `ops/docker-compose.yml` 的 `environment: *appenv` 里**有你要用的每个 `KB_*`**
   （**是白名单，加了才有**）；
4. 若用 `claude-headless`：worker 进程里 `claude --version` 与 `codegraph --version` 都能跑，
   `KB_CLAUDE_HEADLESS_PROXY` 按需配；
5. 造一笔提交 → 看评审页的 `ai_state`：
   - `done` + 有意见 ⇒ 通；
   - `done` + 「暂无 AI 意见」⇒ **也通**（AI 看过，没问题）；
   - `unavailable` ⇒ 查 `reviews.ai_error` 与 `sync_events` 的 `ai/error` 审计，
     并检查 admin 收件箱里有没有对应的 `alert` 告警。
