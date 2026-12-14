# TASK-023 hide-im-subscription-inputs

> 本页是历史归档的登记页；完整原文见 `../res/TASK-023/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-023 |
| 日期 | 2026-10-12 |
| 状态 | 已完成（已归档） |
| 模块 | — |
| 来源 | `openspec/changes/archive/2026-10-12-hide-im-subscription-inputs` |
| 证据 | `任务列表/res/TASK-023/` |

## 概要

企微/钉钉投递渠道在服务端已屏蔽（项目渠道表无 enabled 行，投递条件天然不成立，只走站内信）。订阅设置页仍渲染企微/钉钉地址输入框，用户填了也收不到投递，是无效输入面，需要与 Service 端屏蔽状态对齐。

## 范围

- 订阅页「投递地址」区只渲染邮箱输入：渲染遍历源收敛为可见渠道子集常量 `VISIBLE_KINDS = ['email']`（带注释说明服务端已屏蔽与恢复方式），区块标题去掉「三渠道各自一条」措辞。
- `notifications-wiring.spec.ts` 断言同步：原「三个渠道地址都在 UI 里」改钉「只渲染邮箱输入 + 遍历源是 VISIBLE_KINDS」。
- 文档同步：`user-guide.md` §3.3 与 `software-manual.md` §6.6 的订阅页投递地址描述改为仅邮箱口径（注明企微/钉钉渠道暂屏蔽、后端保留）。
- **后端渠道实现保留不动**：`BUILDERS` 注册表、`channels.service`、notify-worker 编排、`/me/notify-prefs` API 均零改动；恢复投递时前端把 `'wecom'`/`'dingtalk'` 加回可见数组即可。

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
