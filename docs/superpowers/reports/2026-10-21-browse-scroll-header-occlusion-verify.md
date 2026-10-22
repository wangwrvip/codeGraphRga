# browse-scroll-header-occlusion 验证报告（Verify）

- change：`browse-scroll-header-occlusion`（workflow: hotfix / Classic）
- 阶段：Verify（`verify_mode: full`，由 `comet state scale` 的 full 建议覆盖 hotfix 默认 light）
- 日期：2026-10-21；产物语言：zh-CN
- 分支：`hotfix/20261021/browse-scroll-header-occlusion`（`bound_branch`；`branch_status` 保持 `pending`）
- HEAD：`e837f42`（`chore(comet): 补充 browse-scroll-header-occlusion 的 hotfix 产物`）
- 验证基线：`8d7d330`（分支创建点）；提交区间 15 文件 +604/−43，其中实现 2 文件（`BrowseView.vue`、`project-browse-wiring.spec.ts`），其余 13 文件为 Comet/OpenSpec 产物

## 1. 结论

**PASS。** 根因已在结构层消除（`.file-head` 不再是滚动容器的 sticky 子元素），RED → GREEN 证据完整，全量单测与 web 构建均通过。`review_mode: off`（hotfix 默认）不派发自动代码审查，已在 §5 记录跳过原因。

## 2. 规模评估与模式覆盖

`comet state scale browse-scroll-header-occlusion`：

| 维度 | 计数 | 阈值 | 结论 |
|------|------|------|------|
| Tasks | 12 | > 3 | 触发 |
| Delta spec 能力 | 1 | > 1 | 未触发 |
| Changed files | 15 | > 8 | 触发（含 13 个 Comet 产物） |

脚本推荐 `full`，hotfix 默认 `light` 未被自动覆盖，按 `comet-verify` Step 1 的覆盖机制手动设置 `verify_mode full` 并按完整验证路径执行。`handoff_hash=null`（hotfix 跳过 design 阶段，无交接包），因此 proposal/design/tasks/delta spec 全部按原文读取，未走 hash 跳过优化。

## 3. RED → GREEN 证据（Task 1/2）

### RED（修改实现前）

先把 `project-browse-wiring.spec.ts` 中钉住旧行为（单层滚动 + sticky）的断言改为钉住新契约，实跑：

```text
$ pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts
 ❯ apps/web/src/views/project-browse-wiring.spec.ts:147:23
    147|   expect(browseSrc).toMatch(/\.pane \{[^}]*max-height: 80vh;[^}]*dis…
       |                       ^
 Test Files  1 failed (1)
      Tests  1 failed | 47 passed (48)
```

失败原因即新契约未满足：`.pane` 仍是 `overflow-y: auto` 的单层滚动容器。不是环境问题，也不是断言写错（同文件其余 47 条通过）。

### GREEN（改造 `BrowseView.vue` 后）

```text
$ pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts
 ✓ apps/web/src/views/project-browse-wiring.spec.ts (48 tests)
 Test Files  1 passed (1)
      Tests  48 passed (48)
```

## 4. full 模式 7 项检查

| # | 检查项 | 结果 | 证据 |
|---|--------|------|------|
| 1 | tasks.md 全部任务已完成 | PASS | `openspec/changes/browse-scroll-header-occlusion/tasks.md`：`- [x]` 12 条，`- [ ]` 0 条 |
| 2 | 实现符合 change `design.md` 高层决策 | PASS | `.pane` = `max-height: 80vh; display: flex; flex-direction: column; overflow: hidden`；`.pane-body` 是唯一滚动层（`flex: 1; min-height: 0; overflow-y: auto`）；`.file-head` 移除 `position/top/background/z-index`，加 `flex: none` + `border-bottom`；`showHead` 计算生效 |
| 3 | 实现符合 Design Doc | N/A | hotfix 预设跳过 design 阶段，无 `docs/superpowers/specs/` Design Doc；change 内 `design.md` 已按决策逐条落地（见 #2） |
| 4 | 能力规格场景全部通过 | PASS | delta spec 的 MODIFIED「目录树与文件浏览」4 个场景：浏览文件 / 路径穿越防护 / 二进制与大文件沿用既有断言与实现；新增「长内容滚动不被文件头遮挡」由新断言钉住（`.pane` 不再 `overflow-y: auto`、`not.toMatch(position: sticky)`、模板中 `file-head` 先于 `.pane-body`） |
| 5 | proposal.md 目标已满足 | PASS | 内容不再被 header 覆盖（裁剪线移到 header 下沿）；header 恒可见；20px 卡片留白不再被 `top: 0` 吃掉；`#L` 锚点由 `scrollIntoView` 自动落到最近滚动祖先 `.pane-body`；未改后端/路由/delta spec 验收场景 |
| 6 | delta spec 与 design.md 无矛盾 | PASS | 两者对「固定头 + 独立滚动体」的描述一致，无 Spec Patch、无漂移 |
| 7 | `docs/superpowers/specs/` 设计文档可定位 | N/A | 同 #3 |

## 5. 验证证据（本轮重跑，fresh）

| 命令 | 结果 |
|------|------|
| `pnpm test:unit` | `Test Files 118 passed (118)` / `Tests 1276 passed (1276)`，退出码 0 |
| `pnpm --filter @kb/web build`（`vue-tsc --noEmit && vite build`） | `✓ built in 6.57s`，退出码 0；仅既有大 chunk 警告（非本 change 引入） |
| `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts` | RED 1 failed → GREEN 48 passed |
| 根因消除检查 | `grep -n "position: sticky\|overflow-y" apps/web/src/views/BrowseView.vue` → 仅 `BrowseView.vue:320 .pane-body { … overflow-y: auto; }`，`.file-head` 已无 `position: sticky` |
| 安全检查 | diff 仅限模板结构、CSS 与测试断言；无硬编码密钥、无新增 `v-html` 来源、无接口或权限变更 |
| 代码审查 | `review_mode: off`，按 hotfix 默认跳过自动 code review；未改业务逻辑分支（仅 DOM 结构与样式），风险面为布局回归，由上述测试与构建覆盖 |

## 6. 范围与非目标

- 实际改动 2 个文件，低于 hotfix 的文件数 tripwire（> 4）。
- `DiffViewer.vue` 的按文件 `sticky` 明确未改：多文件 diff 中每个文件头承担「当前正在看哪个文件」的职责，属于设计意图（proposal 已记录）。
- 未触碰 `products/` 数据区、后端、路由与文件树。

## 7. 局限与说明

1. **未做修复后浏览器复测**：本机 docker 镜像由用户自行构建，当前运行的镜像仍是修复前代码；本轮以源码断言、1276 条单测与构建作为自动化证据。视觉验收（滚动时行在文件头下沿被裁切、`#L` 锚点定位）建议在用户重新构建镜像后走查一次。
2. **`.npmrc` 为既有无关改动**，未纳入任何提交；`.comet/` 状态文件与 `.comet/checks/` 为流程产物，由归档提交统一收尾。
3. `branch_status` 保持 `pending`，分支收尾由 `/comet-archive` 在归档提交后处理。
