# TASK-053 每日凌晨 2 点同步 codegraph 索引

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-053 |
| 档位 | tweak |
| 状态 | 已完成 |
| 模块 | worker/shared/ops |
| 创建日期 | 2026-12-17 |
| 来源 | 用户需求：SVN 更新时不做 codegraph；改为每天凌晨 2 点判断代码是否有变更，仅有变更时同步；同步超时拉长 |

## 目标

把 codegraph 增量索引从 SVN watch 链路解耦：

- SVN `update` 不再触发 `codegraph sync`；发现变更时只置 `index_dirty=true`。
- 新增每日 **02:00（Asia/Shanghai）** 定时索引任务；只处理未停用且 `index_dirty=true`（当时确有未同步代码变更）的项目，无变更不调用 codegraph。
- 每日任务的 `codegraph sync` 超时从 30 分钟拉长到默认 **4 小时**（可配置）；超时/失败保持 `index_dirty=true`，次日重试。
- **不打断在途 codegraph**：同一项目只允许一个 codegraph 写者。到点触发时若检测到该项目已有 codegraph 任务未结束（活跃 `.codegraph/codegraph.lock` / 索引同步进行中），本轮直接跳过并写审计，不启动新 `codegraph sync`、不删除或抢占旧锁、不终止在途进程；旧任务是否结束只由它自身进度/超时控制。
- 新建项目首次建索引、管理端显式 `reindex` 保持原有即时执行行为。
- 修复 `codegraph sync -q` 吞掉底层错误（stderr 为空）导致失败无法排查的问题，失败日志保留真实错误信息。

## 范围

- `apps/worker/src/sync/svn-sync.processor.ts`：watch 自动路径不再调用 codegraph；保留 SVN 变更置 dirty、首次建索引与显式 reindex 的即时行为。
- `apps/worker/src/` 新增每日索引队列/调度与处理器（独立队列 `index-sync`，concurrency=1）：每日 02:00（Asia/Shanghai）扫描启用且 dirty 的项目，逐个项目取 `SVN_PROJECT_LOCK_KEY` 咨询锁、同步前复核 dirty 与停用状态，成功后清 dirty；失败/超时保留 dirty 并写审计/告警；**在途单飞检测**（活跃 `codegraph.lock`、索引同步中存在即跳过，不抢占、不打断）。
- `packages/shared/src/{constants,config}.ts`：新增队列/调度常量、`KB_INDEX_SYNC` 相关可配项（含同步超时默认 4h，环境变量名实现时统一）。
- `packages/codegraph-client/src/{cli-client,types}.ts`：`sync` 支持可配置超时（默认 4h）；失败保留底层 stderr 错误（去掉 quiet 吞错，锁冲突重试可命中）。
- `apps/worker/src/app.module.ts` / 对应 worker service 与 spec：装配新队列与调度器，补「无变更不跑 codegraph、停用跳过、dirty 保留/清零、超时可配、不阻塞 watch」等单测。
- `ops/docker-compose.yml`、`docs/kb-platform/deploy.md`（及必要的 `server-deploy-runbook.md`/`CLAUDE.md`、`AGENTS.md` 速览）：白名单与部署说明同步。
- 不包含：数据库结构迁移、web/api 界面改动、清理 branches-mt7620 现有损坏/超大索引、自动全量重建策略改造。

## 验收

- [x] 自动 watch 路径在 SVN 有变更时只写 `index_dirty=true`，不启动 `codegraph sync`；无变更仍走 `skip-healthy`，不调用 codegraph。
- [x] 新建项目首次建索引与管理端显式 reindex 仍即时执行（不等待凌晨 2 点）。
- [x] 每日 02:00（Asia/Shanghai）调度存在，独立 `index-sync` 队列 concurrency=1；只选中未停用且 `index_dirty=true` 的项目，无变更/已停用项目零 codegraph 调用。
- [x] 每日同步前按项目复核 dirty 与管理端状态并取项目咨询锁，避免与 SVN 同步并发；成功清 dirty，失败或超时保留 dirty 且审计可查。
- [x] 在途单飞：项目已有未结束 codegraph（活跃 `codegraph.lock` 或索引同步中）时，新触发的每日任务跳过并写审计，不启动新进程、不清锁、不打断旧任务。
- [x] `codegraph sync` 超时默认 4 小时且可通过环境变量覆盖；超时杀子树后不会遗留持续占用；失败日志包含底层 stderr 错误信息。
- [x] compose 白名单与 `deploy.md` 变量表同步；`pnpm test:unit` 相关用例、`pnpm --filter @kb/worker build`、`python3 tools/doc_kit/doc_lint.py` 通过。
