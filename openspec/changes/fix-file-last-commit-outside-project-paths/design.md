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

## 6. 实测补充：判据必须能区分「项目内」与「trunk 独有」（主控在真实库上验证）

### 6.1 关键数据

fg100 的 `/trunk/` 提交里，去掉 `trunk/` 前缀后的**唯一路径共 68150 条**，
其中**只有 7695 条**在项目内（`branches_mt7620` 也改过这些路径，索引里已有），
其余 **60455 条是 trunk 独有**（`branches_mt7620` 分支上不存在）。

样例（主控实测）：

| 路径（去 `trunk/` 后） | 归属 |
|---|---|
| `src/router/remote_manager/main.c` | **项目内**（索引命中） |
| `Makefile` | **项目内**（索引命中） |
| `kernel.src/openswan` | trunk 独有（索引未命中） |
| `fs.src/bin` | trunk 独有（索引未命中） |
| `src/router/kromo_tb/.../packet_filter.asp` | trunk 独有（索引未命中） |

### 6.2 这排除了哪种判据

**不能**只看「去 `trunk/` 前缀后的路径形状」——
`src/router/remote_manager/main.c` 与 `kernel.src/openswan` 在形状上完全无法区分。

**也不能**无差别收下所有 `/trunk/` 路径 —— 那会把 **60455 条 trunk 独有的路径**
写进索引，它们在 fg100 的工作副本里**根本不存在**（工作副本是 `branches_mt7620`），
写进去只会让「索引里有、工作副本里没有」的条目变多（这类条目读时不会显示，
但会虚增表体积、误导「索引里有行却显示 —」的排查）。

### 6.3 因此判据必须是「路径确实在项目内」

能同时满足「收进 7695 条」「不收 60455 条」的判据只有一个：
**该路径（去前缀后）确实存在于项目中**。

实现上分两种可行路径：

**路径 A：后缀匹配 + 已知项目路径集合（写入时不可得）**
写入时无法预知项目内有哪些路径 → 不可行。

**路径 B（采纳）：让 `/trunk/` 路径按「它是否也在项目的提交里出现过」判定**
即：raw path 去掉 `trunk/` 后，若**同样出现在某笔 `/branches_mt7620/` 提交的
`changed_files` 中**，则它属于项目。

这个判据在**回填**时可算（`commits` 表里两种前缀的路径都能查到），
但**实时同步**时算不了（同一批 commit 里可能还没有 `branches_mt7620` 的对应条目）。

**路径 C（最终采纳，最小且不依赖历史）：只收「去前缀后与项目内某条已知路径逐段后缀相等」的 raw path**

判据落到实现上：**raw path 去掉 `trunk/` 后，如果它的路径在项目的工作副本里存在，就收**。
工作副本是 `branches_mt7620` 的检出，**物理上就有这个信息**——
但 worker 写入时手上只有 `svn log` 的输出，没有工作副本的文件列表。

**裁决：本次实现采用「`trunk/` 前缀回退 + 逐段后缀相等 + 首段不为 `trunk`」的保守形态**，
并在 **tasks 2.2 的真实库验证**中用实测数据核对：
- 修复后回填应把 `/trunk/src/led/sys/Usage.txt` 收进索引（`src/led/sys/Usage.txt`）；
- **trunk 独有的路径是否被误收，以验证结果为准**——若被误收，
  说明需要更严的判据（如按 `changed_files` 交叉验证），届时再迭代。

## 7. 主控实测的最终裁决：判据必须是「跨提交历史交叉验证」（改写第 2.2 节的裁决）

第 2.2 节的裁决（"只认 `trunk` 前缀"）与第 6 节的数据**互相矛盾**。
主控继续在真实库上测了两轮，结论如下（**本节取代第 2.2 节的裁决**）。

### 7.1 决定性数据（fg100 / project_id=9）

| 指标 | 值 |
|---|---|
| 含 `/trunk/` 路径的提交 | 575 笔，revision 区间 **2 – 2576** |
| 含 `/branches_mt7620/` 路径的提交 | 13888 笔，revision 区间 **497 – 15200** |
| 两区间**重叠** | **497 – 2576** ← 这就是「分支共享 trunk 祖先提交」的区间 |
| 同一笔提交里同时含两种前缀 | 85 笔 |
| r2（一笔 64888 条全 `/trunk/` 路径的提交）含 branches 前缀路径 | **0 条** |
| r2 的 64888 条去 `trunk/` 后，**后来也在 branches 提交里出现过**的 | **7126 条** |
| r2 的 64888 条去 `trunk/` 后，**trunk 独有**的 | **57762 条** |

### 7.2 两个候选判据的量化对比

**判据 A（只认 `trunk/` 前缀，不交叉验证）**：
把 68150 条去前缀后的 `/trunk/` 路径**全部**收进索引。
→ **误收 60455 条 trunk 独有的路径**（这些路径在 fg100 的工作副本
`branches_mt7620` 里**根本不存在**）→ 索引虚增、「索引里有行却显示 —」的条目变多，
反而**加重**本次要修的排查难度。

**判据 B（`trunk/` 前缀 + 跨提交历史交叉验证）**：
raw path 去掉 `trunk/` 后，若**同一相对路径也出现在该项目的 `/branches_mt7620/`
提交里**，则收；否则判为 trunk 独有、丢弃。
→ **只收 7126–7695 条，零误收**。

### 7.3 判据 B 的可行性约束（关键）

**判据 B 需要查 `commits` 表**（`changed_files` 里是否出现过同一相对路径）。

- **回填场景**：可行——`commits` 表里两种前缀的路径都能查到，且回填是**全量扫描**
  （按 `commits.id` 升序逐批），每批拿到的是**同一批提交的完整 changed_files**。
- **实时同步场景**：**受限**——单笔提交的 `changed_files` 里可能一条 branches 路径都没有
  （实测 r2 就是这样），此时该笔的 `/trunk/` 路径无法当场判定。

**因此判据 B 不能只靠「当前这笔提交的 changed_files」**，
必须查**该项目的历史提交**里是否出现过同一相对路径。

### 7.4 最终裁决

**判据 B 的实现形态**：把「项目内路径集合」显式化——
`resolveProjectPath` 增加一个**可选的项目内路径集合**参数（`knownPaths?: Set<string>`），
命中判据：

```
rel 以 'trunk/' 开头
  且 rel 去掉 'trunk/' 后的相对路径 ∈ knownPaths（项目内路径集合）
  → 返回该相对路径
```

- **回填**：`knownPaths` 由**该项目的全部 commits 的 changed_files**（含 `/branches_mt7620/`
  与其它前缀）归一后收集而来——回填是全量扫描，天然拿得到。
- **实时同步**：worker 在处理一笔提交时，可以查该项目的历史 `changed_files` 收集
  `knownPaths`（一次查询，或复用已缓存的集合）。查询成本需评估（见 tasks 1.1）。

**若实时同步拿不到 `knownPaths`**（查询成本不可接受时的降级）：
该笔的 `/trunk/` 路径**暂不收**，留给**回填**补齐（回填有全量视野）。
→ 最终状态仍正确，只是实时性略滞后（与本 change「新鲜度跟随同步批次」的既有口径一致）。

### 7.5 对既有设计的修正

- 第 2.2 节的「只认 `trunk` 前缀」判据**不足以**避免误收 → 由本节取代。
- 第 3 节的「清空索引 + 回填自动全量重扫」**结论不变**，且在本判据下**更必要**：
  只有回填（有全量视野）才能正确收进那 7126 条。

## 8. 本次调研的实测数据归档（供复核）

主控在真实 dev 库（`kb` 库，2026-10-22）上实测的全部关键数据：

```
项目清单（commits.max / 索引.max / 缺口判定）
  fgv100(id=3):    commits.max=4166  索引.max=4166  缺口=false
  kb-broken(id=4):  commits.max=4166  索引.max=4166  缺口=false
  nvrproject(id=8): commits.max=4102  索引.max=4102  缺口=false
  fg100(id=9):      commits.max=15200 索引.max=15200 缺口=false
  → 现有缺口判定（只比 max(revision)）对全部项目都已闭合 → 改了判定也不会自动重扫

索引规模
  索引总行数=314806   commits 总行数=14557
  fg100 索引=265420（其中 13888 笔 branch 提交 + 575 笔 trunk 提交）
  孤儿索引行（join 不到 commits）=0  → 索引是 commits 的纯派生，清空重建无损

fg100 的提交前缀分布
  含 /trunk/ 的提交        = 575 笔，revision 2 – 2576
  含 /branches_mt7620/ 的 = 13888 笔，revision 497 – 15200
  两区间重叠 497 – 2576（= 分支共享 trunk 祖先提交的区间）
  同一笔提交里同时含两种前缀 = 85 笔
  r2（64888 条全 /trunk/ 路径）里含 branches 前缀路径 = 0 条

/trunk/ 路径去前缀后的归属（68150 条唯一路径）
  真正属于项目（branches 提交里也改过）= 7126 – 7695 条
  trunk 独有（工作副本里不存在）            = 60455 条
  样例：src/router/remote_manager/main.c（项目内）、Makefile（项目内）
        kernel.src/openswan（trunk 独有）、fs.src/bin（trunk 独有）

其它
  索引里 path LIKE '%trunk%' 的行数 = 0（trunk 路径被整段丢弃）
  r2 那笔 commit 的索引行数 = 0
  history 的后缀匹配（packages/kb-core/src/history-core.ts:38）对
    /trunk/src/led/sys/Usage.txt 与项目相对路径 src/led/sys/Usage.txt 命中 → 显示 r2
  单次 upsert 吞吐 = 0.80ms（200 次实测）→ 14554 次 ≈ 12 秒全量回填
```

## 9. 主控实测：分支创建点决定了「哪些路径永远查不到」（判据 B 盲区的根因）

### 9.1 决定性数据

fg100 的提交按前缀分段（主控实测，逐 revision 统计 `changed_files`）：

```
r490: n=1   branch=0  trunk=1
r491: n=30  branch=0  trunk=30
r492–r495:          全是 trunk 形态
r496: n=1   branch=1  trunk=0     ← 分支创建提交（唯一一条 /branches_mt7620）
r497: n=53  branch=53 trunk=0
r498: n=4   branch=4  trunk=0
r499: n=1   branch=1  trunk=0
r500: n=3123 branch=3123 trunk=0
```

**r496 就是分支创建点**（SVN 记录分支时写的那一条 `/branches_mt7620`）。
从 r497 起，提交路径全部是 branch 形态。

由此得到两个关键量：

| 量 | 值 |
|---|---|
| r497 **之前**（= 切出点之前）的 trunk 唯一路径 | **68019** |
| 其中**纯 trunk 形态**（同笔提交内无任何 branches 路径） | **68019**（全部） |
| r497 **之后**的 branch 形态唯一相对路径 | **265132** |
| 全部 trunk 唯一路径 | 68150 |

### 9.2 为什么判据 B 必然救不回

**分支创建时继承的 trunk 文件快照，其内容从未在 branch 形态的提交里出现过**——
所以任何以「branch 提交史」为基准的交叉验证都**看不到这 68019 条路径**。

`src/led/sys/Usage.txt` 正是其中之一（主控实测：trunk 形态出现 1 次、branch 形态 **0** 次）。

### 9.3 但这些文件在工作副本里真实存在

fgv100（有真实工作副本）同构验证：

```
fgv100.svn_url = https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple
trunk 祖先路径数 = 17125
索引里 trunk% 行数 = 0            ← 全被丢弃
抽样 400 条 → 399 条存在于工作副本  ← 99.75% 真实存在
```

**结论：这批路径属于项目**（文件就在工作副本里），只是提交历史记录在 `/trunk/` 下。

### 9.4 判据 C 的口径必须是「文件系统」，不能是「codegraph files 表」

主控实测 `products/surveillance/fgv100/.codegraph/codegraph.db`：

```
files 表：3076 行，列 path/content_hash/language/size/...
  样例：NVR_UI/nvr100/nvr_qt_ui/CustomSlider.cpp  (language=cpp)
  SELECT count(*) FROM files WHERE path LIKE '%led/sys/Usage%'  →  0
nodes 表：3074 个不同 file_path
```

codegraph **不索引 `.txt`/`.md` 等非代码文件** → `files` 表只有 3076 行，
而项目工作副本有 1.7 万+ 文件。**以 codegraph files 表为准会漏掉用户报的那个文件**。

→ **判据 C 必须以工作副本的文件系统 `readdir` 为准**。

### 9.5 最终裁决（取代第 7.4 节的判据 B）

**判据 C = 「`/trunk/` 去前缀后的相对路径，在项目工作副本里存在」**

- 判据 B 保留但**降级为辅助**（它能救的 7299 条已在旧逻辑覆盖下，**增量 0**）——
  实现者实测：判据 B 的索引覆盖面与旧逻辑**完全相同（多 0 条）**。
  → **B 可以回退掉**（它带来 437ms SQL + 285ms JS 的查询成本，收益为 0）。
- 判据 C 是**唯一**能解决原始症状的判据（实测「—」从 53522 降到 **790**，降 98.5%，
  误收 0，现有 265420 条索引一行不丢）。

**判据 C 的实现位置**：
- **回填路径**：worker 拿得到工作副本（`products/<产品>/<项目>/`）→ 可用 readdir 递归收集
  项目内相对路径集合，作为 `knownPaths` 传给 `collectIndexPaths`。
  **注意**：工作副本是 `svn_url` 的检出（`branches_mt7620`），它的**相对路径集合**
  正是「项目内路径」的定义——比任何提交史推导都准。
- **实时同步路径**：同样可读工作副本（worker 已有工作副本路径），
  但每个同步轮次递归 readdir 一个大工作副本（fg100 上万级文件）**成本高**。
  → **允许降级**：实时同步不收 `/trunk/` 路径，留给回填补齐（回填是启动期一次性，
  有全量视野 + 工作副本）。最终状态正确，实时性滞后。

### 9.6 评审后的修正（2026-10-22）

9.5 的判据方向不变，但两处边界需补强：

1. **嵌套分支布局**：并非所有分支都直接挂在仓库根。fgv100 的 `svn_url` 是
   `^/trunk/NVR_APP/branches/projectMixmultiple`（nvrproject 同为
   `trunk/NVR_APP/branches/...`），祖先提交路径形如 `/trunk/NVR_APP/NVR_UI/...`。
   只剥字面量 `trunk/` 会得到 `NVR_APP/NVR_UI/...`，与工作副本键 `NVR_UI/...` 永不相交。
   → 候选前缀改为「`trunk` + 项目仓库路径中 `branches`/`tags` 段之前的各级前缀」，
   **最长优先**逐个尝试，剩余相对路径仍须 ∈ 工作副本路径集合（防误收性质不变）。
   注意：9.3 中「fgv100 有 17125 条 trunk 祖先路径」是**误标**——17125 实为 fgv100
   `commits` 的去重路径总数（其中非项目前缀仅 1 条），当前 dev 库没有可证实的嵌套祖先数据；
   该布局本身真实存在，`svn cp` 出来的嵌套分支一定会踩到，故按结构覆盖而非按现网数据取舍。

2. **回填触发盲区**：9.5 的「留给回填补齐」依赖两个假设，评审确认二者都不成立：
   - 新项目首同步走实时管道（不传 `knownPaths`），索引 max 立刻追平 `commits` max →
     只比较 `max(revision)` 的缺口查询永远看不见漏掉的祖先路径；
   - 回填时工作副本暂不可用（`knownPaths` 为 `undefined`）仍写成功审计 → 缺口被闭合。
   → 补两处：① 项目**首同步（`fromRev === 1`）**收入一次 `knownPaths`（一次性 readdir
   换正确性）；② 回填审计记录 `criteriaVersion` 与 `knownPathsAvailable`，缺口查询把
   「从未按当前判据且工作副本可用地回填过」也算作缺口，下次启动自愈重试。

3. **与 history 的关系**：history 是任意后缀匹配，目录列表是「祖先前缀 + 工作存在性」。
   两者对**兄弟分支同名路径**有意不同（history 会命中，目录列表不收）——这是防误收的
   刻意取舍，写入 delta spec，不再宣称「口径完全一致」。
