# Brainstorm Summary

- Change: browse-file-last-commit
- Date: 2026-10-21
- 状态：三节设计已逐节获得用户认可（含 1.3 目录行显示最后提交）；3 处边界补强与 1 条 Spec Patch 已于 2026-10-21 确认并并入。

> 本文件是压缩恢复检查点，也是 Design Doc 的骨架来源。
> 三节内容由用户于 2026-10-21 重新提交后落盘；对原转写中明显被截断的个别词（如 `toProjectRelativePath`、`ProjectFileTree`、`/browse/<product>/<project>/<path>`）做了还原，不新增任何设计决策。
> 契约的最终形态以第 3 节 3.1 的兼容性修正为准（`dirs` 保持 `string[]`）。

## 第 1 节 数据层与同步写入（已确认）

### 1.1 表结构

```sql
CREATE TABLE file_last_commits (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path       TEXT    NOT NULL,          -- 项目相对路径，与 /tree、/file 同坐标系
  revision   INTEGER NOT NULL,
  PRIMARY KEY (project_id, path)
);
```

- 只存 `revision`，作者/时间/日志通过 `(project_id, revision)` 关联 `commits`；`ux_commits_project_rev` 唯一索引保证 join 是索引等值查找。
- 不存 `message`，避免每个文件行复制一份提交日志。
- 主键即目录查询用的索引：`WHERE project_id = $1 AND path = ANY($2)`。

### 1.2 同步写入（SvnSyncProcessor 第 ④ 步）

对每条新提交，在写完 `commits` 后追加一条批量 upsert：

1. 用 `toProjectRelativePath(project.svnUrl, rawPath)` 把仓库根锚定路径归一成项目相对路径（复用现有函数，不另写一套）。
2. 每条提交内按路径去重。
3. 一条 SQL 完成：

```sql
INSERT INTO file_last_commits (project_id, path, revision)
SELECT $1, p, $2 FROM unnest($3::text[]) AS p
ON CONFLICT (project_id, path) DO UPDATE
SET revision = EXCLUDED.revision
WHERE file_last_commits.revision < EXCLUDED.revision;
```

- `WHERE revision < EXCLUDED` 让写入与顺序无关：`svn log` 默认新→旧，重放/回填交错也不会把新版本写回旧值。
- 与 `commits` 的 upsert 一样是幂等的，不需要额外事务；同步重试安全。

### 1.3 目录行也要有最后提交（已确认：做）

GitHub 仓库首页的文件夹行同样显示 Last commit。实现成本很低：写文件路径时，顺手把它的祖先目录也 upsert 同一 revision。

- `src/nvram/a.c` → upsert `src/nvram/a.c`、`src/nvram`、`src` 三行。
- 行的增长倍数是目录深度（通常 2–4 倍），十万路径量级仍可忽略。
- 目录行的「最后提交」= 该目录下最近一次变更，与 GitHub 语义一致。

### 1.4 存量项目回填

新表对已有项目是空的，需要一次性回填。方案：

- `commits` 表里已经有全量历史（首同步从 r1 开始），不需要再碰 SVN。
- 新增一个 worker 一次性任务：按 `project_id + revision` 升序分页扫描 `commits`，对每批 `changed_files` 做同样的归一 + upsert（含祖先目录）。
- 触发：worker 启动时扫描「有 `commits` 但没有 `file_last_commits` 行」的项目，按项目入队一个固定 `jobId` 的幂等任务；BullMQ 自带重试，进程中断后重跑也安全。
- 回填完成前，API 对查不到的路径返回 `lastCommit: null`，前端显示 `—`，不报错。

### 1.5 删除/改名的处理

- 删除的文件不会出现在 `readdir` 结果里，旧行不影响读。
- 改名 = 旧路径删除 + 新路径新增，新路径会正常 upsert。
- 可选增强：让 `parseSvnLogXml` 保留 action 属性，遇到 `D` 时删行，控制表体积；不是首期必需。

## 第 2 节 接口契约与前端（已确认）

### 2.1 `GET /projects/:id/tree` 扩展

响应从「只有名字/大小」扩成带最后提交：

```ts
interface CommitBrief {
  revision: number;
  author: string;
  date: string;      // ISO
  message: string;   // 服务端截到 200 字符，前端只显示首行
}
```

初版曾把 `dirs` 改为对象数组；**第 3 节 3.1 已修正为纯增量契约**，最终形态：

```ts
interface TreeResp {
  dirs: string[];                                   // 保持不变
  files: Array<{ name: string; size: number; lastCommit: CommitBrief | null }>;
  dirLastCommits: Record<string, CommitBrief>;      // 目录名 → 最后提交（新增）
  asOf: string | null;                              // 最近一次 svn 同步成功时间，与历史页同口径
}
```

- `dirs` 保持 `string[]`，老代码 `dirs.map(d => ...)` 不受影响；新组件从 `dirLastCommits[d]` 取目录提交。
- 实现：`readdir` 之后，把本目录所有条目的项目相对路径拼成一个数组，发一次查询：

```sql
SELECT f.path, c.revision, c.author, c.commit_date, left(c.message, 200)
FROM file_last_commits f
JOIN commits c ON c.project_id = f.project_id AND c.revision = f.revision
WHERE f.project_id = $1 AND f.path = ANY($2::text[]);
```

- 查不到的路径回 `lastCommit: null`（未版本化文件、回填未完成），前端显示 `—`。
- `asOf` 复用 `@kb/kb-core` 的 `queryAsOf`，目录页不再需要额外请求。

### 2.2 共享目录列表组件

新增 `apps/web/src/components/DirectoryTable.vue`（展示型，不取数）：

| 列 | 内容 |
|---|---|
| 名称 | 图标 + 文件名；目录行可点击进入下一级 |
| 最后提交 | `r123 · 提交信息首行`，整块可点击 |
| 时间 | 本地化时间，可点击 |

- 点击版本号 / 提交信息 / 时间 → `/diff/<product>/<project>?rev=N`（整修订 diff，按用户选择）。
- 无提交信息时该行显示 `—`，不可点击。
- 长提交信息单行省略 + `title` 提示；窄屏隐藏时间列，保留名称与提交信息。
- 目录行与文件行的点击行为由父组件决定（详情页 vs 浏览页分流）。

### 2.3 代码浏览页

- 右侧 `.dir-list` 换成 `DirectoryTable`，数据来自现有的 `/tree` 请求，不新增请求。
- 目录行 → 现有 `openEntry` 路由；文件行 → 打开文件；提交信息 → `/diff?rev=N`。
- `.pane` 的 80vh 内滚结构、面包屑、History 按钮全部保持不变。

### 2.4 项目详情页（改成 GitHub 式平铺列表）

主列结构从「一张卡里塞文件树」改为：

```text
[最新提交行（保留现有）]
[面包屑：fg100 / src / nvram]
[DirectoryTable: 名称 | 最后提交 | 时间]
```

- 当前目录用 `?path=<项目相对目录>` 表示，默认根目录；刷新、分享链接都能停留原目录。
- 目录行点击只改 `?path=`，留在详情页；文件行点击走现有 `/browse/<product>/<project>/<path>`。
- 面包屑首段是项目名（跳回根目录），逐段可点。
- 原 `ProjectFileTree` 移到右侧栏，放进一个默认收起的「文件树导航」折叠卡；窄屏下同样可展开。
- 详情页已有 5s 轮询；监听 `p.lastSyncedRev` 变化，变化时重拉当前目录，同步完成后自动看到新提交。
- 加载中显示骨架屏，加载失败显示 `el-alert`，目录为空显示 `el-empty`，与浏览页现有形态一致。

### 2.5 组件复用边界

- `DirectoryTable` 只管展示和发出 `openDir` / `openFile` / `openCommit` 三个事件。
- 取数分别留在 `BrowseView` 和 `ProjectDetailView`：两页的路径语义不同（浏览页是路由路径，详情页是 `?path=`），共用展示层即可。

## 第 3 节 兼容性、边界、测试与上线（已确认）

### 3.1 接口兼容性修正（对第 2 节的微调）

第 2 节把 `dirs` 从 `string[]` 改成了对象数组，这对「新旧镜像混跑」是破坏性变更。改为纯增量契约，老前端不改也能跑：

```ts
interface TreeResp {
  dirs: string[];                                   // 保持不变
  files: Array<{ name: string; size: number; lastCommit: CommitBrief | null }>;
  dirLastCommits: Record<string, CommitBrief>;      // 目录名 → 最后提交（新增）
  asOf: string | null;                              // 新增
}
```

- 老代码 `dirs.map(d => ...)` 不受影响；新组件从 `dirLastCommits[d]` 取目录提交。
- 文件侧只是在既有对象上追加字段，同样向后兼容。

### 3.2 边界与失败处理

| 场景 | 行为 |
|---|---|
| 文件/目录未版本化，或回填未完成 | `lastCommit: null` / map 里没有 → 显示 `—`，不可点击 |
| `commits` 行缺失但 `file_last_commits` 有记录 | join 不到 → 当 `null` 处理，不报 500 |
| 文件被删除 / 改名 | 旧行不参与展示；新路径在同批或后续提交里正常 upsert |
| 同一提交里先删后加（replace） | 只做 upsert，不做删除；最终展示以工作副本现存路径为准 |
| 提交乱序重放 / 回填与实时同步交错 | `WHERE revision < EXCLUDED.revision` 保证不回退 |
| 工作副本已更新但 `commits` 写入失败 | 该项目状态置 error 并重试；期间新文件显示 `—`，恢复后自愈 |
| 目录极大（数千文件） | 仍是一次 `ANY` 查询；日志截断 |
| 路径坐标 | 写入前统一 `toProjectRelativePath` 精确匹配，不用 `LIKE` |
| 大小写 / `%` `_` / 中文 | 全部按文本精确匹配，无通配符注入面 |
| 权限 | 沿用 `ProjectAccessGuard`，不新增鉴权分支 |

### 3.3 回填执行细节

- 按 `commits.id` 升序分页（`WHERE project_id = $1 AND id > $cursor ORDER BY id LIMIT 1000`）。
- 每批：归一路径 → 展开祖先目录 → 批量 upsert；单批失败整批重试，幂等。
- 每个项目一个固定 `jobId` 的幂等任务，worker 重启不会重复排队。
- 审计：`kind='svn'`，`detail={phase:'file-revisions-backfill', scanned, written}`，控制 detail 体积。
- 回填期间读路径正常服务，只可能多几个 `—`。

### 3.4 测试策略

| 层 | 测什么 |
|---|---|
| worker 单测 | 路径归一与祖先展开；乱序 revision 不回退；空 `changed_files`；删除/改名；重复执行幂等 |
| api 单测 | `/tree` 对文件/目录返回 `lastCommit` 与 `dirLastCommits`；查不到时回 `null`，不抛错、不透露内部错误 |
| 集成 | 临时 SVN 仓库跑同步管道，断言表行数与 revision；seed `commits` 后跑回填，断言结果一致 |
| web | 沿用仓库现有源码断言方式：浏览页/详情页引用共享组件、`?path=` 状态、点击生成 `/diff?...rev=N` |
| 构建 | `pnpm test:unit` 全量 + `pnpm --filter @kb/web build` |

### 3.5 上线顺序与风险

1. 迁移建表（additive，不锁存量表）。
2. 部署 worker：启动后自动发现「有 `commits`、无索引行」的项目并回填。
3. 部署 api + web：目录页开始显示提交列；老页面/老镜像因契约增量不受影响。
4. 回填完成前，界面显示 `—`，无错误、无阻塞。

主要风险：

- **写放大**：每个提交按路径数 × 目录深度写行；十万路径量级仍是小表，可接受。
- **回填耗时**：大仓库一次性扫描 `commits`，预计分钟级；放在独立幂等任务里，不阻塞同步。
- **表体积**：删除路径留脏行；首期接受，后续可按 `action=D` 清理或定期 VACUUM。
- **展示新鲜度**：最多滞后一个 watch 周期；详情页随 5s 轮询刷新，浏览页在切换目录时重新取数。

### 3.6 明确不做

- 不引入 `svn list -v` / 手动刷新校准路径。
- 不做目录分页、作者头像、单文件历史点击（点击统一跳整修订 diff）。
- 不在首期清理删除路径的脏行。

## 已确认补强（已并入 design.md / tasks.md / spec.md）

- **补强 1（项目外路径过滤）**：`svn_url` 指向项目子目录时，归一后仍不含项目段前缀的路径丢弃；`svn_url` 为仓库根、非 URL 或无法解析时按项目相对处理。过滤逻辑放在 worker 新纯函数中，不改 `toProjectRelativePath`。
- **补强 2（回填缺口自愈）**：触发条件为「无索引行，或 `max(file_last_commits.revision) < max(commits.revision)`」；扫描仍按 `commits.id` 升序从 0 分页（与 3.3 一致），已写行由单调条件跳过。
- **补强 3（失败隔离）**：索引写入失败只记审计、不阻断 SVN 同步与游标推进，缺口由回填补齐；`commits` 写入失败仍使该轮同步失败并重试。
- **Spec Patch**：`code-browse` 新增「直接访问或刷新 `/projects/<id>?path=<子目录>`」场景，断言面包屑定位且 URL 不被重置。

