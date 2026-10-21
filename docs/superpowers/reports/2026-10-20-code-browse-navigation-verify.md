# code-browse-navigation 验证报告（Verify）

- change：`code-browse-navigation`（workflow: full / Classic）
- 阶段：Verify（`verify_mode: full`）
- 日期：2026-10-20；产物语言：zh-CN
- 分支：`feature/20261020/code-browse-navigation`（`bound_branch`；本阶段不处理分支，`branch_status` 保持 `pending`）
- HEAD：`b70417f`（`fix(web): 浏览页区分文件不存在与目录失败并增加加载态`）
- 验证基线：`base-ref 8d44ccb2dbe90c136a4a9c74749816b9cc66dd57`；提交区间 26 文件 +2873/−52，其中实现 4 文件（`ProjectFileTree.vue` +365、`BrowseView.vue` +206、`ProjectDetailView.vue` +5/−2、`project-browse-wiring.spec.ts` +284），其余为 Comet/OpenSpec/Superpowers 产物

## 1. 结论

**PASS。** full 模式 7 项检查全部通过；delta spec 的 4 个 requirement / 18 个场景均有实现与可复核证据；改动规模（> 8 文件、任务 19 个）按规则为 full 验证。构建期已完成 standard 模式代码审查闭环（最终审查 → 1 轮修复 → 限定范围复评 8/8 PASS），无 CRITICAL/IMPORTANT 遗留，`verify_failures=0`。分支状态按协议保持 `pending`，由 `/comet-archive` 统一收尾。

## 2. full 模式 7 项检查

| # | 检查项 | 结果 | 证据 |
|---|--------|------|------|
| 1 | tasks.md 全部任务已完成 | PASS | `openspec/changes/code-browse-navigation/tasks.md`：`- [x]` 19 条，`- [ ]` 0 条；plan 的 19 个 `comet-task-ref` 与 tasks.md ID 一一对应（build 守卫已校验 `plan task mapping is valid`） |
| 2 | 实现符合 `openspec/changes/.../design.md` 高层决策 | PASS | 树内滚下沉到组件（过滤框固定 + `.tree-scroll` 限高）、`locate` 逐级展开/高亮/滚动、面包屑分段链接、目录视图复用 `/tree` 四组决策逐条落地（见 §4） |
| 3 | 实现符合 Design Doc（`docs/superpowers/specs/2026-10-20-code-browse-navigation-design.md`） | PASS | §3 总体方案、§4 详细设计（`locate` 有界等待、`loadSeq`/`locateSeq` 双序号、`normalizeProjectPath` 唯一坐标系）、§5 边界、§6 测试策略全部对应最终代码；frontmatter `comet_change: code-browse-navigation`；§5 一处措辞与最终实现有已接受偏差（见 §6 S-1） |
| 4 | 能力规格场景全部通过 | PASS | 18/18 场景有对应用例或源码断言，映射见 §4 |
| 5 | proposal.md 目标已满足 | PASS | ①树有独立滚动区且两页一致；②打开路径后树自动定位（含深层直达）；③`file-head` 各级目录可点并定位；④目录视图补齐（原需求「定位对应位置」的配套能力，proposal 已列） |
| 6 | delta spec 与 Design Doc 无矛盾 | PASS | 无 Spec Patch（build 阶段 spec 零改动）；4 个 requirement 与 Design Doc §3/§4 一一对应。唯一措辞分歧已由本轮确认并记录（§6 S-1），不再触发 Spec 漂移决策点 |
| 7 | `docs/superpowers/specs/` 关联设计文档可定位 | PASS | `docs/superpowers/specs/2026-10-20-code-browse-navigation-design.md`（374 行，frontmatter 三字段齐备） |

## 3. 验证证据（本轮重跑，fresh）

| 命令 | 结果 |
|------|------|
| `pnpm test:unit` | `Test Files 118 passed (118)` / `Tests 1276 passed (1276)` / `Duration 11.40s`，退出码 0 |
| `pnpm --filter @kb/web build`（`vue-tsc --noEmit && vite build`） | `✓ built in 6.44s`，退出码 0；仅有既有的大 chunk 警告（非本 change 引入） |
| `pnpm vitest run apps/web/src/views/project-browse-wiring.spec.ts` | 48 passed（含在 1276 内；build 修复轮后复评时已单独跑过） |
| `git status --short` | 除 `.npmrc`（既有、与本 change 无关）与 Comet 状态/检查产物外无源码改动；HEAD 即被验证的最终态 |
| `git diff --stat 8d44ccb..HEAD` | 见报告头；实现仅 4 个文件，未越界触碰 `products/` 或其它模块 |

浏览器走查（build 阶段 Task 5 Step 5，commit `1b04fc76`）：六个场景在真实页面上全部符合——深层文件直达 `config-F3X26Q-…` 行 `rect.top=721`（视口 117–747）、`scrollTop=14528`；`Makefile` `scrollTop=16452`；已可见文件 `scrollTop=0`；面包屑末段重定位 `scrollTop=14528` 且 URL 不变；`window.scrollY` 与 `.pane.scrollTop` 全程为 0；树内点击目录/文件与箭头行为符合预期。

## 4. 场景 → 证据映射（4 requirements / 18 scenarios）

### Requirement 1：文件树独立滚动（3）

| 场景 | 实现证据 | 测试/走查 |
|------|----------|-----------|
| 展开多级目录只滚动树 | `ProjectFileTree.vue:380` `.tree-scroll { max-height: 70vh; overflow-y: auto; }`；过滤框在滚动容器之外（模板 `:3`、`:8`） | `project-browse-wiring.spec.ts`「文本展示面限高内滚」块；build 期浏览器走查 |
| 两页各自只有一层滚动 | 组件自带唯一滚动层；`ProjectDetailView.vue:567` 的 `.tree-box` 已移除 `max-height/overflow`；浏览页 `.pane` 独立限高（`BrowseView.vue:307`） | 同上；浏览器走查两页 |
| 滚轮作用于树内部 | 原生容器滚动，无页面级滚轮监听；`window.scrollY` 走查为 0 | 浏览器走查 |

### Requirement 2：打开路径后树自动定位（6）

| 场景 | 实现证据 | 测试/走查 |
|------|----------|-----------|
| 直接访问文件 URL | `BrowseView.vue:157` 调 `locate(p)`；`ProjectFileTree.vue:312-371` 逐级 `expand` → `setCurrentKey`（`:349`）→ `waitForRowRendered` → `waitForTreeSettled` → `scrollRowIntoView`（`:356-366`） | 「文件树定位能力」块（断言定位顺序/取消/有界等待）；浏览器深层直达用例 |
| 直接访问目录 URL | `locate` 返回 `!leaf` → `loadDir`（`BrowseView.vue:159-164`）；`locate` 对目录目标也展开（`ProjectFileTree.vue:340-347`） | 断言块 + 浏览器走查 |
| 目录目标展开以显示子项 | 同上 `:340-347`（`expand()` 或 `waitForExpand`） | 断言块 |
| 树内切换文件后重新定位 | `watch(() => route.fullPath, ...)`（`BrowseView.vue:141`）；树行点击 `router.push`（`ProjectFileTree.vue:113-115`） | 断言块 + 浏览器树内切换 |
| 过滤关键字遮挡目标节点 | `locate` 入口先 `filterKw.value = ''`（`ProjectFileTree.vue:318`） | 断言块 |
| 定位失败不影响浏览 | `locate` 全程 try/catch 返回 `null`（`:368-370`）；`loadNode` 失败 `resolve([])`（`:104-108`）；`openFromRoute` 在 node 为 null 时按 404 兜底分流（`BrowseView.vue:168-176`） | 断言块（catch 返回 null、无 `throw`）；403/413/415 不落目录视图的块内不变式 |

### Requirement 3：文件头路径分段链接（3）

| 场景 | 实现证据 | 测试/走查 |
|------|----------|-----------|
| 多级路径逐段可点 | `pathSegments`（`BrowseView.vue:113-120`）；模板 `:35-39`：非末段渲染 `<a class="crumb" @click="gotoDir">` | 「项目详情页 GitHub 化接线」块；浏览器走查 |
| 点击目录段跳转目录视图 | `gotoDir` 只换路由前缀（`BrowseView.vue:289-291`），路由变化触发 `openFromRoute` → `locate` + `loadDir` | 断言块 + 浏览器走查（URL 变 `src/router`、右侧目录视图、左侧高亮） |
| 根级文件不产生空链接 | 单段路径时 `i === parts.length - 1`，只渲染 `<b class="crumb-current">`，不产生 `<a>` | 断言块；模板结构性保证 |

### Requirement 4：目录浏览视图（6）

| 场景 | 实现证据 | 测试/走查 |
|------|----------|-----------|
| 目录视图列出子项 | `loadDir` 拼 dirs+files（`BrowseView.vue:247-250`，后端保证目录在前）；模板 `.dir-list/.dir-row`（`:56-62`） | 「目录浏览视图」块（`dirs` 在前、`size: f.size`） |
| 从目录进入更深目录或文件 | `openEntry` → `router.push`（`BrowseView.vue:284-286`），再由 `openFromRoute` 按 `leaf` 分流 | 断言块（`openEntry` 关键 token）+ 浏览器走查 |
| 树内点击目录行进入目录视图 | `onNodeClick` 统一导航 `/browse/...`（`ProjectFileTree.vue:113-115`），与详情页共用组件 | 断言块「树行点击契约」 |
| 展开箭头只展开或收起 | `:expand-on-click-node="false"`（模板 `:18`）；箭头走 el-tree 内部展开，不触发 `node-click` | 断言块（`expand-on-click-node` 为 false、`onNodeClick` 不含 `data.leaf` 分支） |
| 空目录 | `el-empty description="目录为空"`（`BrowseView.vue:55`）；目录失败走独立 `dirErr` 分支 | 断言块 |
| 目录路径不回退成文件请求 | 树可用时 `node.leaf === false` → 直接 `loadDir`，`loadDir` 块内不含 `/file`（`BrowseView.vue:244`） | 断言块「目录取数走 /tree … 目录分支不得调 /file」；定位失败兜底见 §6 S-2 |

## 5. 代码审查记录（build 阶段，standard 模式）

- **最终整分支审查**（opus，`.superpowers/sdd/2026-10-20-code-browse-navigation/final-review-report.md`，20.7 KB）：0 Critical、5 Important（I-1 双 404 文案错位、I-2 定位期间显示空态、I-3 `locate` 不可取消、I-4 非规范路径定位失效、I-5 根层等待预算过短、I-6 关键不变量未被断言）+ 8 Minor。
- **修复轮 1/1**（commit `0fc1df1`、`b70417f`，仅 3 文件 +270/−70）：修 I-1..I-6、M-1（`loadNode` 失败收口）、M-3（断言松紧）；建议 5（element-plus 版本锚点注释）一并落地。M-2/M-4/M-5 按 Ruling 6 接受不修。
- **限定范围复评**（`final-fix-review.md`）：I-1～I-6、M-1、M-3 共 **8/8 PASS**；未发现新 Critical/Important、新竞态、死循环或未处理 rejection；新发现 2 条 Minor（N-1 过期检查计数断言偏松、N-2 I-1/M-1 行为未被断言钉住），按 Ruling 7 接受不修（均为断言强度问题，非行为缺陷）。
- 本轮 verify 未重复评审 build 已审过且未变化的 diff（skill 去重要求）。

## 6. 已接受的偏差与遗留

| 编号 | 级别 | 内容 | 接受理由 / 影响范围 |
|------|------|------|---------------------|
| S-1 | SUGGESTION | Design Doc §5 表格「目录路径不存在」一行写「`/file` 404 → `/tree` 404 → 目录视图展示「目录加载失败」」，最终实现改为 `kind='none'` + `fileErr='文件不存在'`（`BrowseView.vue:173-176`，I-1 修复要求）。显式目录（树判定为目录）的 404 仍显示「目录加载失败」（`:159-164`）。 | 两种文案分别对应「路径根本不存在」与「确认是目录但加载失败」，语义更准确；delta spec 场景「定位失败不影响浏览」允许「展示既有错误提示」。不改 design doc 正文，以本表记录实现偏差。 |
| S-2 | SUGGESTION | 「目录路径不回退成文件请求」在**定位失败**（根层超时或 `/tree` 请求失败、`locate` 返回 `null`）时，会先发一次 `/file` 探测再发 `/tree`。正常路径（树可用）零 `/file` 调用。 | 该探测只用于区分文件/目录，`/file` 对目录返回 404 后立即转入目录视图，不会渲染「文件不存在」，也不进入文件视图。扫描型断言已钉住 `loadFile` 只调 `/file`、`loadDir` 只调 `/tree`。 |
| N-1 | Minor（遗留） | `spec:208` 只要求过期检查 `>= 6`，实现有 8 处；删掉滚动前两处检查测试仍绿。 | 行为已由复评人工确认正确；补断言属测试强度改进，不阻塞。 |
| N-2 | Minor（遗留） | I-1 双 404 文案与 `loadNode` catch 无定向断言。 | 同上；已在 Ruling 7 记录，若未来回归优先补这两条断言。 |

无 CRITICAL / IMPORTANT 遗留，无需要用户裁决的 WARNING。

## 7. 局限与说明

1. **修复后未做浏览器复测**：最终修复轮（`0fc1df1`、`b70417f`）之后，本机 dev 环境 API 返回 `401 {"statusCode":401,"message":"未登录"}`（无可用登录态，且不得读取/输出凭据），8080 端口是旧镜像容器，无法作为最终代码的验证环境。因此修复后的行为证据依赖：48 条源码接线断言（含 8 处过期检查、三态返回、双 404 文案恢复等块内不变式）、1276 条单测、web 构建通过，以及复评对最终态的逐行核对。修复的核心滚动逻辑（`waitForTreeSettled` / `hasRunningExpandTransition` / `rowContentEl`）未被修复轮改动。
2. **`comet handoff <change> --hash-only` 不可用**：CLI 报 `OpenSpec must expose dependency edges for every artifact; upgrade to a supported version`。本阶段改为完整读取 proposal/design/delta spec，未影响验证结论；`handoff_hash` 仍为 design 阶段记录值 `57fed9ce…`，与产物未变化（build 期间 spec 零改动）一致。
3. **项目内 Comet Hook 运行时曾落后于 CLI**：`comet doctor` 报 `hook runtime: outdated`，旧版打包 Router 不识别 CLI 0.4.5 写入的 `check_epoch` 字段，把「验证报告写入」误判为 `standard Superpowers artifact state is incomplete`。已按 `comet doctor --repair --scope project` 更新项目内 Hook/Skill 运行时（`.claude/skills/comet/scripts/comet-hook-router.mjs`、`.claude/rules/comet-workflow-guard.md`、`.claude/settings.local.json`），修复后同一写入路径放行。该修复属工具链对齐，不改变业务实现。
4. **`.vue` 无渲染单测**是本仓既有约束（`project-browse-wiring.spec.ts` 文件头已说明），DOM 行为以源码断言 + 浏览器走查双证据覆盖；`element-plus` 2.14.x 的 DOM 假设已写入组件头注释并在升级时要求复核。
5. 本报告只记录证据，不修改实现、tasks、delta spec 或 Design Doc；`branch_status` 保持 `pending`，分支收尾由 `/comet-archive` 负责。
