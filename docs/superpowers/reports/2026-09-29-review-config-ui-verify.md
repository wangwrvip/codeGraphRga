# 验证报告：review-config-ui

- Change: review-config-ui（tweak，workflow=classic）
- 日期：2026-09-29
- 验证模式：full（delta spec 存在，tweak 规则强制；规模评估亦为 full：4 任务 / 1 capability / 16 文件）
- 验证入口：`comet state check review-config-ui verify` PASS；`openspec instructions apply` state=all_done（4/4）

## 摘要记分卡

| 维度 | 结果 |
| --- | --- |
| Completeness（完整性） | 4/4 任务 `[x]`；1/1 delta Requirement 有实现证据 |
| Correctness（正确性） | 1/1 Requirement 覆盖；4/4 Scenario 有实现+结构性断言证据 |
| Coherence（一致性） | design.md 决策全部落实；范式与既有管理卡一致 |

**结论：All checks passed. Ready for archive.**（无 CRITICAL / WARNING / SUGGESTION）

## 新鲜验证证据（本会话显式运行）

| 命令 | 结果 |
| --- | --- |
| `pnpm --filter @kb/web exec vitest run src/views/project-entry-wiring.spec.ts` | 18/18 通过（262ms） |
| `pnpm test:unit` | 114 文件 / 1157 测试全通过（11.51s） |
| `pnpm --filter @kb/web build` | ✓ built in 7.61s（>500kB chunk 警告为既有非阻塞项，与本改动无关） |

## Completeness

- tasks.md 1.1 / 1.2 / 2.1 / 2.2 全部 `[x]`。
- delta spec `specs/code-review-workflow/spec.md` 唯一 Requirement「项目详情页评审配置入口」实现证据：
  - 模板块 `apps/web/src/views/ProjectDetailView.vue:82-97`（「自动评审」标题、el-switch、两个 el-input-number、保存按钮、提示文案）
  - script `ProjectDetailView.vue:239-272`（`rvCfg` draft + init-once watch + `saveRvCfg`）
  - helper `apps/web/src/api.ts:457-462`（`updateProjectReviewConfig` → `PATCH /admin/projects/:id`）

## Correctness（Scenario 逐条）

1. **管理员开启自动评审**：`saveRvCfg` 提交 `{autoReview: rvCfg.value.autoReview, ...}`（`ProjectDetailView.vue:261-265`）→ 成功 `ElMessage.success('自动评审配置已保存')`。后续提交自动建评审为后端既有语义（`review.processor.ts` 的 `auto_review` 门在开启后放行，r4164 根因调查已确认）；不追溯语义在提示文案中明示。
2. **配置评审时限与升级时限**：两值随同一 PATCH 提交；清空时 `?? null` 显式转 null（`ProjectDetailView.vue:263-264`，注释说明 el-input-number 清空可能给 undefined、JSON.stringify 会丢弃 undefined 键）——null=清除项目级覆盖、回落全局默认，升级时限 null 与评审时限相同（后端 `ensureTimeoutJobs` 现状）。
3. **编辑中不被轮询覆盖**：`watch(p)` + `rvCfgInit` init-once（`ProjectDetailView.vue:245-254`），仅首次拿到项目行初始化；wiring spec 钉住 `if \(!v \|\| rvCfgInit\) return;`。
4. **保存失败提示**：`catch` → `ElMessage.error('保存失败（需要管理员权限）')`（`ProjectDetailView.vue:267-268`），不改服务端状态。

测试覆盖按本仓既定纪律（.vue 不做渲染单测，接线由 wiring spec 把守）：`project-entry-wiring.spec.ts:112-123` 8 条断言钉住 switch/两时限绑定、`updateProjectReviewConfig(Number(id), {` 调用、两处 `?? null`、init-once 守卫与 api helper 导出；门控计数测试同步更新为 5 张 canManage 管理卡（`spec:103-110`）。

## Coherence

- design.md「draft + 保存按钮（对齐管理卡既有范式）」：实现逐字对齐 `aiCfg` 范式（draft ref / init-once / saving 标志 / success+error 提示）。
- design.md「不做切换即存」：与实现一致；该偏差（相对最初口头方案的切换即存）已在 design.md 明文记录理由。
- 插入位置：管理卡内「评审人设置」块之前（`ProjectDetailView.vue:82` 位于 `:98` 评审人设置块前）——与 proposal/design 一致。
- 可见性：整块 `v-if="canManage"`（admin ∨ 项目管理员），与后端 PATCH 字段分级一致。
- delta spec 与 design.md 无矛盾（PATCH 语义、null 语义、提示文案三处口径一致）。
- Design Doc（`docs/superpowers/specs/`）：tweak 预设不产出 Design Doc，检查项按 N/A 跳过（tweak 流程预期，非遗漏）。
- 安全检查：diff 仅 UI 配置块 + api helper + spec，无硬编码密钥、无新增 unsafe 操作、无凭据接触。

## 跳过项说明

- Design Doc 一致性比对：tweak 无 Design Doc（流程预期）。
- 渲染级单测：本仓纪律不做 .vue 渲染单测，由 vue-tsc（build 内含）+ wiring spec 承担。

## 归档校验修正（2026-09-29 复核）

首次执行 `comet archive` 时 OpenSpec 校验拒绝：ADDED Requirement 正文缺少规范语气词
（SHALL/MUST）。已按 `archive-reopen` 回 verify 阶段修正 delta spec 措辞（仅加入
MUST 两个语气词，场景与语义零变化），随后重新通过 verify 守卫。
