# Tasks

## 1. 修正项目边界判定

- [x] 1.1 `apps/worker/src/sync/file-last-commit.ts`：`resolveProjectPath` 的回退判据改为**工作副本存在性**（design 第 9 节的最终裁决，取代第 2.2 / 7.4 节的旧裁决）。形态：`resolveProjectPath` 增加一个**可选的「项目内路径集合」参数**（`knownPaths?: Set<string>`）；精确前缀判定**保持优先且语义完全不变**（只多收不丢）；精确前缀不命中时，若 raw path 以 `trunk/` 开头、且**去掉 `trunk/` 后的相对路径 ∈ `knownPaths`**，则返回该相对路径；否则仍返回 `null`（项目外，丢弃）。回退返回的路径形态与精确命中**完全一致**（下游无需区分来源）。
      **`knownPaths` 的来源 = 项目工作副本里的实际文件**（**不是** codegraph 的 `files` 表——主控实测 codegraph 只索引 3076 行 `.cpp`/`.h`，用户报的 `src/led/sys/Usage.txt` 就不在其中；也**不是** branch 提交史——分支切出点（r496）之前的纯祖先文件从未在 branch 形态提交里出现过，判据 B 实测索引增量 **0**）。
      - **`knownPaths` 未提供时**（`undefined`）：`/trunk/` 回退**不生效**（保守，等回填补）。
- [x] 1.1b `apps/worker/src/sync/file-last-commit-backfill.ts`：**回退判据改为工作副本存在性**——回填时递归 readdir 项目工作副本（`products/<产品>/<项目>/`，即 `svn_url` 的检出），收集**项目相对路径集合**作为 `knownPaths` 传给 `collectIndexPaths`。
      **回退判据 B（branch 提交史交叉验证）予以移除**——实现者实测它的索引覆盖面与旧逻辑**完全相同（增量 0 条）**，却带来 437ms SQL + 285ms JS 的查询成本（堆 ~122MB）。移除即**净收益**。
      **工作副本不可用时**（目录不存在/读不到）：`knownPaths` 为 `undefined` → 回退不生效 → 行为退回旧逻辑（安全降级）。
- [x] 1.1c `apps/worker/src/sync/svn-sync.processor.ts`（实时同步，第 ④ 步）：**默认不提供 `knownPaths`**（实时同步 readdir 工作副本成本高，fg100 上万级文件）→ 实时轮次不收 `/trunk/` 路径，**留给回填补齐**（回填是启动期一次性，有工作副本全量视野）。最终状态正确，实时性滞后——与本 change「新鲜度跟随同步批次」的既有口径一致。
      **若实现者认为实时同步也该提供 `knownPaths`**：必须给出该路径的实测成本（readdir 耗时）与收益；否则按上面的默认降级。
- [x] 1.2 同文件：单测覆盖——① 精确前缀命中仍走原路径（`branches_mt7620/src/a.c` → `src/a.c`）；② `trunk` 前缀 + `knownPaths` 命中时回退成功（`trunk/src/led/sys/Usage.txt` → `src/led/sys/Usage.txt`）；③ `trunk` 前缀但**不在 `knownPaths`** 里 → `null`（trunk 独有路径不收，这是防误收的关键用例）；④ 非 `trunk` 的兄弟分支前缀**不收**（`branches/other/src/a.c` → `null`）；⑤ `knownPaths` 未提供时回退**不生效**（`trunk/...` → `null`）；⑥ 现有全部用例仍通过
- [x] 1.3 `apps/worker/src/sync/file-last-commit.spec.ts` 增加一条**端到端形态**用例：模拟 fg100 的 `svn_url`（`.../ramips_dd_app/branches_mt7620`）+ `repositoryRoot`（`.../ramips_dd_app`），传入 `knownPaths`（含 `src/led/sys/Usage.txt`），断言 `/trunk/src/led/sys/Usage.txt` 归一为 `src/led/sys/Usage.txt`、且其祖先展开含 `src`、`src/led`、`src/led/sys`

## 2. 验证与数据修复

- [x] 2.1 全量单测 `pnpm test:unit` 通过（基线 1325）；`pnpm --filter @kb/worker build` 与 `pnpm --filter @kb/api build` 通过
- [x] 2.2 在真实 dev 库上验证修复效果：对 fg100（project_id=9）用**修复后**的归一逻辑重跑一次回填，断言 `file_last_commits` 里 `path='src/led/sys/Usage.txt'` 的行存在、且 `revision` 与 history 单文件历史查到的 r2 一致；并断言含 `trunk` 段的索引行数仍为 0（回退后归一出的路径不带 `trunk` 前缀）
- [x] 2.3 记录数据修复的操作口径：`DELETE FROM file_last_commits`（索引是 `commits` 的纯派生，实测孤儿行 0）→ 重启 worker → 回填因 `f.max_rev IS NULL` 自动全量重扫；记录重跑耗时与重建后的行数（应 ≥ 修复前的 314806，因为多收了 575 笔 `/trunk/` 提交）

## 3. 目录列表「最后提交」列对齐修正

- [x] 3.1 `apps/web/src/components/DirectoryTable.vue`：表头与数据行统一改用 `grid-template-columns`（`minmax(0, 1fr) minmax(0, 45%) 150px`）固定列模板，去掉 `.dt-name` 的 `flex: 1 1 auto` 与 `.dt-commit` 的 `flex: 1 1 45%`——旧 flex 布局让每行「名称」列按自身内容伸缩，「最后提交」列的左缘逐行漂移（左右参差）；时间列改 `text-align: left`，三列统一左对齐；窄屏（≤640px）隐藏时间列时列模板同步收成两列。
- [x] 3.2 `apps/web/src/components/directory-table.spec.ts`：增加两条契约断言——①统一 grid 列模板存在且旧的 flex 伸缩规则不再出现；②时间列为左对齐。全量单测与 web 构建通过。

## Workflow follow-up

- 归档前在验证报告记录：修复口径（判定逻辑变更 + 索引重建）、回滚方式（回滚代码即回到旧判定；重建的索引行是多收的，回滚代码后需要再次清空重建以完全对齐）
