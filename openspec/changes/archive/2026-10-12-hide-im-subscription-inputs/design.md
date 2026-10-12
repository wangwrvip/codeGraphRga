# design — hide-im-subscription-inputs

## 方案

单点改 `SubscriptionsView.vue` 的渲染遍历源：

- 本地常量 `CHANNEL_KINDS = ['wecom','dingtalk','email']` 更名收敛为 `VISIBLE_KINDS: ChannelKind[] = ['email']`，带注释：服务端企微/钉钉渠道已屏蔽（无 enabled 行），输入框同步隐藏；恢复时把 kind 加回数组即可，后端渠道实现不动。
- 模板 `v-for="k in CHANNEL_KINDS"` → `v-for="k in VISIBLE_KINDS"`；区块标题「投递地址（三渠道各自一条）」→「投递地址（邮箱）」。
- `PREF_PLACEHOLDER: Record<ChannelKind, string>` 保持全量三键（TS 完整性要求，也使恢复零成本）；`savePref/removePref/prefOf` 按 `ChannelKind` 泛化签名不动——只是不再有 UI 行触发企微/钉钉分支。

断言同步（`notifications-wiring.spec.ts`）：原「三个渠道地址都在 UI 里」（`toContain(kind)` 对三 kind 弱断言，隐藏后仍会因 placeholder 文本误过）改为钉渲染源：`v-for="k in VISIBLE_KINDS"`、常量值为 `['email']`、旧名 `CHANNEL_KINDS` 零残留（防回退）。

文档同步：`user-guide.md` §3.3、`software-manual.md` §6.6 的投递地址操作描述改为仅邮箱口径，各附一句「企微/钉钉渠道暂屏蔽（后端保留，恢复后输入框重新可见）」。

## 边界与取舍

- 已存的企微/钉钉 `user_notify_prefs` 行：不展示、不删除（API `PUT/DELETE /me/notify-prefs` 对三 kind 仍有效）；渠道恢复后随输入框重新可见。可接受：渠道未启用期间该地址无投递语义。
- 前端可见子集是**编译期常量**而非读服务端渠道状态动态推导：本次是部署级屏蔽（DB 无行），管理侧渠道配置本就无 UI，动态推导需要新增用户可读的渠道启用面接口，超出 tweak 边界；恢复=改一行数组重发。
- 明确不做：不动 `BUILDERS`/`channels.service`/notify-worker、不加管理侧渠道凭据 UI、不删任何后端渠道代码。

## 测试

- wiring 断言 RED→GREEN（先改断言见红，再改 vue 见绿）。
- web 全量 vitest + `vue-tsc --noEmit` + `vite build`。
