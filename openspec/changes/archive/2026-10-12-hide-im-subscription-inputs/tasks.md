# Tasks

## 1. 订阅页渲染面收敛为邮箱输入

- [x] 1.1 `notifications-wiring.spec.ts`：把「订阅页三个渠道地址都在 UI 里」用例改为「只渲染邮箱输入」口径——断言 `v-for="k in VISIBLE_KINDS"`、常量 `VISIBLE_KINDS: ChannelKind[] = ['email']`、旧名 `CHANNEL_KINDS` 零残留；先跑见 RED
- [x] 1.2 `SubscriptionsView.vue`：`CHANNEL_KINDS` 更名收敛为 `VISIBLE_KINDS = ['email']`（注释注明服务端已屏蔽与恢复方式）、模板 v-for 改用新常量、标题改「投递地址（邮箱）」；跑目标用例见 GREEN
- [x] 1.3 提交（`tweak: 订阅页投递地址输入收敛为仅邮箱`）

## 2. 文档同步

- [x] 2.1 `user-guide.md` §3.3 投递地址描述改仅邮箱口径（注明企微/钉钉渠道暂屏蔽、后端保留、恢复后重新可见）；`software-manual.md` §6.6 操作步骤第 3 步同步
- [x] 2.2 提交（`tweak: 文档同步订阅页投递地址仅邮箱口径`）

## 3. 验证

- [x] 3.1 web 全量 vitest + `vue-tsc --noEmit` + `vite build` 全绿
