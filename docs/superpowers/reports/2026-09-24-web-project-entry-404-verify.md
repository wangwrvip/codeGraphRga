# web-project-entry-404 验证报告（verify，full 模式）

- 日期: 2026-09-24
- verify_mode: full（scale 判定：6 任务 > 3 阈值；scale 统计 21 文件含 .comet 流程状态，实现区间实际 9 文件 / +167−14）
- base-ref: 73bfd84（tweak 开启提交，无 plan 文件）｜ 验证时 HEAD: c5adddd
- 前序证据链: 逐任务提交 20e3494→221c2d6 + 证据提交 8c30eb2/7c6daa6 + 升级判定记录 c5adddd → build guard 全 PASS（全仓 `pnpm -r build`，phase→verify）
- 降级说明: 本 change 为 tweak 预设——无 Design Doc、无 delta spec（proposal 明示不改变既有 capability 验收场景），检查项 3/4/6 相应退化记录，不构成缺失

## Summary

| 维度 | 状态 |
|---|---|
| Completeness | tasks 6/6 勾选、0 残留；无 delta spec（by design，无验收场景欠账） |
| Correctness | proposal 两项目标全满足（新鲜证据：单测 1029/1029 + web build exit 0 + 404 同形当日复核） |
| Coherence | 实现与 openspec design.md ①②逐项一致；接线 spec 符合仓内 wiring-spec 先例 |

**0 CRITICAL / 0 WARNING / 0 SUGGESTION** — 通过，可进入归档。

## 检查项明细（full 模式 7 项）

1. **tasks.md 全部完成** ✅ 6/6 `[x]`、0 `[ ]`（2026-09-24 grep 实证 6/0）。
2. **符合 design.md 高层设计** ✅ ①操作列拆分——列对全员渲染、导入/同步 `<template v-if="isAdmin">`、详情无条件（ProjectListView.vue）；②统一空态——ProjectNotFound（el-result 分支，design 许可的两种形态之一）+ 文案「项目不存在」与 REST 404 同形；ProjectDetailView 404 捕获置态、停轮询（首拉不启 timer + 轮询周期 clearInterval 双路径）、网络错误维持既有抛出；三 slug 视图 find-null 置态、不渲染半空布局；历史页两处解析收敛 resolveProject。
3. **符合 Design Doc** — N/A（tweak 预设不产出 Design Doc；本项为 full workflow 检查项）。
4. **能力规格场景全过** — N/A（无 delta spec；proposal「影响」节明示不触及 kb-project-access 等既有 capability 验收场景，归档亦无主 spec 合并动作）。
5. **proposal 目标满足** ✅ 缺口①「详情无入口」：授权用户列表见详情按钮并可进（HTTP 走查：名单内用户 GET /projects 含授权行、GET /projects/6 → 200）；缺口②「直连无反馈」：4 类直连 URL 得「项目不存在」反馈（详情页 404 catch；三 slug 页 find-null；服务端越权与真不存在**逐字同形**，当日复核一致）。
6. **delta spec 与 Design Doc 无矛盾** — N/A（两者皆无，tweak by design）。
7. **关联文档可定位** ✅（降级口径）本 change 无独立 Design Doc/plan；关联使用说明 docs/kb-platform/project-access-guide.md（上一 change 交付，权限模型口径未变）在库且与本变更行为一致。

## 新鲜测试证据（2026-09-24 验证当日，HEAD=c5adddd）

| 项 | 结果 |
|---|---|
| `pnpm test:unit` | **1029/1029 绿**（100 文件；基线 1017 + 新 project-entry-wiring.spec 12） |
| `pnpm --filter @kb/web build` | **exit 0**（vue-tsc + vite；chunk 体积 warning 为既有提示） |
| 404 同形复核 | wushichuan 直连 `/projects/6`（越权）与 `/projects/99999`（不存在）响应逐字一致：`{"statusCode":404,"message":"项目不存在"}` |
| HTTP 级三账号走查（本日早前，代码同一 HEAD） | wangwenrong（名单内）：列表含授权行 + 详情 200；wushichuan（名单外）：列表空 + 直连 404；admin：详情 200 无回归；名单走查后已复原为空 |
| build guard | 全 PASS（全仓 `pnpm -r build`，10 workspace 项目） |

## 非阻断观察项（预存在，非本变更引入）

- BrowseView / CommitDiffView 的 `watch(route.fullPath)` 只重开文件/重取 diff，不重解析 project（跨项目 fullPath 变更会沿用旧 project.id）——预存在行为，本变更未触碰该路径；如需修复归后续小 change。

## 结论

**verify PASS**。Completeness/Correctness/Coherence 三维度 0 CRITICAL/0 WARNING/0 SUGGESTION；升级判定文件数 tripwire 已由用户拍板继续 tweak 轻量流程（记录于 change `.comet/escalation-check.md`）。浏览器交互走查（列表详情按钮 + 4 类直连 URL 空态）随归档确认闸交用户复验。
