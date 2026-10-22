# Design

## 1. 问题定位

`file_last_commits` 的写入路径只有一条：`resolveProjectPath` 把 `svn log -v` 的
仓库根锚定路径归一成项目相对路径；归一失败的路径**被丢弃**（不写索引行）。

判定用 `Repository Root` 精确前缀（`apps/worker/src/sync/file-last-commit.ts`）：

```
projectRepoPath = svnUrl 相对 repositoryRoot 的差      // fg100 = 'branches_mt7620'
rel === projectRepoPath            → null（项目根不建行）
rel.startsWith(projectRepoPath + '/') → 剥前缀，得项目相对路径
其余                                → null（项目外，丢弃）
```

fg100 的 `svn_url` 指向 `branches_mt7620`，而它 14379 笔提交里 13889 笔在
`/branches_mt7620/` 下（正常索引）、**575 笔在 `/trunk/` 下**（被丢弃）。

实测：索引里 `path LIKE '%trunk%'` 的行数 **0**；r2 那笔 commit 的索引行数 **0**。

**为什么这 575 笔该被收进来**：SVN 分支与 trunk 共享祖先提交。fg100 用 `svn log`
拉 `branches_mt7620` 的历史时，拿到的是它**从 trunk 继承来的祖先提交**，
这些提交在仓库里的路径就是 `/trunk/...`。它们**属于这个项目**，
只是路径前缀与 `svn_url` 不一致。前缀判定把它们当"项目外"丢掉，**过严**。

## 2. 方案：后缀回退（与 history 同口径）

history 的单文件历史（`packages/kb-core/src/history-core.ts:30-40`）用**后缀匹配**：

```sql
e = $p OR right(e, length($p) + 1) = '/' || $p
```

即：raw 路径以 `/` + 项目相对路径结尾 → 算命中。`/trunk/src/led/sys/Usage.txt`
的后缀是 `/src/led/sys/Usage.txt` → 匹配项目相对路径 `src/led/sys/Usage.txt` 成功。

**采纳同一口径**，让两个页面对「这个文件属于本项目」的判断一致。

### 2.1 判定顺序

对 raw path（已 normalize：反斜杠转 `/`、折叠连续 `/`、去首尾 `/`）：

```
① 精确前缀命中（现有逻辑，最严格、优先）
   rel === projectRepoPath           → null（项目根）
   rel.startsWith(projectRepoPath+'/') → 剥前缀 → 项目相对路径
   → 命中，直接返回

② 后缀回退（新增）
   rel 以 '/' + <项目内某个相对路径> 结尾 → 取该相对路径
   → 命中，返回该相对路径

③ 都不命中 → null（项目外，丢弃）
```

### 2.2 后缀回退的实现要点

后缀匹配需要知道「项目内的哪些相对路径存在」。索引表里已有这个信息，
但 worker 在**写入**时还不知道未来的路径。

**可行的判据**：后缀匹配要求 raw path 去掉某个前缀后落在项目内。
由于项目在仓库里的目录是 `projectRepoPath`，而 SVN 分支的祖先提交路径前缀是
`trunk`（或其它分支名），我们需要「项目相对路径 + 前缀」= raw path。

**关键观察**：raw path 的**最后一段**必须与项目相对路径的最后一段一致；
且 raw path 的段数要 ≥ 项目相对路径的段数 + 1（多出的是前缀段）。

具体地，对 raw path `rel`（段数组 `rs`）与项目相对路径候选 `p`（段数组 `ps`）：

```
p 是 rel 的后缀 ⟺ rs.length >= ps.length + 1
                   且 rs.slice(rs.length - ps.length) 逐段等于 ps
                   且 rs[rs.length - ps.length - 1] 那一段是「已知前缀」
```

**「已知前缀」怎么定**？不能是任意段（否则 `other/src/a.c` 会被当成 `src/a.c`，
把别的项目的文件收进来）。可行的口径：**该前缀段所在的位置，在项目自身的
`svn log` 历史里出现过**——但写入时无法预知。

**因此采取保守判据**：后缀回退**只接受前缀段为 `trunk` 或项目自身段名**的情况。

理由：
- SVN 的标准布局是 `<repo>/trunk`、`<repo>/branches/<name>`、`<repo>/tags`；
- fg100 的场景正是 `trunk`（祖先）；
- 其它分支的祖先提交（如 `branches/x`）在 fg100 这类项目里也存在，
  但**接受任意分支名前缀会把兄弟分支的文件收进来**——过度。

**更保守且仍能覆盖 fg100 的判据**：前缀段必须是 `trunk`（SVN 标准 trunk 目录名），
或**与 `projectRepoPath` 同名**（`branches_mt7620` 的祖先在 `branches_mt7620` 下，
那本就在精确前缀里，走①）。

**裁决**：后缀回退**只认 `trunk` 这一种前缀**。

- 覆盖 fg100 的实测场景（575 笔 `/trunk/` 提交）；
- 不引入「兄弟分支文件被误收」的新歧义（`branches/xxx` 前缀不认）；
- 判据可写死在代码里、可单测、不依赖运行时状态。

### 2.3 归一结果

后缀回退命中时，返回的是**去掉前缀后的项目相对路径**（如 `src/led/sys/Usage.txt`），
与精确前缀命中的返回形态**完全一致**——下游（祖先展开、upsert、读路径）无需区分来源。

## 3. 强制重跑回填

### 3.1 为什么需要

现有缺口判定（`file-last-commit-backfill.ts` 的 `GAP_SQL`）：

```sql
WHERE f.max_rev IS NULL OR f.max_rev < c.max_rev
```

只比较 `max(revision)`。实测 4 个项目的 `commits.max` 与 `索引.max` **全部相等**
（fgv100 4166/4166、kb-broken 4166/4166、nvrproject 4102/4102、fg100 15200/15200）
→ **缺口已闭合** → 即使改了判定逻辑，回填**不会自动重扫**，
新增的 575 笔路径永远补不上。

### 3.2 怎么做

判定逻辑改动**已经改变了「哪些路径算项目内」**，所以历史索引里**缺的那些行**
需要重建。索引是 `commits` 的纯派生（实测孤儿行 = 0，即每行都能 join 到 commits），
因此**清空 + 全量重建**是安全且幂等的。

**方案**：给回填加一个**强制模式**，跳过缺口判定、直接重扫全部项目。
触发方式：worker 启动时按**索引版本**判定——索引表带一个版本标记，
版本落后就强制重扫。

**但 `file_last_commits` 没有版本列**（设计上只存 `project_id`/`path`/`revision`）。
加列会破坏「只存 revision」的简洁性与迁移的 additive 性质。

**替代方案**：用**审计行**记录索引版本。
`file_last_commits` 的写入方（同步 + 回填）已写 `sync_events` 审计：
- 实时同步写 `kind='svn', status='error', detail={phase:'file-revisions-index'}`（仅失败时）
- 回填写 `kind='svn', status='info', detail={phase:'file-revisions-backfill', scanned, written}`

**裁决**：用**回填审计行的存在性 + scanned 覆盖度**判定。
具体：worker 启动时若发现某项目**从未有过成功的回填审计**，就强制重扫该项目。

但 fg100 **已经有**回填审计（scanned=14379）——它会跳过。**不够**。

**最终裁决（简单且可靠）**：加一个**显式的运维触发**——
`worker.service.ts` 的回填入口支持「强制重跑」开关，
由**环境变量**控制（如 `KB_BACKFILL_FORCE=1`），运维改 compose 一次即可。
同时提供**一条 SQL 运维命令**用于本次修复：清空 `file_last_commits` 后重启 worker，
回填会因 `f.max_rev IS NULL` 自动全量重扫（**这利用了现有的缺口判定，不需要新代码**）。

**这是最小改动**：
- 修复只需改 `resolveProjectPath`（判定逻辑）+ 不改回填代码；
- 本次数据修复用一条 SQL（`DELETE FROM file_last_commits`）+ 重启 worker；
- 清空后 `f.max_rev IS NULL` → 缺口判定自动命中全部项目 → 全量重扫。

**代价**：清空索引期间（回填跑完前，真实库约 12 秒）目录列表会全部显示 `—`。
可接受（真实环境，非本机 dev 库）。

**安全性**：`DELETE FROM file_last_commits` 只删派生数据，`commits` 不动；
回填从 `commits` 重建，索引行数应当**等于或超过**原值（因为多收了 575 笔 `/trunk/` 提交）。

## 4. 风险与边界

| 风险 | 缓解 |
|---|---|
| 后缀回退误收别的项目的文件 | 只认 `trunk` 前缀；`branches/*` 兄弟目录不认 |
| 后缀回退把「同名不同段」误配 | 要求**逐段**相等（不是纯字符串后缀），且 raw 段数严格多 1 段以上 |
| 清空索引丢数据 | 索引是 `commits` 的纯派生（孤儿行 0），回填重建 |
| 回填期间目录全显 `—` | 真实库耗时约 12 秒（实测 14554 次 upsert × 0.8ms） |
| 改判定逻辑影响已有正确索引 | 新判定是**超集**（精确前缀仍优先），只多收不多丢 |

## 5. 与既有实现的复用

- 后缀匹配的**判据形态**直接对齐 `packages/kb-core/src/history-core.ts:30-40`
  的 `right(e, length($p) + 1) = '/' || $p`——同一条语义，两个实现。
- 不改 `toProjectRelativePath`（history/通知/评审在用）。
- 不改 `BrowseService.tree`（索引补齐后自然显示）。
