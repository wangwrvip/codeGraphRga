# hide-im-subscription-inputs

## Why

企微/钉钉投递渠道在服务端已屏蔽（项目渠道表无 enabled 行，投递条件天然不成立，只走站内信）。订阅设置页仍渲染企微/钉钉地址输入框，用户填了也收不到投递，是无效输入面，需要与 Service 端屏蔽状态对齐。

## What Changes

- 订阅页「投递地址」区只渲染邮箱输入：渲染遍历源收敛为可见渠道子集常量 `VISIBLE_KINDS = ['email']`（带注释说明服务端已屏蔽与恢复方式），区块标题去掉「三渠道各自一条」措辞。
- `notifications-wiring.spec.ts` 断言同步：原「三个渠道地址都在 UI 里」改钉「只渲染邮箱输入 + 遍历源是 VISIBLE_KINDS」。
- 文档同步：`user-guide.md` §3.3 与 `software-manual.md` §6.6 的订阅页投递地址描述改为仅邮箱口径（注明企微/钉钉渠道暂屏蔽、后端保留）。
- **后端渠道实现保留不动**：`BUILDERS` 注册表、`channels.service`、notify-worker 编排、`/me/notify-prefs` API 均零改动；恢复投递时前端把 `'wecom'`/`'dingtalk'` 加回可见数组即可。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `commit-watch-notify`：Requirement「聚合通知与订阅」中「用户在 profile 自选」的渠道面收窄——自服务投递地址配置面只渲染当前启用面内的渠道输入（本次仅邮箱）；服务端渠道能力与三渠道支持保留。

## Impact

- 代码：`apps/web/src/views/SubscriptionsView.vue`（渲染面）、`apps/web/src/views/notifications-wiring.spec.ts`（断言）。
- 文档：`docs/kb-platform/user-guide.md`、`docs/kb-platform/software-manual.md`。
- 不涉及：api / worker / shared 渠道实现、数据库、compose、迁移；`PREF_PLACEHOLDER` 等全渠道类型面保留（恢复即加回 kind）。
- 已存边界：用户此前已保存的企微/钉钉地址仍在库中，页面不再展示也不删除；渠道恢复后随输入框重新可见。
