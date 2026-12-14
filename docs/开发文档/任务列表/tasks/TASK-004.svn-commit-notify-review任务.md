# TASK-004 svn-commit-notify-review

> 本页是历史归档的登记页；完整原文见 `../res/TASK-004/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-004 |
| 日期 | 2026-09-20 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `openspec/changes/archive/2026-09-20-svn-commit-notify-review` |
| 证据 | `任务列表/res/TASK-004/` |

## 概要

代码入库后团队感知滞后：新提交无人知晓、评审靠口头安排、改动影响面靠评审人自己翻代码。需要"提交 → 影响面通知 → 在线评审 → 结果回流"的闭环，这是知识库相对普通 CI 通知的独特价值所在（通知自带 CodeGraph 影响面）。

## 范围

- 提交监听：worker 定时轮询 `svn log`（last_synced_rev 游标推进，默认间隔 1 分钟，可配置）；post-commit hook webhook 作为可选加速（提前唤醒，轮询兜底不漏）
- 同步联动：svn update → 增量索引 → 拉取新提交元数据入 commits 表
- 影响面摘要：对变更文件经 codegraph 计算改动符号与反向调用（getImpactRadius/affected），生成 impact 数据
- 聚合通知：一次同步的多个 revision 聚合为一条；渠道企微自建应用/钉钉/邮件（用户 profile 自选）；按项目/路径订阅过滤；夜间静默（告警除外）
- LLM commit 摘要（可选，内网 LLM，失败降级为原始 message）
- 评审工作流：新提交自动建待评审（可配置仅订阅路径）；diff+行级评论；状态机 pending→reviewing→approved/rejected；按模块目录路由评审人；超时提醒；结果通知提交人
- AI 初审引擎：AIReviewer provider 抽象——默认内网 LLM 单轮 RAG 初审，可配置 Claude Code headless（`claude -p`/Agent SDK，配 codegraph MCP 自主查代码）；初审意见作为预填评论并标注来源；AI 不得变更评审状态

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
