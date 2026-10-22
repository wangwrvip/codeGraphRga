# 数据修复记录（`file_last_commits` 重建）

索引 `file_last_commits` 是 `commits` 的**纯派生**（实测孤儿行 0），重建无损。

## 操作口径

1. **前置条件：项目工作副本必须已存在且可读**（`products/<产品>/<项目>/`）。
   工作副本不可用时回填会安全降级（不收祖先前缀路径），并在审计里记
   `knownPathsAvailable=false` —— 缺口查询会把该项目在下次启动重试，不会把瞬时故障固化成永久缺行。
2. `DELETE FROM file_last_commits;` —— 清空索引。
3. 重启 worker —— 启动期 `runFileLastCommitBackfill` 的缺口查询
   `f.max_rev IS NULL OR f.max_rev < c.max_rev OR 无当前判据（criteriaVersion=2）且 knownPathsAvailable=true 的回填审计`
   命中全部项目，自动全量重扫 `commits`（按 `commits.id` 升序 1000/批）。
4. 回填对本轮收祖先路径：递归 readdir 项目工作副本
   （`products/<产品>/<项目>/`）得到 `knownPaths`，`<祖先前缀>/<rel>` 仅当 `<rel>`
   在工作副本中真实存在时才归一为项目相对路径（design §9.5 判据）。
5. 重复执行由单调 upsert（`WHERE file_last_commits.revision < EXCLUDED.revision`）保证幂等。

## 实测证据（dev 库）

| 指标 | 修复前 | 修复后 |
| --- | --- | --- |
| `file_last_commits` 总行数 | 314806（基线） | 371997（2026-10-22 17:12 采样） |
| fg100（project_id=9）行数 | 265420 | 322615 |
| fgv100（project_id=3）行数 | — | 17124 |
| nvrproject（project_id=8）行数 | — | 15134 |
| `path = 'src/led/sys/Usage.txt'` | 无行 | 1 行，`revision = 2`（与 history 单文件历史一致） |
| `split_part(path,'/',1) = 'trunk'` 的行数 | — | **0**（回退归一后的路径不带 `trunk` 前缀） |

`pg_stat_user_tables`（修复后读取）：`n_tup_del = 331946`、`n_tup_ins = 688798`，
与「清空 + 全量重建 + 幂等 upsert 重复写入」的形态一致。

修复耗时：本次重建由脚本直接执行，**未单独留存墙钟耗时**；可核对的规模指标是
`scanned`（各项目 commits 条数）与 `written`（路径条数），见各项目审计
`sync_events.detail.phase = 'file-revisions-backfill'`。

## 回滚方式

回滚代码即回到旧前缀判定；但已重建的索引行是**多收**的（含 `/trunk/` 祖先提交），
回滚后需再次

```sql
DELETE FROM file_last_commits;
```

并重启 worker 重新回填，才能与旧判定完全对齐。只回滚代码不清空，会留下旧判定
本不会写入的索引行（展示层面表现为个别文件多出最后提交信息，不产生错误数据）。
