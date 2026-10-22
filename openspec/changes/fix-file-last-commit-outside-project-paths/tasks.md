# Tasks

## 1. 修正项目边界判定

- [ ] 1.1 `apps/worker/src/sync/file-last-commit.ts`：`resolveProjectPath` 增加**跨提交交叉验证的回退**（design 第 7 节的最终裁决，取代第 2.2 节的旧裁决）。形态：`resolveProjectPath` 增加一个**可选的「项目内路径集合」参数**（`knownPaths?: Set<string>`）；精确前缀判定**保持优先且语义完全不变**（只多收不丢）；精确前缀不命中时，若 raw path 以 `trunk/` 开头、且**去掉 `trunk/` 后的相对路径 ∈ `knownPaths`**，则返回该相对路径；否则仍返回 `null`（项目外丢弃）。回退返回的路径形态与精确命中**完全一致**（下游无需区分来源）。
      **`knownPaths` 的来源**：该项目的历史 `commits.changed_files` 里出现过的项目相对路径集合。
      - **回填**（`file-last-commit-backfill.ts`）：全量扫描 `commits`，天然拿得到 → 收集该项目全部提交归一后的相对路径，传入 `collectIndexPaths`。
      - **实时同步**（`svn-sync.processor.ts` 第 ④ 步）：需要查该项目的历史 `changed_files` 收集 `knownPaths`。**若查询成本不可接受**，允许降级为「本笔不收 `/trunk/` 路径，留给回填补齐」——最终状态仍正确，只是实时性滞后（与本 change「新鲜度跟随同步批次」的既有口径一致）。降级与否在报告里说明。
      - **`knownPaths` 未提供时**（`knownPaths` 为 `undefined`）：`/trunk/` 回退**不生效**（保守，等回填补）。
- [ ] 1.1b `apps/worker/src/sync/file-last-commit-backfill.ts`：回填时收集该项目的 `knownPaths`（该项目全部 `commits.changed_files` 归一后的项目相对路径集合），传给 `collectIndexPaths`；收集范围限于**该项目**（不跨项目），且只收**精确前缀命中**的路径（不含 `/trunk/` 回退结果，避免自举）
- [ ] 1.2 同文件：单测覆盖——① 精确前缀命中仍走原路径（`branches_mt7620/src/a.c` → `src/a.c`）；② `trunk` 前缀 + `knownPaths` 命中时回退成功（`trunk/src/led/sys/Usage.txt` → `src/led/sys/Usage.txt`）；③ `trunk` 前缀但**不在 `knownPaths`** 里 → `null`（trunk 独有路径不收，这是防误收的关键用例）；④ 非 `trunk` 的兄弟分支前缀**不收**（`branches/other/src/a.c` → `null`）；⑤ `knownPaths` 未提供时回退**不生效**（`trunk/...` → `null`）；⑥ 现有全部用例仍通过
- [ ] 1.3 `apps/worker/src/sync/file-last-commit.spec.ts` 增加一条**端到端形态**用例：模拟 fg100 的 `svn_url`（`.../ramips_dd_app/branches_mt7620`）+ `repositoryRoot`（`.../ramips_dd_app`），传入 `knownPaths`（含 `src/led/sys/Usage.txt`），断言 `/trunk/src/led/sys/Usage.txt` 归一为 `src/led/sys/Usage.txt`、且其祖先展开含 `src`、`src/led`、`src/led/sys`

## 2. 验证与数据修复

- [ ] 2.1 全量单测 `pnpm test:unit` 通过（基线 1325）；`pnpm --filter @kb/worker build` 与 `pnpm --filter @kb/api build` 通过
- [ ] 2.2 在真实 dev 库上验证修复效果：对 fg100（project_id=9）用**修复后**的归一逻辑重跑一次回填，断言 `file_last_commits` 里 `path='src/led/sys/Usage.txt'` 的行存在、且 `revision` 与 history 单文件历史查到的 r2 一致；并断言含 `trunk` 段的索引行数仍为 0（回退后归一出的路径不带 `trunk` 前缀）
- [ ] 2.3 记录数据修复的操作口径：`DELETE FROM file_last_commits`（索引是 `commits` 的纯派生，实测孤儿行 0）→ 重启 worker → 回填因 `f.max_rev IS NULL` 自动全量重扫；记录重跑耗时与重建后的行数（应 ≥ 修复前的 314806，因为多收了 575 笔 `/trunk/` 提交）

## Workflow follow-up

- 归档前在验证报告记录：修复口径（判定逻辑变更 + 索引重建）、回滚方式（回滚代码即回到旧判定；重建的索引行是多收的，回滚代码后需要再次清空重建以完全对齐）
