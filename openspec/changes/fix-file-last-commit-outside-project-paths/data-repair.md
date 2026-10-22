# 数据修复记录（`file_last_commits` 重建）

索引 `file_last_commits` 是 `commits` 的**纯派生**（实测孤儿行 0），重建无损。

## 操作口径

1. `DELETE FROM file_last_commits;` —— 清空索引。
2. 重启 worker —— 启动期 `runFileLastCommitBackfill` 的缺口查询
   `WHERE f.max_rev IS NULL OR f.max_rev < c.max_rev` 因索引已空而命中全部项目，
   自动全量重扫 `commits`（按 `commits.id` 升序 1000/批）。
3. 回填对本轮收 `/trunk/` 路径：递归 readdir 项目工作副本
   （`products/<产品>/<项目>/`）得到 `knownPaths`，`trunk/<rel>` 仅当 `<rel>`
   在工作副本中真实存在时才归一为项目相对路径（design 第 9.5 节判据）。
4. 重复执行由单调 upsert（`WHERE file_last_commits.revision < EXCLUDED.revision`）保证幂等。

## 实测证据（dev 库）

| 指标 | 修复前 | 修复后 |
| --- | --- | --- |
| `file_last_commits` 总行数 | 314806（基线） | 356853 |
| fg100（project_id=9）行数 | 265420 | 322604（修复时点；随后一轮同步 +1 → 322605） |
| `path = 'src/led/sys/Usage.txt'` | 无行 | 1 行，`revision = 2`（与 history 单文件历史一致） |
| `split_part(path,'/',1) = 'trunk'` 的行数 | — | **0**（回退归一后的路径不带 `trunk` 前缀） |

`pg_stat_user_tables`（修复后读取）：`n_tup_del = 331946`、`n_tup_ins = 688798`，
与「清空 + 全量重建 + 幂等 upsert 重复写入」的形态一致。

## 回滚方式

回滚代码即回到旧前缀判定；但已重建的索引行是**多收**的（含 `/trunk/` 祖先提交），
回滚后需再次

```sql
DELETE FROM file_last_commits;
```

并重启 worker 重新回填，才能与旧判定完全对齐。只回滚代码不清空，会留下旧判定
本不会写入的索引行（展示层面表现为个别文件多出最后提交信息，不产生错误数据）。
