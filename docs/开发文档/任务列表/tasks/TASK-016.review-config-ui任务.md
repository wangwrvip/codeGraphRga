# TASK-016 review-config-ui

> 本页是历史归档的登记页；完整原文见 `../res/TASK-016/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-016 |
| 日期 | 2026-09-29 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `openspec/changes/archive/2026-09-29-review-config-ui` |
| 证据 | `任务列表/res/TASK-016/` |

## 概要

自动评审开关与评审时限是项目级配置（`PATCH /admin/projects/:id` 后端早已支持），但管理端一直没有入口，只能手打 curl/控制台 fetch。2026-09-29 服务器上 fgv100 的 r4164 触发了提交通知却未自动建评审，根因正是 `auto_review` 建库默认 false 且无处可开。项目详情页管理卡已有「AI 初审」「可访问用户」「评审人设置」，评审链路三件套（触发开关 → 指派名单 → 时限催办）唯独缺最上游的触发与时限入口。

## 范围

- 项目详情页管理卡新增「自动评审」配置块（置于「评审人设置」之前）：
- `el-switch` 自动评审开关（draft 本地副本，`aiCfgInit` 同款首次初始化，防 5s 轮询覆盖）
- 评审时限 / 升级时限两个 `el-input-number`（小时；清空即 null=回落默认）
- 保存按钮 → `PATCH /admin/projects/:id`，成功提示、失败报错（范式与 AI 初审设置一致）
- `apps/web/src/api.ts` 新增 `updateProjectReviewConfig` helper（镜像 `updateProjectAiConfig`）
- `project-entry-wiring.spec.ts` 补新配置块的结构性断言

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
