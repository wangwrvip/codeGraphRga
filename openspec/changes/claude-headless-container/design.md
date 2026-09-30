# 实现说明

## 1. 镜像：运行段加装 claude CLI

`Dockerfile.node` 运行段现装 subversion + openssl + codegraph；追加 `npm i -g @anthropic-ai/claude-code@<钉版本>`，与 codegraph 同款装法（构建期 `ARG HTTP_PROXY/HTTPS_PROXY` 机制现成，运行段末尾清空代理不变）。钉版本保证镜像可复现，升级走显式改版本重建。镜像增量约百 MB 级，app 镜像包相应变大。

## 2. 可配置透传（用户确认的要求）

worker 代码**零改动**：`ClaudeHeadlessReviewer.childEnv()` 以 `{...process.env}` 继承容器环境，claude CLI 原生认 `ANTHROPIC_*` 变量。因此 compose worker 服务的 `environment` 由 `*appenv` 锚点改为 YAML merge（`<<: *appenv`）追加六个插值透传，值全部来自 `.env`（chmod 600，不回显）：

| 变量 | 语义 |
| --- | --- |
| `ANTHROPIC_AUTH_TOKEN` | 中转站令牌（Bearer 认证） |
| `ANTHROPIC_BASE_URL` | 内网 Anthropic 兼容中转端点 |
| `ANTHROPIC_DEFAULT_OPUS_MODEL` / `_SONNET_MODEL` / `_HAIKU_MODEL` | 三档模型映射；reviewer 调 CLI 不带 `--model`，实际生效为 sonnet 档 |
| `API_TIMEOUT_MS` | 可选；受 worker spawn 300s 超时上限约束，实际生效上限 300s（文档写明） |

**透传 `ANTHROPIC_*` 原名而不包 `KB_` 前缀**：零代码改动、与用户既有裸机配置写法一致；deploy.md 登记时注明「claude CLI 原生变量，平台仅透传」。

未配置语义：探测 `claude --version` 不需要认证、能通过，初审真正调模型时 401 → unavailable。文档必须写明「配齐才启用 claude-headless」，避免半配置的迷惑态。

## 3. 探测与降级语义不变

`EngineRegistry.probe` / 连续 2 次失败降级 / `reportFallback` 全部零改动；本 change 只让「引擎可用性」从镜像与配置层面成立。

## 4. 文档

- `ai-engine-setup.md` §四：前置条件补容器路径（镜像已内置 CLI；认证=env 配齐）；口径从「仅冒烟、裸机限定」调整为「容器可选（实验性）」，保留 E2BIG 大提交警告与「生产推荐 llm-rag」
- `deploy.md` 变量表：+6 变量，示例一律占位符（绝不落真实 token）；中转令牌已泄漏进聊天记录，**交付后换证**（与 p12/Basic 同款纪律）
- 服务器部署 runbook 的重打包/升级断面如有镜像内容描述需同步

## 5. 验证口径

- 镜像：build exit 0；容器内 `claude --version` 可执行（musl node 兼容性顺带验证——claude-code 为纯 JS 分发则无 glibc 问题，与 codegraph 的二进制坑不同）
- 服务器侧验收（交付时）：worker 容器到 `ANTHROPIC_BASE_URL` 可达性 + 一次 claude-headless 重新初审走通 `[ai] 初审开始 → 初审完成`
