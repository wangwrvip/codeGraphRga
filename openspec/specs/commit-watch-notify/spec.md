# commit-watch-notify Specification

## Purpose
TBD - created by archiving change svn-commit-notify-review. Update Purpose after archive.
## Requirements
### Requirement: 提交轮询监听

系统 SHALL 以 last_synced_rev 为游标定时轮询各项目的 `svn log -r {last+1}:HEAD`（默认间隔 1 分钟、项目级可配），发现新提交后触发同步联动（svn update → 增量索引 → commits 入库）；SHALL 支持配置 post-commit hook webhook 提前唤醒轮询，hook 与轮询并存时以游标去重，不得重复处理或漏处理。

已停用项目 SHALL NOT 参与轮询：调度侧 SHALL NOT 为其建立或保留重复调度；轮询执行入口 SHALL 对已停用项目直接跳过，不执行任何 svn 调用、不推进游标、不产生影响面/通知/评审任务；post-commit hook 唤醒路径 SHALL 与定时轮询同受该闸门约束（唤醒信号被消费但不产生同步轮次）。恢复项目 SHALL 在一个调度对账周期内自动恢复轮询，无需重启 worker 或人工干预。停用与恢复 SHALL NOT 回退或改写 `last_synced_rev`。

#### Scenario: 新提交被发现
- **WHEN** SVN 服务器出现新 revision 且轮询周期到达
- **THEN** 系统拉取该提交元数据入库并触发后续影响面计算与通知

#### Scenario: hook 提前唤醒
- **WHEN** SVN 服务器配置了 post-commit hook 调用平台 webhook
- **THEN** 轮询被提前唤醒立即处理，游标推进后重复调用无副作用（幂等）

#### Scenario: 停用项目停止轮询
- **WHEN** 项目被停用后其轮询周期到达
- **THEN** 不再产生该项目的轮询轮次（无 svn 调用、无游标推进、无下游任务），其上次同步游标保持不变

#### Scenario: 停用项目的 hook 唤醒被闸门拦下
- **WHEN** 已停用项目的 SVN 服务器投递 post-commit hook 唤醒
- **THEN** 不产生任何同步轮次与下游任务，唤醒信号被消费而不残留堆积

#### Scenario: 恢复后自动恢复轮询
- **WHEN** 已停用项目被恢复
- **THEN** 在一个调度对账周期内自动重新纳入轮询（无需重启 worker），停用期间累积的新提交在恢复后按既有批次语义一次性处理

### Requirement: 影响面摘要
对新提交，系统 SHALL 基于变更文件与 diff 行区间计算影响面：变更文件内涉及的符号、各符号的调用者（模块/文件），经 codegraph（getImpactRadius/affected）得出；行号映射失败 SHALL 降级为文件级影响（该文件全部符号）；结果存 commits.impact 并渲染进通知与评审页。

#### Scenario: 通知携带影响面
- **WHEN** 订阅者收到新提交通知
- **THEN** 通知包含改动符号清单与主要调用方（点击可跳评审页查看完整 impact）

#### Scenario: 降级
- **WHEN** diff 行区间无法映射到符号
- **THEN** 影响面降级为文件级清单，标注"文件级"

### Requirement: 聚合通知与订阅
通知 SHALL 按同步批次聚合（一次同步的多个 revision 合并为一条消息）、按订阅过滤（项目级 + 路径 pattern）；渠道支持企微自建应用/钉钉/邮件（服务端渠道能力保留，恢复启用不要求后端改动）；用户自服务投递地址的配置面 SHALL 只渲染当前启用面内的渠道输入——渠道在服务端未启用（项目渠道表无 enabled 行）时，对应输入框不渲染；SHALL 支持夜间静默时段（同步失败告警不受静默限制）；LLM commit 摘要失败时降级为原始 message。

#### Scenario: 聚合防轰炸
- **WHEN** 一次同步拉到 5 个新 revision
- **THEN** 订阅者只收到一条聚合通知，包含 5 个 revision 概要

#### Scenario: 路径订阅
- **WHEN** 用户仅订阅 fgv100 项目的 `app/video/` 路径
- **THEN** 其他路径的提交不通知该用户

#### Scenario: 未启用渠道的输入框隐藏
- **WHEN** 企微/钉钉渠道在服务端未启用（无 enabled 渠道行），订阅设置页打开
- **THEN** 「投递地址」区只渲染邮箱输入，不提供企微/钉钉地址输入框；用户已存的企微/钉钉地址不展示、不删除；站内信投递不受影响

