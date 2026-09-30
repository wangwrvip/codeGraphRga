# 平台日志规范与排障指南（platform-logging）

## 统一行格式

全部服务端日志走统一 logger（`@kb/shared` 的 `logInfo/logWarn/logError`，llm-client 自备同款）：

```
YYYY-MM-DD HH:mm:ss.SSS [tag] message
2026-09-30 02:12:45.249 [qa] QA 并发拒绝（429）：用户 7（全局 1/4 在途，该用户已有在途请求）
```

- **级别分流靠输出流**：info → stdout、warn/error → stderr；文本里**不含**级别字段。`docker logs` 两者都收；grep error 时可 `docker logs <容器> 2>&1 | grep ...` 或按文案搜「失败/异常/拒绝/降级」。
- **tag = 模块名**，一条日志只属于一个链路环节。常用 tag 速查：

| tag | 进程 | 链路 |
| --- | --- | --- |
| `api` / `seed` / `hooks` | api | 启动、引导、SVN hook 唤醒（Redis 连接异常） |
| `qa` | api | 问答全链路：重复短路、缓存命中、第三级未找到、一级重试、二级降级、429 并发拒绝 |
| `reviews` / `reviewer-subscriptions` | api | 评审终态回流/超时任务移除/订阅同步的兜底告警 |
| `worker` / `watch` / `impact` / `notify` | worker | 同步批次、提交监听、影响面、通知 |
| `review` / `review-timeout` / `ai` | worker | 建评审、超时提醒/升级、AI 初审（上下文检索/降级） |
| `commit-diff` | worker | 变更文件落库 |
| `llm` | api/worker（llm-client） | LLM 每请求通信元数据 |
| `mcp` / `mcp-http` | mcp | 三只读工具调用镜像、启动/顶层兜底 |
| `master-key` / `quiet-hours` | shared | 主密钥缺失告警、静默时段时区非法 |

## 时区口径

- **容器内一律 UTC**，与 `docker logs --timestamps` 的 RFC3339 前缀同源，方便逐行对表；北京时间 = 日志时刻 + 8h。
- 本地 dev（`pnpm dev:api` 等）输出本机时区（国内即 +8）——同一份代码，时区随进程环境，不构成格式差异。
- 毫秒位保留：耗时类日志（`耗时 1234ms`）与行首时刻可以互相印证。

## 查看与 grep 建议

```bash
# 全栈（compose 服务名 api / worker / mcp / web）
docker compose --env-file .env -f ops/docker-compose.yml logs -f --tail=200 api worker mcp

# 只看 AI 评审链路（worker）
docker logs <worker容器> 2>&1 | grep '\[ai\]'

# 只看某项目（项目 id 会出现在绝大多数行）
docker logs <worker容器> 2>&1 | grep '项目 7 '

# 出问题了先扫异常面：失败/降级/重试/拒绝
docker logs <api容器> 2>&1 | grep -E '失败|异常|降级|重试|拒绝'

# LLM 通信（请求耗时/usage/finish_reason）
docker logs <容器> 2>&1 | grep '\[llm\]'

# MCP 工具调用（每调用一行，字段同审计白名单）
docker logs <mcp容器> 2>&1 | grep '工具调用：'
```

排障入口对照：提交没通知 → `[watch]`→`[worker]`→`[impact]`→`[notify]` 顺链路 grep 项目 id；QA 答非所问/降级 → `[qa]`（先看有没有「降级纯检索应答」或「未找到」终态行）；AI 初审没跑 → `[review]` 的「投递 AI 初审」行 + `[ai]` 的批次日志。

## 日志量预期（正常态）

- **空闲**：worker 每个监听项目每个轮询周期约 0–1 行（空闲轮不刷日志，只有游标推进/发现新提交才打）；api/mcp 无请求即无日志。
- **一批提交**（典型 1–10 条）：watch 1 行发现 + worker 同步 2 行（开始/完成）+ impact 2 行 + notify 2 行 + review 1–2 行 + commit-diff 每评审 1 行 + （开 AI 时）ai 若干行——单批合计约 10–20 行。
- **一次 QA 请求**：1–4 行（正常路径多为一行都没有——首答成功不打日志；重复短路/缓存命中/未找到各 1 行，重试与降级各有 1–2 行 warn）。
- **一次 MCP 调用**：1 行镜像。
- 告警类（`logWarn/logError`）理论上只在异常态出现；持续刷 warn = 需要处理的信号，不是噪声基线。

## 红线（写新日志前必读）

- **凭据/token 永不落日志**：SVN 密码、p12、PAT、`sk-` LLM key（llm-client 错误日志已掩码）；审计 detail 同口径。
- LLM 通信只记**元数据级**（model / 下发 maxTokens / sessionId 前 8 位 / 耗时 / HTTP 状态 / usage token 数 / finish_reason 截断信号；失败加掩码错误 + 响应体前 200 字符）——不落 prompt 与响应全文。
- 「正常路径一条开始一条结束，中间只记影响判断的分支（降级/重试/静默/跳过）」；正常竞态（终态后延迟任务炸出、评审行已删）保持静默。
- 仓库内生产代码**不得新增**无时间戳的裸 `console.*`（测试除外）——统一走 `logInfo/logWarn/logError`。
