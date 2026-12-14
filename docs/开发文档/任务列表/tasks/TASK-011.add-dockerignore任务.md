# TASK-011 添加 .dockerignore（服务器部署前置）

> 本页是历史归档的登记页；完整原文见 `../res/TASK-011/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-011 |
| 日期 | 2026-09-28 |
| 状态 | 已完成（已归档） |
| 模块 | ops |
| 来源 | `openspec/changes/archive/2026-09-28-add-dockerignore` |
| 证据 | `任务列表/res/TASK-011/` |

## 概要

服务器部署规划（Ubuntu 24.04，fgv100 不入包）已确认，但仓库根就是 docker build context：

## 范围

- 新增根 `.dockerignore` 一份（纯模式列表 + 注释），排除：
- 数据区：`products/`
- 密钥：`.env*`（根层 `.env`/`.envbak`）、`.secrets/`
- 版本库与工具状态：`.git/`、`.codegraph/`、`.comet/`、`.claude/`、`.superpowers/`
- 依赖与可再生产物：`node_modules/`（根 + `**/node_modules/`）、`**/dist/`、`coverage/`
- 打包产物：`*.tar.gz`、`*.log`
- 零应用代码改动。镜像内 `pnpm install --frozen-lockfile && pnpm -r build` 重新产出依赖与

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
