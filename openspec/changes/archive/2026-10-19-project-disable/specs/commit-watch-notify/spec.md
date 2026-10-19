# commit-watch-notify Delta

## MODIFIED Requirements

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
