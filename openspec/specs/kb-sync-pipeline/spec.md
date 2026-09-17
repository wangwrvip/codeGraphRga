# kb-sync-pipeline Specification

## Purpose
TBD - created by archiving change web-kb-platform-foundation. Update Purpose after archive.
## Requirements
### Requirement: SVN 同步任务化
svn checkout / svn update SHALL 作为 BullMQ 任务在 worker 中执行（与 API 进程隔离）；同一项目的同步任务 SHALL 以项目为粒度加锁（jobId = project id），防止并发执行；任务失败 SHALL 按退避策略重试至多 3 次，仍失败则项目状态置 error 并告警管理员。

#### Scenario: 并发触发去重
- **WHEN** 同一项目在同步进行中再次被触发同步
- **THEN** 新任务被合并/跳过，不出现两个 svn 进程同时操作同一工作副本

#### Scenario: 失败重试与告警
- **WHEN** svn update 连续失败超过重试上限
- **THEN** 项目状态置 error、失败记录入 sync_events、管理员收到告警通知

### Requirement: 嵌入式索引
worker SHALL 通过 @colbymchenry/codegraph npm 库（CodeGraph.init/indexAll/watch）在项目目录内建立与维护索引，索引完成状态回写项目记录；索引失败 SHALL 不阻断 svn 数据同步（数据与索引状态解耦，索引可单独重建）。

#### Scenario: 导入即索引
- **WHEN** 首次 svn checkout 任务成功完成
- **THEN** worker 随即建立该项目 .codegraph 索引，项目记录的 index_status 更新为 ready

#### Scenario: 索引失败不阻断数据
- **WHEN** 索引构建抛错
- **THEN** svn 工作副本保持完好，index_status 置 error，管理端提供"重建索引"操作

### Requirement: 同步审计
所有 svn 与索引操作（含凭据解密使用）SHALL 写入 sync_events（kind: svn-update / index / notify，status，detail，时间戳），作为运维排障与告警的单一事实源。

#### Scenario: 审计可查
- **WHEN** 管理员查看某项目同步历史
- **THEN** sync_events 按时间倒序展示每次操作的类型、结果与详情

