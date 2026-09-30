# claude-headless-container

## 为什么

claude-headless 引擎目前只在裸机 dev 可跑：ops 运行段镜像没有 claude CLI，也没有认证通道——容器部署（服务器）上探测必失败，用户手动重跑只得 `engine-unavailable`（2026-09-30 服务器实测：`探测失败（连续 1/2）` → 终态 unavailable）。用户已确认内网 Anthropic 兼容中转可用，并要求**相关参数全部可配置**（走 `.env`）。

## 目标

- ops-worker 镜像内置 claude CLI（钉版本），claude-headless 在容器内真实可用
- 认证/端点/模型映射经 `.env` 可配置，compose 白名单插值透传；未配置=不启用（文档写明，避免「探测过、初审 401」的迷惑态无人知晓）
- 文档口径同步：容器化前置说明、变量表登记、E2BIG 大提交边界保留

## 范围

- `ops/Dockerfile.node` 运行段（+claude CLI）
- `ops/docker-compose.yml` worker 服务 env（+`ANTHROPIC_*` 透传）
- `docs/kb-platform/ai-engine-setup.md` §四、`docs/kb-platform/deploy.md` 变量表
- 部署产物：重建 ops-worker 镜像、重打 app 镜像包与 deploy bundle

非目标：不改引擎行为/降级/超时逻辑（E2BIG 边界仍在，worker spawn 300s 上限不动）；不做引擎选择 UI；api/mcp/web 三镜像不动。
