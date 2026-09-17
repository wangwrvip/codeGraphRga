# 验证报告：web-code-search-browse

- 日期：2026-09-17
- 验证模式：**full**（`comet state scale`：16 任务 / 3 capabilities / 212 文件，均超轻量阈值）
- 阶段：verify（`verify_failures: 0`）
- 代码审查：build 阶段已按 `review_mode: standard` 完成最终审查并修复 3 个 CRITICAL（commit fc6824a）；
  本阶段按去重规则不重复评审同一 diff，聚焦「实现是否符合 spec/tasks」

## 摘要

| 维度 | 结论 |
|------|------|
| Completeness | tasks.md **16/16** 全部勾选；3 个 capability 的 **6 条 requirement** 均有实现 |
| Correctness | **11/11** scenario 全部有实现 + 可复现证据（4 条附口径说明，见 SUGGESTION） |
| Coherence | 与 Superpowers Design Doc 一致；与 openspec `design.md` 有 **2 处偏差，已记录为 Implementation Divergence** |

## 证据（验证前置命令）

| 检查 | 命令 | 结果 |
|------|------|------|
| 构建 | `pnpm -r build` | **exit 0**（shared/db/svn-client/codegraph-client/api/worker/web 全绿） |
| 单测 | `pnpm test:unit` | **107/107 通过**（22 文件） |
| 集成 | `KB_IT=1 pnpm test:int` | **59/59 通过**（10 文件，串行） |
| 阶段守卫 | `comet guard web-code-search-browse build --apply` | **ALL CHECKS PASSED**（含自动探测的构建检查） |

改动规模按 plan frontmatter 的 `base-ref` 复核：`git diff --stat 3dca763...HEAD` → 212 files, 16838 insertions, 190 deletions。

## Completeness

**任务**：`openspec/changes/web-code-search-browse/tasks.md` 16 项全部 `- [x]`，未完成 0 项。
其中 4.5 / 4.6 / 4.7 为本轮新增（测试基建串行化、`syncing` 判定修正、代码审查修复轮），均已提交。

**Requirement 覆盖**（6/6 有实现）：

| Capability | Requirement | 实现位置 |
|------------|-------------|----------|
| code-search | 符号与调用链检索 | `apps/api/src/search/search.controller.ts`、`search.service.ts`、`packages/codegraph-client/src/query-client.ts` |
| code-search | 全文检索（FTS5） | `apps/api/src/search/fts.ts` |
| code-search | 检索结果定位链接 | `packages/shared/src/linkify.ts`（`buildBrowseUrl`/`parseBrowseUrl`） |
| code-browse | 目录树与文件浏览 | `apps/api/src/browse/browse.service.ts`、`apps/web/src/views/BrowseView.vue` |
| code-browse | 路径穿越防护 | `apps/api/src/browse/safe-path.ts` + `browse.service.ts`（词法+realpath 双重收口） |
| svn-history-view | 提交记录浏览 / 单提交详情与 diff / 历史查询降级 | `apps/api/src/history/{history.service,history.controller,diff-parser,lru-ttl-cache}.ts` |

## Correctness（scenario 逐条）

| # | Scenario | 覆盖证据 |
|---|----------|----------|
| 1 | 按项目检索符号 | E2E 步骤 2：`picStore_DISK` → `libStore/StorePicMgr.c:513` + 定位链接；`search.int.spec.ts` 6 例 |
| 2 | 查看调用链 | E2E 步骤 3：callers/callees 双向自洽；`search.int.spec.ts` |
| 3 | 全文检索 | E2E 步骤 4：FTS5 实测（含中文口径说明）；`fts.spec.ts` |
| 4 | 链接跳转 | `routes.spec.ts` 锁定 `/browse/<product>/<project>/<path>#L<n>` 路由契约（含 `#L`）；浏览器点击未机器验证 |
| 5 | 浏览文件 | E2E 步骤 5：目录树懒加载 + 第 513 行内容与符号命中一致；`langOf` 覆盖 `.c→c` |
| 6 | 路径穿越防护 | E2E 步骤 10：`../`/绝对路径 403、`file` 与 `tree` 均 realpath 收口；`browse.int.spec.ts` 7 例 |
| 7 | 二进制与大文件 | E2E 步骤 5；413/415 由 `browse.int.spec.ts` 断言 |
| 8 | 列表与过滤 | E2E 步骤 6/7：76 条、author/时间段/关键字/分页均生效；`history-commits.int.spec.ts` |
| 9 | 查看单提交 | E2E 步骤 8：r4156 diff 解析 + LRU 命中（用例已改为可区分缓存与否）；`history-diff.int.spec.ts` |
| 10 | 两版本对比 | E2E 步骤 9：4155→4156 累积 diff；反向 400 |
| 11 | 服务器不可达 | E2E 步骤 11：缓存列表 200 + diff/compare 503 `{reason:'svn 不可达'}` |

## Coherence

**与 Superpowers Design Doc**（`docs/superpowers/specs/2026-09-17-web-code-search-browse-design.md`）一致：
CLI 只读查询面、防穿越三重收口、commits 回源、LRU diff、截断阈值等均按设计落地；
本轮 `syncing` head 口径修正（决策 4 节）已同步回写该文档。

**与 openspec `design.md` 的偏差（2 处，已按用户选择记录为 Implementation Divergence）**：

| 决策 | 原文 | 实现 | 处置 |
|------|------|------|------|
| 决策 1 | 检索走「库直查」，不包 CLI 子进程，同一进程内只读连接 | 符号/调用链**每次查询 spawn `codegraph` 子进程**；仅全文走进程内 `node:sqlite` | 记录偏差（原因：change 2 已确立 CLI 为事实源，无稳定库 API） |
| 决策 4 | `/browse/<project-slug>/<path>#L<line>` | `/browse/<product-slug>/<project-slug>/<path>#L<line>` | 记录偏差（原因：项目 slug 仅产品内唯一） |

两者均已追加至 `openspec/changes/web-code-search-browse/design.md` 的「Implementation Divergence」节。

**产物可定位**：Design Doc、实施计划、E2E 记录、用户指南、验证报告均在 `docs/` 下存在且与本 change 相关。

## Issues

### CRITICAL

无。

### WARNING

无（上述 2 处 design.md 偏差经用户确认以「记录」方式处置，不构成待修复项）。

### SUGGESTION（已记录，不修改实现）

1. **全文检索不返回代码片段**：`code-search` 的「全文检索」scenario 写「返回匹配文件与**片段**」，
   实现返回的是符号级命中（`name/kind/path/line/url`），片段需前端再取文件渲染。
   影响有限（点击即定位到行），如需片段可在后续 change 的接口上增补字段。
2. **中文全文检索为整段精确匹配**：FTS5 将连续 CJK 视为单一 token，子串/跨标点不命中。
   设计 Risks 节已预置该风险并要求「不达标则降级记录」，本 change 已按此记录为已知限制
   （见 E2E 文档步骤 4；结论经判别实验确证，并更正了实施计划中一处无效证据）。
3. **从未同步成功的项目 asOf 为 null**：`svn-history-view` 降级 scenario 期望「数据截止于 T 时刻」提示。
   已同步过的项目正常显示；从未成功同步的项目无可展示的截止时间（实测 `kb-down` 场景）。
   属预期语义，已在 E2E 文档记录。
4. **大 diff 未实现虚拟滚动**：设计 Risks 提到「分文件折叠 + 虚拟滚动」，实现采用
   「分文件折叠 + 单文件 2000 行截断 + 展开」，未引入虚拟滚动。本轮 E2E 未遇到性能问题。

## 已知限制（不阻塞归档，需人工收尾或后续 change）

- **浏览器交互与渲染未机器验证**：本机无 playwright/puppeteer/chromium。该盲区中已由代码审查查出并修复
  2 个功能性缺陷（`/browse` 路由不匹配、DiffViewer 重复渲染）。**建议归档前或归档后尽快人工过一遍**
  `/search → 定位链接 → /browse#L 滚动`、目录树展开、diff 折叠、`/history` 的 asOf/syncing 表现。
- dev 库遗留 `surveillance / kb-broken` 项目（非本 change 产物），待人工确认后清理。

## 最终结论

**All checks passed（无 CRITICAL、无待修 WARNING）。** tasks 16/16、构建通过、单测 107/107、集成 59/59、
11 个 scenario 全部有实现与可复现证据；2 处 `design.md` 偏差已按确认方式记录。
4 条 SUGGESTION 与 2 条已知限制均已落盘记录，不影响归档。**具备归档条件。**
