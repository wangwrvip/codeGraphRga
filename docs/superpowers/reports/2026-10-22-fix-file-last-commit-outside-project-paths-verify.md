# 验证报告：fix-file-last-commit-outside-project-paths

- 日期：2026-10-22
- 验证模式：`full`（`review_mode: standard`）
- 分支：`tweak/20261022/fix-file-last-commit-outside-project-paths`
- 基线：`8d853db4b1e54ca4c457b6d5b6076c28324a0c01`
- 验证时 HEAD：`1a7c49e`

## 1. 验证命令与结果（本次会话重新执行）

| 命令 | 结果 | 证据 |
| --- | --- | --- |
| `pnpm test:unit` | **PASS** — 124 文件 / 1353 测试全通过，exit 0 | 2026-10-22 17:20 运行 |
| `npm run build` | **PASS** — apps/{mcp,worker,api,web} 构建完成，exit 0 | 2026-10-22 17:2x 运行 |
| `comet check run … build --local -- npm run build` | **PASS** — exit 0，tier=full | guard 构建证据 `2026-10-22T09:17:46.791Z` |
| 真实 dev 库断言 | **PASS** — 见 §4 | `psql` 只读查询 |

实现相关提交：`53866a1`、`3daf97f`、`e1d2adc`、`d218e86`；文档/状态并入提交 `1a7c49e`。

## 2. 完整验证检查项

| # | 检查项 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | tasks.md 全部任务完成 | **PASS** | 10/10 为 `[x]`，`comet state task-checkoff` 逐条 PASS |
| 2 | 实现符合 change `design.md` 高层决策 | **PASS** | 最终裁决 §9.5 + §9.6：精确前缀优先（`file-last-commit.ts:147`）、祖先前缀回退（`:97`）、工作副本存在性（`:176`）、回填判据版本与自愈（`file-last-commit-backfill.ts:17,38,124`）、首同步收入工作副本（`svn-sync.processor.ts:184`）、目录列表 grid 对齐（`DirectoryTable.vue:82`） |
| 3 | 实现符合 Design Doc | **N/A / 已记录** | tweak 预设 `design_doc: null`；上一 change 的技术设计 `docs/superpowers/specs/2026-10-21-browse-file-last-commit-design.md` 带 `archived-with` 标记，其 §4.1 的「仅精确前缀」边界已被本次 delta spec 取代（见 §5 的 WARNING） |
| 4 | 能力规格场景全部通过 | **PASS** | 5 个 scenario 均有实现与单测映射，见 §3 |
| 5 | proposal.md 目标已满足 | **PASS** | ① `—` 根因（前缀判定过严）已修；② 补上了回填触发（判据版本 + 首同步）；③ 目录列表「最后提交」列对齐已修；④ 非目标未被触碰 |
| 6 | delta spec 与 design 无矛盾 | **PASS** | `specs/code-browse/spec.md` 与 `design.md` §9.5/§9.6 已在本 change 内同步为「祖先前缀 + 工作副本存在性」，并写明与 history 后缀匹配的**有意差异** |
| 7 | `docs/superpowers/specs/` 关联设计文档可定位 | **PASS（带说明）** | `2026-10-21-browse-file-last-commit-design.md` 存在；属已归档 change，非本 change 的设计文档 |

## 3. 规格场景覆盖

| Scenario | 实现 | 测试 |
| --- | --- | --- |
| 子目录列出文件与目录的最后提交 | `DirectoryTable.vue` + `BrowseService.tree`（未改） | `directory-table.spec.ts`（表头/emit/形状） |
| 未版本化文件显示 `—` | `dt-none` 分支 | `directory-table.spec.ts`「无提交显示 — 且不可点击」 |
| 提交日志过长 | `.dt-msg` 省略号 + `title` | `directory-table.spec.ts`「长日志单行省略并带 title」 |
| 项目分支的祖先提交（含嵌套布局） | `ancestorPrefixes` + `resolveAncestorFallback`；首同步/回填提供 `knownPaths` | `file-last-commit.spec.ts` 用例 ② / 嵌套 describe；`file-last-commit-backfill.spec.ts` 工作副本用例；`svn-sync.processor.spec.ts` 首同步用例 |
| 兄弟分支同名路径不被误收 | 候选前缀 + `knownPaths.has` 收口 | `file-last-commit.spec.ts` 用例 ③④ / 嵌套防误收用例 |

## 4. 真实库与数据修复证据

数据修复口径见 `openspec/changes/fix-file-last-commit-outside-project-paths/data-repair.md`。

| 指标 | 结果 |
| --- | --- |
| `file_last_commits` 总行数 | 371997（基线 314806） |
| fg100（id=9） | 322615 行 |
| `path='src/led/sys/Usage.txt'` | 1 行，`revision=2`（与 history 单文件历史一致） |
| `split_part(path,'/',1)='trunk'` | 0 行（归一后不带 `trunk` 前缀） |
| 孤儿索引行 | 0（索引是 `commits` 的纯派生） |

## 5. 问题与说明

### CRITICAL
无。

### IMPORTANT
无。

### WARNING（不阻塞归档，需记录）

1. **数据修复未留存墙钟耗时**：本次重建由脚本执行，只保留了 `scanned`/`written` 规模指标与行数快照；`data-repair.md` 已如实记录该限制。
2. **运行中的 dev 容器是旧镜像**：`ops-worker-1` 的镜像构建早于本 change 的代码提交，因此容器内的 worker 尚未执行新的回填逻辑；数据修复由脚本完成。**部署/重建镜像后**，新的缺口查询会按 `criteriaVersion=2` 对缺标记的项目自动重扫一次（预期行为，不是缺陷）。
3. **已归档技术设计文档描述旧边界**：`docs/superpowers/specs/2026-10-21-browse-file-last-commit-design.md` §4.1 仍是「仅精确前缀」。它已带 `archived-with` 标记；归档时可在该文档追加一行 superseded 指向本次 delta spec。
4. **嵌套分支前缀当前无现网数据佐证**：fgv100 / nvrproject 的 URL 形态为 `trunk/NVR_APP/branches/...`，本次按结构覆盖并补了单测；dev 库暂无证明其祖先路径缺失的数据（design §9.6 已记录 9.3 的 17125 属误标）。

### SUGGESTION
1. `openspec/changes/<change>/.comet/checks/` 为阶段守卫产生的日志目录，当前未跟踪；如需长期保留可加入 `.gitignore` 或归档清理。
2. `collectWorkingCopyPaths` 的根目录循环与 `walk` 有少量重复，可在后续重构中合并（不影响正确性）。

## 6. 工作区改动归因

- 与本 change 无关的 13 个文档/归档文件（`70vh`→`80vh` 同步）与 `.npmrc`（移除 proxy 两行）：
  用户选择**并入本 change**，已提交为 `1a7c49e`。
- `.comet/*` 状态文件：Comet 工作流自身状态，同批提交。
- `openspec/changes/<change>/.comet/checks/`：守卫日志，保持未跟踪。

## 7. 最终结论

**全部检查通过，无 CRITICAL / IMPORTANT 问题，可以归档。**
归档前已完成 `review_mode: standard` 要求的完整代码评审（build 阶段）及本报告记录的验证证据。
