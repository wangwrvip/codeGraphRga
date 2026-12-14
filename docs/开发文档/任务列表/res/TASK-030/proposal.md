# Proposal

## Why

`browse-file-last-commit` 上线后，fg100 项目目录里大量条目显示 `—`（无最后提交信息），
而同样这些文件在 history 页能查到版本号。两者口径不一致，用户看到的是「同一份代码，
history 说有版本、目录列表说没有」。

实测根因（真实库，project_id=9 / fg100）：

```
fg100.svn_url = https://192.168.7.208/svn/ramips_dd_app/branches_mt7620
```

fg100 的 `svn_url` 指向 **`branches_mt7620` 分支**，但它 14379 笔提交里的路径
**几乎全部在 `/trunk/` 下**（r2 一笔就有 64888 条 `/trunk/...` 路径）。
带 `/branches_mt7620/` 前缀的只有 13889 笔。

两个页面的路径口径不同：

- **history**（`packages/kb-core/src/history-core.ts:30-40`）用**后缀匹配**：
  `e = $p OR right(e, length($p) + 1) = '/' || $p`
  → `/trunk/src/led/sys/Usage.txt` 的后缀是 `/src/led/sys/Usage.txt`，
  匹配项目相对路径 `src/led/sys/Usage.txt` **成功** → 显示 r2。
- **目录列表**（`apps/worker/src/sync/file-last-commit.ts` 的 `resolveProjectPath`）
  用 `Repository Root` **前缀判定**：项目在 `branches_mt7620/` 下，
  `/trunk/...` 不在其下 → 判为**项目外** → **丢弃，一条索引行都不写**。
  实测 `file_last_commits` 里 `path LIKE '%trunk%'` 的行数为 **0**，
  r2 那笔 commit 的索引行数也是 **0**。

关键事实：SVN 分支与 trunk **共享祖先提交**。`/trunk/` 下那些提交本来就是
`branches_mt7620` 的祖先，**属于这个项目**，只是路径前缀与 `svn_url` 不一致。
前缀判定把它们当项目外丢掉，**过严**。

## What Changes

- `resolveProjectPath` 的项目边界判定增加**祖先前缀回退**：raw path 不在项目前缀下时，
  按「`trunk` + 项目仓库路径中 `branches`/`tags` 段之前的各级前缀」（最长优先）逐级去前缀，
  剩余相对路径**确实存在于项目工作副本**才归一为项目相对路径；否则仍判为项目外丢弃。
  判据是**工作副本存在性**，有意不退化成任意后缀匹配（避免兄弟分支同名路径误收）。
- 回填覆盖新项目与旧部署：回填审计记录 `criteriaVersion` 与 `knownPathsAvailable`，
  缺口查询把「从未按当前判据成功回填过」也算作缺口（自愈重跑）；项目**首同步（全量导入）**
  同样收入一次工作副本路径，避免新项目索引 max 追平后永久缺行。
- 存量修复口径：`DELETE FROM file_last_commits` → 重启 worker 自动全量重扫
  （操作与实测数据见 `data-repair.md`）。
- 目录列表「最后提交」列**对齐修正**（用户反馈「左右参差」）：项目详情与代码浏览共用
  `DirectoryTable`，表头与数据行改为统一 `grid` 固定列模板，时间列左对齐。

## 非目标（明确不做）

- 不改 history 页的匹配口径（它本来就对，不动）。
- 不改 `toProjectRelativePath` 本身（历史页/通知/评审在用）。
- 不做「工作副本存在性」之外的其它猜测性归一（如任意后缀匹配、按 basename 匹配）——那会引入新的歧义。
- 不清理删除/重命名留下的陈旧索引行（首期既有的已知限制，不在本次范围）。
- 不动 `products/` 数据区（只读铁律）。

## Capabilities

### Modified Capabilities

- `code-browse`: 修正「目录列表展示最后提交信息」——项目边界判定与 history 页对齐，
  使 SVN 分支共享祖先提交（路径前缀与 `svn_url` 不一致）的文件也能展示最后提交。

## Impact

- **worker**（`apps/worker`）：`file-last-commit.ts` 的 `resolveProjectPath` 边界判定；
  `file-last-commit-backfill.ts` 增加强制重跑路径。
- **数据库**：不新增表、不改表结构。修复后需**重建** `file_last_commits` 的存量行
  （清空后由回填重建；索引是 `commits` 的纯派生，实测孤儿行 0，重建无损）。
- **API**（`apps/api`）：`BrowseService.tree` 不改——它按项目相对路径查索引，
  索引补齐后自然显示。
- **web**（`apps/web`）：`DirectoryTable.vue` 三列改统一 `grid` 列模板、时间列左对齐
  （项目详情与代码浏览共用该组件，一处修正覆盖两页）；不新增接口调用。
- **不涉及**：凭据、权限模型、`products/` 数据区、history/评审/MCP 既有行为。
