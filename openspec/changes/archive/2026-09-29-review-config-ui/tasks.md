# Tasks: review-config-ui

## 1. web 端实现

- [x] 1.1 `apps/web/src/api.ts` 新增 `updateProjectReviewConfig(projectId, body)` helper（镜像 `updateProjectAiConfig`，body 为 `{ autoReview?, reviewTimeoutHours?, reviewEscalateHours? }`）
- [x] 1.2 `apps/web/src/views/ProjectDetailView.vue` 管理卡「评审人设置」块之前新增「自动评审」配置块：`el-switch` + 评审时限/升级时限两个 `el-input-number`（清空=null）+ 保存按钮；draft ref 首次初始化（`aiCfgInit` 同款 watch 模式）；保存走 `updateProjectReviewConfig`，成功/失败提示同 `saveAiCfg`；提示文案含「已有提交不追溯，可在历史页手动加入」与「时限留空用默认」

## 2. 测试与验证

- [x] 2.1 `apps/web/src/views/project-entry-wiring.spec.ts` 补断言：`自动评审` 配置块存在、switch/时限输入绑定 `rvCfg.*`、保存调用 `updateProjectReviewConfig`；定向 spec 通过
- [x] 2.2 全量 `pnpm test:unit` 通过 + `pnpm --filter @kb/web build` 成功
