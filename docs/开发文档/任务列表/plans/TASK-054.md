# TASK-054 修复全量重建索引超时与超时后僵尸锁残留

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-054 |
| 档位 | tweak |
| 状态 | 已完成 |
| 模块 | worker/codegraph-client/shared/ops |
| 创建日期 | 2026-12-17 |
| 来源 | 用户需求：按上轮重建索引超时分析建议处理（全量重建超时可配、超时错误可观测、容器收僵尸、清理服务器残留） |

## 目标

修复「重建索引（`codegraph index -f`）」被平台硬编码 30 分钟超时打断、超时后留下僵尸进程与陈旧锁导致后续索引/同步无法执行的问题：

- `codegraph init` / `codegraph index` 全量重建超时从硬编码 30 分钟改为可配置，默认 **4 小时**；新增 `KB_INDEX_BUILD_TIMEOUT_MS`（正数毫秒，非正/非法回退 4h，需重启 worker）。
- `codegraph` 客户端超时/失败错误信息带输出尾部（剥离 ANSI 与多余空白、截断），定位最后阶段，避免只有「codegraph 超时：index -f ...」。
- `worker` 容器启用 `init: true`（tini 作为 PID 1 回收被 kill 的子进程），避免进程组被杀后留下僵尸 PID 让 codegraph `kill(pid,0)` 误判锁仍被持。
- 清理服务器当前 `branches-mt7620` 的僵尸 PID 134 与 `codegraph.lock` / `rebuild.pid` / `writer.pid` 残留并验证恢复；`products/` 下 `codegraph.json` 仍由 SVN 版本化管理，不在平台侧写入。

## 范围

- `packages/shared/src/constants.ts`、`config.ts`、`config.spec.ts`：新增 `INDEX_BUILD_TIMEOUT_DEFAULT_MS`、`PlatformConfig.indexBuild` 与 `KB_INDEX_BUILD_TIMEOUT_MS` 解析/单测。
- `packages/codegraph-client/src/cli-client.ts`、`index.ts`、`cli-client.spec.ts`：`CliCodegraphClientOptions.buildTimeoutMs`、默认 4h；`init`/`indexAll` 使用该超时；超时与失败错误带输出尾部；补单测。
- `apps/worker/src/sync/worker.service.ts`、`sync/index-sync-worker.service.ts`、`watch/watch-worker.service.ts`：装配 `createCodegraphClient` 时传入 `buildTimeoutMs`（以及 `syncTimeoutMs`）配置；补接线断言。
- `ops/docker-compose.yml`：`*appenv` 白名单增加 `KB_INDEX_BUILD_TIMEOUT_MS`；`worker` 服务增加 `init: true` 与注释。
- 文档：`docs/kb-platform/{deploy,architecture,software-manual}.md`、`docs/开发文档/概要设计.md`、`CLAUDE.md`、`AGENTS.md` 同步变量/超时与容器收尸说明。
- 服务器：重启 `ops-worker-1` 清僵尸/陈旧锁并复核项目 2 状态、环境变量与冒烟（如后续部署新镜像，再验证新变量与 `init: true`）。
- 不包含：新增数据库迁移；修改 `products/router/branches-mt7620/.codegraph` 手工清理策略之外的产品代码或 `codegraph.json` 注入；上游 codegraph 包修改。

## 验收

- [x] `KB_INDEX_BUILD_TIMEOUT_MS` 默认 14400000ms（4h），合法正数覆盖，0/负/非法回退默认；compose 白名单与 deploy 文档同步。
- [x] `init`/`indexAll` 使用可配 build 超时；`sync` 保持 `KB_INDEX_SYNC_TIMEOUT_MS`（默认 4h）；超时错误包含最后输出摘要（ANSI 已剥离，长度受控）。
- [x] `ops/docker-compose.yml` 的 `worker` 配置 `init: true`，并有原因注释；现有单测/构建/lint/doc_lint 通过。
- [x] 服务器清理后无 PID 134 僵尸与旧锁；worker 正常消费，`/health` 与冒烟通过；新版本代码本地验证通过（是否打包部署/提交另按用户指令）。
