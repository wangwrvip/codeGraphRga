## 1. 提交监听

- [x] 1.1 projects 扩展：last_synced_rev、轮询间隔、自动评审开关；watch 调度器（BullMQ repeatable）+ 游标推进单测
- [x] 1.2 hook webhook 端点（唤醒信号 + 幂等验证）
- [x] 1.3 watch 链路串联：svn update → 增量索引 → commits 入库（复用 change 2 管道）

## 2. 影响面

- [x] 2.1 impact 任务：变更文件+diff 行区间 → codegraph 符号映射 → getImpactRadius/affected 聚合；文件级降级；结果存 commits.impact
- [x] 2.2 影响面查询 API + 评审页展示组件（符号、调用方、定位链接）
  - **⭐ T15 必办**：`ImpactPanel.vue` 与 `fetchCommitImpact()` 在 T7 交付时**生产路径无调用方**（组件已交付但无人用不会以任何测试失败的形式出现）。T15 必须在评审详情页**挂载 `ImpactPanel` 并接 `fetchCommitImpact`**，且**用测试确认它真被渲染**（而非仅人眼冒烟）。
  - **⭐ 降级语义不同构（勿混）**：影响面接口**恒 200**（`impact IS NULL` → 合成 `level:'unavailable'` + `reason:'尚未计算'`），而 diff 接口 svn 不可达时 **503**。同页并存时，别让影响面的 200 掩盖 diff 的 503——评审页需分别呈现两种降级。
  - **⭐ 部署回归（交最终审查，务必在跑 `--profile full` 前处理）**：T7 给 `apps/web` 的 build 加了 `vue-tsc --noEmit` 后，**`ops/Dockerfile.web` 的镜像构建会硬失败**——该 Dockerfile 只拷 `packages/shared` 源码、从不构建它，而 `@kb/shared` 的 `types` 指向被 gitignore 的 `dist/index.d.ts`。实测（移走 `dist`）：`vite build` exit 0、`vue-tsc --noEmit` exit 2（`TS2307: Cannot find module '@kb/shared'`）。修法：镜像内先构建 shared（或改用 `pnpm -r build`，兄弟 `Dockerfile.node` 就是这么做的）。影响：本地 `pnpm -r build`/测试不受影响，仅容器路径。
  - **⭐ 同类残留（M-1 未覆的边缘）**：`impact-rows.ts` 的 `callersNote` 仍裸读 `file.callers.length`，而 `ImpactPanel.vue` 对每个文件**无条件**调它；`files` 是数组但元素内 `callers` 非数组时**渲染期抛错**（打掉整个评审页）。需与 `files`/`symbolCount` 同级加固并补用例。

## 3. 通知

- [x] 3.1 渠道抽象 NotifierChannel + 企微/钉钉/邮件三实现（凭据加密复用）+ 站内信兜底
  - **⭐ 后续任务必办（T9/T10/T16）**：① 渠道 test 端点**限速**归 7.1（须显式含 `POST /admin/projects/:id/channels/:kind/test`）；② **email 未实现 STARTTLS**，`secure:false` 时 base64 凭据走**明文 TCP** → 归 6.3 手册 + UI 警告（注：不能在 `verifyConfig` 里加警告文案——它返回非 null 即「渠道不可用」，会直接判死明文 SMTP 渠道）；③ worker 的内联 INSERT（`watch-worker.service.ts`）改用 `@kb/shared` 的写入面（否则三份写入 SQL）；④ 「send 抛错 → 站内信真被调用」这条**生产接线在 T10 之前不存在**，需 T10 用测试确认；⑤ 管理端「enabled 前强制一次成功 test」归 T16。
  - **⭐ 本轮引入的诊断性回归（交最终审查）**：`channel-test.runner.ts` 的异常折叠把非 `ChannelSendError` 的诊断**整个丢弃**（通用文案进 warn、底层原因哪里都没记）。触发场景恰是管理员用该端点诊断的典型错配：`fetch` 被拒（DNS/TCP/超时）与 `res.json()` 遇 HTML。修法：保留通用响应，同时按 debug 级记录**已消毒且抹凭据**的原始错误。
  - 其余记账：`inbox.ts` 的 `link === null ? null : clip(link)` 对 `undefined` 会抛（类型调用方不可达，稳妥写法 `link ? clip(...) : null`）；`wecom.channel.ts`/`dingtalk.channel.ts` 各有一处注释仍写「错误带 errcode/errmsg」（已被代码推翻）；`body` 在 TEXT 列上仍按 1000 截断（与 worker 口径对齐，T16 读取面需知）。
- [ ] 3.2 聚合渲染（同批 revisions 一条 markdown，含影响面摘要与评审链接）+ 订阅过滤（项目/路径 pattern）+ 夜间静默
- [ ] 3.3 LLM commit 摘要（可选，失败降级原始 message）

## 4. 评审工作流

- [x] 4.1 数据模型：reviews / review_comments（含 source 字段区分人工/AI）/ subscriptions；路由规则表
- [ ] 4.2 评审状态机服务（pending→reviewing→approved/rejected，权限校验：仅指派人/admin）+ 自动建评审 + 结果通知提交人
- [ ] 4.3 行级评论 API 与前端（复用 diff 组件，评论锚定行）
- [ ] 4.4 路由规则引擎（pattern→评审人）+ 超时提醒（delayed job，可升级）
- [ ] 4.5 前端：评审列表/详情页、订阅设置页、通知中心

## 5. AI 初审

- [ ] 5.1 AIReviewer provider 接口 + llm-rag 实现（diff+impact+buildContext，8k 预算，结构化 Finding）
- [ ] 5.2 claude-headless 实现（claude -p --output-format json + codegraph MCP + 代理/认证配置化）+ 健康检查与自动回退
- [ ] 5.3 AI 意见落 review_comments（source=ai，引擎名标注）；AI 无状态变更权的权限测试

## 6. 验证与收尾

- [ ] 6.1 集成测试：svnadmin 临时仓库模拟多提交（hook+轮询两路）→ 聚合通知 → 评审闭环 → 超时提醒
- [ ] 6.2 FGV100 真实提交全闭环实测（含 AI 初审两种引擎各一次）
- [ ] 6.3 文档：评审流程指南、通知配置手册（企微/钉钉/邮件）、AI 引擎配置与边界说明

## 7. 项目级配置面（范围扩展，2026-09-18 经用户确认追加）

> 原计划《全局约束》白名单第 11 项声明可改 `apps/api/src/projects/{dto,view,service}`，但原 22 个任务无一认领；而 `commit-watch-notify` 的「间隔项目级可配」「静默时段」、`code-review-workflow` 的「时限与提醒渠道项目级可配」「自动评审开关」等 SHALL 要求依赖该配置面，T4 亦查出 hook token 无配置入口。

- [ ] 7.1 项目级配置读写：扩展 `PATCH /admin/projects/:id`（watch 间隔钳位 [10,86400] / 静默时段 / 自动评审 / 默认评审人 / 评审时限与升级 / AI 引擎与开关 / hook token 由管理员提供且长度 ≥16、只回掩码）；同步 `toViewRow`、`toProjectView` 与 DTO 三处投影；`/api/hooks/` 增加限速
