# 设计：.dockerignore

单文件模式列表，无代码改动。设计要点是**排除边界必须与两个 Dockerfile 的 COPY 依赖精确对齐**——
多排一个构建依赖文件，服务器构建就直接失败。

## 1. COPY 依赖（不可排除清单）

`ops/Dockerfile.node` 与 `ops/Dockerfile.web` 的构建段 COPY：

```
pnpm-workspace.yaml  package.json  pnpm-lock.yaml  .npmrc  tsconfig.base.json
packages/  apps/  ops/nginx.conf（仅 web）
```

其中 `.npmrc` 尤其不能排（内含构建代理，服务器构建依赖它走 npm 代理）。

## 2. 模式语义依据（dockerignore 与 .gitignore 的关键差异）

- 无斜杠模式**只匹配 context 根层**：`.env*` 只排根层 `.env` / `.envbak`，
  不影响 `ops/.env.example`（后者也无需进镜像，但由「只 COPY 显式路径」天然排除，
  不靠本文件）。
- `**/dist/` 匹配任意深度：排除 `apps/*/dist` 与 `packages/*/dist`。安全性依据：
  镜像内 `pnpm -r build` 全量重建（Dockerfile.node 构建段），宿主 dist 不是构建输入。
- `products/` 只影响 build context 与显式 COPY（无 COPY 覆盖它），运行时挂载走 compose
  卷（`../products:/data/products`），与镜像内容无关。

## 3. 排除清单（逐条理由）

| 模式 | 理由 |
| --- | --- |
| `products/` | 5.8G 数据区（fgv100 工作副本），镜像不需要、运行时卷挂载 |
| `.git/` | 35M 版本库，镜像不需要 |
| `.env*` | 根层 `.env`/`.envbak` 密钥纪律：不进 daemon 临时区 |
| `.secrets/` | 同上（邮件授权码等） |
| `.codegraph/` | 34M dev 机索引，服务器上由平台重建 |
| `.comet/` `.claude/` `.superpowers/` | dev 工作流状态，与镜像无关 |
| `node_modules/` `**/node_modules/` | 451M 依赖，镜像内 frozen-lockfile 重装 |
| `**/dist/` | ~60M 可再生产物，镜像内重建；顺带瘦身 COPY 层 |
| `coverage/` `*.log` | 测试产物与日志 |
| `*.tar.gz` | 部署源码包若临时落在仓库根，防回流进 context |

## 4. 验证方式

`docker build` 一次性最小镜像（`FROM node:22-alpine` 本地已有 + `COPY . /ctx`）实测：

1. context 传输量从 6G+ 降到 <100M（基线值：products 5.8G + node_modules 451M + .git 35M）；
2. `/ctx` 内确认 `.env`/`.envbak`/`products` 不存在、`pnpm-lock.yaml`/`.npmrc`/`tsconfig.base.json`
   存在（COPY 依赖未被误排）。

构建后删除临时镜像。不做全量 `docker compose build`（要拉代理装依赖，属部署阶段 3 的事）。
