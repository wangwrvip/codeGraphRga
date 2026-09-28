# 添加 .dockerignore（服务器部署前置）

## Why

服务器部署规划（Ubuntu 24.04，fgv100 不入包）已确认，但仓库根就是 docker build context：

- `products/` 5.8G（fgv100 工作副本）+ `node_modules/` 451M + `.git/` 35M 会被整体传输给
  daemon——两个 Dockerfile 都是显式路径 COPY，这些目录虽大多不会进镜像层，但 context
  **传输本身**就要几分钟到十分钟级，且可能占满 daemon 临时区；这与「fgv100 不加入打包内容」
  的部署约束直接冲突。
- 敏感面：`.env`、`.envbak`、`.secrets/` 目前会随 context 离开宿主进入 daemon 临时区，
  违背「密钥绝不入打包内容」的安全纪律。
- 镜像层瘦身：`COPY apps ./apps` / `COPY packages ./packages` 会把 `apps/*/dist`、
  `packages/*/dist`（约 60M 可再生产物）带进构建阶段层。

## What Changes

- 新增根 `.dockerignore` 一份（纯模式列表 + 注释），排除：
  - 数据区：`products/`
  - 密钥：`.env*`（根层 `.env`/`.envbak`）、`.secrets/`
  - 版本库与工具状态：`.git/`、`.codegraph/`、`.comet/`、`.claude/`、`.superpowers/`
  - 依赖与可再生产物：`node_modules/`（根 + `**/node_modules/`）、`**/dist/`、`coverage/`
  - 打包产物：`*.tar.gz`、`*.log`
- 零应用代码改动。镜像内 `pnpm install --frozen-lockfile && pnpm -r build` 重新产出依赖与
  dist，构建语义不变；Dockerfile COPY 依赖的根级文件（`pnpm-workspace.yaml`、`package.json`、
  `pnpm-lock.yaml`、`.npmrc`、`tsconfig.base.json`、`packages/`、`apps/`、`ops/nginx.conf`）
  全部保留。

## 非目标

- 不改 Dockerfile / compose / 任何应用代码。
- 不处理部署源码 tar 的打包（阶段 0 的 tar 用自带 `--exclude`，独立于本文件）。
