# browse-crumb-project-link 验证报告（Verify）

- change：`browse-crumb-project-link`（workflow: tweak / Classic）
- 阶段：Verify（`verify_mode: full`，因创建 delta spec 按 tweak 规则显式设置）
- 日期：2026-10-21；产物语言：zh-CN
- 分支：`tweak/20261021/browse-crumb-project-link`（`bound_branch`；`branch_status` 保持 `pending`）
- HEAD：`304255c`（`chore(comet): 补充 browse-crumb-project-link 的 tweak 产物`）
- 验证基线：`81ecb6b`（新分支创建点）；提交区间 15 文件，其中实现 2 文件（`BrowseView.vue`、`project-browse-wiring.spec.ts`），其余 13 文件为 Comet/OpenSpec 产物

## 1. 结论

**PASS。** 面包屑首段已渲染项目 slug 并链接到 `/projects/<project.id>`；delta spec 的 4 个场景均有实现与断言。`review_mode: off`（tweak 默认）跳过自动代码审查，原因见 §5。

## 2. RED → GREEN 证据

### RED（修改实现前）

在 `project-browse-wiring.spec.ts`「文件头路径面包屑按 / 分段」块先加新断言，实跑：

```text
$ pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts
 ❯ apps/web/src/views/project-browse-wiring.spec.ts:95:23
     95|     expect(browseSrc).toMatch(/<router-link v-if="project" :to="projec…
        |                       ^
 Test Files  1 failed (1)
      Tests  1 failed | 47 passed (48)
```

失败原因即 `BrowseView.vue` 尚无项目段 router-link（新契约未满足），非环境问题。

### GREEN（实现后）

```text
$ pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts
 ✓ apps/web/src/views/project-browse-wiring.spec.ts (48 tests)
 Test Files  1 passed (1)
      Tests  48 passed (48)
```

## 3. full 模式 7 项检查

| # | 检查项 | 结果 | 证据 |
|---|--------|------|------|
| 1 | tasks.md 全部任务已完成 | PASS | `tasks.md`：`- [x]` 9 条，`- [ ]` 0 条 |
| 2 | 实现符合 change `design.md` | PASS | `projectUrl = project ? /projects/${project.value.id} : ''`；`.crumbs` 首部 `<router-link v-if="project" :to="projectUrl" class="crumb">{{ project.slug }}</router-link>`；路径段分隔符改为无条件渲染 |
| 3 | 实现符合 Design Doc | N/A | tweak 预设跳过 design 阶段，无 `docs/superpowers/specs/` Design Doc；change 内 `design.md` 即实现说明 |
| 4 | 能力规格场景全部通过 | PASS | ①多级路径：首段 `fg100` 由 router-link 渲染，其余段沿用 `gotoDir`/`locate`（既有断言）；②点击项目名：`projectUrl` 指向 `/projects/<id>`；③点击目录段：`gotoDir(s.path)` 未改；④根级文件：分隔符无条件化后为 `fg100/README.md` 两段，无空段 |
| 5 | proposal.md 目标已满足 | PASS | 首段项目名、点击进项目详情、不新增请求（id 复用已加载列表）、路径段行为不变 |
| 6 | delta spec 与 design.md 无矛盾 | PASS | 两者对首段、跳转目标、分隔符的表述一致，无 Spec Patch |
| 7 | `docs/superpowers/specs/` 设计文档可定位 | N/A | 同 #3 |

## 4. 验证证据（本轮重跑，fresh）

| 命令 | 结果 |
|------|------|
| `comet check run … verify -- pnpm test:unit` | exit=0，tier=full，日志 `.comet/checks/67a59b51-…log` |
| `pnpm test:unit` | `Test Files 118 passed (118)` / `Tests 1276 passed (1276)` |
| `pnpm --filter @kb/web build` | `✓ built in 6.71s`，退出码 0（仅既有大 chunk 警告） |
| `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts` | RED 1 failed → GREEN 48 passed |
| 安全检查 | 仅模板/计算属性与断言；无密钥、无接口、无权限变更 |

## 5. 说明

1. **代码审查**：`review_mode: off`（tweak 默认），未派发自动审查；改动为单一展示层接线，风险面由 48 条接线断言 + 1276 条单测 + 构建覆盖。
2. **随提交落盘的既有改动**：提交前工作区已存在用户未提交的 `70vh → 80vh` 调整（`DiffViewer.vue`、`ProjectFileTree.vue`、`ReviewFilesPanel.vue`、`CommitDiffView.vue`、文档与归档产物等）。本次提交按路径暂存，`BrowseView.vue` 与 `project-browse-wiring.spec.ts` 中的 80vh 行随 `tweak:` 提交一并落盘；其余 80vh 改动仍未提交、保持工作区现状。
3. **未做浏览器复测**：本机 docker 镜像由用户自行构建，视觉验收建议在重建镜像后走查 `fg100/src/Makefile` 首段与点击跳转。
4. `branch_status` 保持 `pending`，分支收尾由 `/comet-archive` 在归档提交后处理。
