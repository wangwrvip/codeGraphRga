# E2E：检索 / 浏览 / 历史三件套（web-code-search-browse · tasks.md 4.1–4.3）

- 日期：2026-09-17
- 拓扑：dev（api :3100 / worker / web :5173 / pg+redis compose）
- 方式：REST API 驱动 + DB/日志/SVN/文件系统证据；SPA 三路由可达性与构建产物单独验证。
  **浏览器点击/渲染类步骤未机器验证**（本机无 playwright/puppeteer/chromium），详见「已知限制」。
- 被测对象：`surveillance / fgv100`（DB id=3，真实只读工作副本）

## 基线

- `pnpm -r build` 通过；`pnpm test:unit` 96/96；`KB_IT=1 pnpm test:int` 56/56
- `svn info products/surveillance/fgv100` → `Revision: 4160`、**`Last Changed Rev: 4156`**
  （分支 `projectMixmultiple` 停在 4156；4160 是仓库全局 revision，r4157–4160 改的是同仓库其他目录）
- dev 库：`fgv100` status=ready / index_status=ready / last_synced_rev=4156 / commits 76 条
- `.codegraph/codegraph.db` 153 MB（change 1 建索引产物，本 change 全程只读）

## 步骤与证据

### 1. 未登录 401

```
GET /projects/3/search?q=x              → 401
GET /projects/3/commits                 → 401         （集成用例覆盖）
POST /auth/login {admin}                → 200 + httpOnly Set-Cookie
```

SPA 侧 `curl` 对 `/search`、`/browse/**`、`/history/**` 均返回 200 + `<div id="app">`。
**但这条证据只能证明 vite dev 的 SPA fallback 生效，证明不了前端路由匹配正确**——`/browse/**` 的路由当时
其实永不匹配（浏览器里是空白页），而 `curl` 照样回 200。该缺陷由代码审查发现并修复（见「本轮审查修复」），
现由 `apps/web/src/routes.spec.ts` 锁定 URL 契约（含 `#L` 行定位链接）。路由守卫的跳转行为仍未机器验证。

### 2. 符号检索 → 定位链接

```
GET /projects/3/search?q=picStore_DISK →
[{"name":"picStore_DISK","kind":"function","path":"libStore/StorePicMgr.c","line":513,
  "url":"/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513"}]
```

与实施计划 Task 11 第 2 步的预期逐字段一致。

### 3. 调用链

```
GET /projects/3/symbols/picStore_DISK/callers →
[{"name":"picStoreFromFile","kind":"function","path":"libStore/StorePicMgr.c","line":583,...}]

GET /projects/3/symbols/picStoreFromFile/callees →
[{"name":"picStore_DISK","kind":"function","path":"libStore/StorePicMgr.c","line":513,...}]
```

双向自洽（callers 的返回值正是 callees 的输入）。

### 4. 中文全文检索效果评估（tasks.md 4.2）

实测词与结果：

| 查询 | 命中数 | 说明 |
|------|--------|------|
| `移动窗口` | 6 | `/****移动窗口，在此程序中设置为不可移动****/` 中 `/` 与 `，` 之间的整段 |
| `在此程序中设置为不可移动` | 6 | 同注释内 `，` 与 `*` 之间的整段 |
| `不可移动` | **0** | 同段内**子串**——不命中 |
| `设置` | **0** | 更短子串——不命中 |
| `SoftKeyBoard` | 20 | ASCII 标识符正常分词 |
| `抓图` | 0 | 见下方更正 |

**结论**：全文索引走 FTS5，tokenizer 把**连续 CJK 视为单一 token**，因此中文只能按标点切段做
**整段精确匹配**，无分词、无子串、无跨标点匹配。符号检索与路径定位不经过该 tokenizer，不受影响。

**对实施计划预设结论的更正**：计划曾以「`抓图` → 0 条」作为「中文无分词导致漏检」的证据。
实测 `grep -rl 抓图 products/surveillance/fgv100` **全仓 0 命中**——该词本就不在语料中，
0 条与分词无关，不能作证据。上表中的 `不可移动` / `设置` 才是判别性证据（词存在于同一注释段内而仍 0 命中）。

**降级策略**：维持现状即可（符号检索/调用链/路径定位是主要入口，均不受影响）。
若后续需要中文子串检索，评估 `trigram` tokenizer——已列为设计文档风险项，不在本 change 范围内。

### 5. 目录树与文件浏览

```
GET /projects/3/tree                → 根层 37 个目录（diskop / ff_mpi / libStore / NVR_UI …）
GET /projects/3/tree?path=libStore  → files: avilib.c, diskManager.c, ffmp4.cpp …
GET /projects/3/file?path=libStore/StorePicMgr.c
                                    → {content, size, lineCount}；第 513 行 = int picStore_DISK(char *picBuff,...)
```

- 根层目录中**无** `.svn` / `.codegraph` 等隐藏目录（后端已过滤）
- 第 513 行内容与步骤 2 的符号命中位置一致，定位链接语义闭环

### 6. 历史列表与 asOf / syncing

```
GET /projects/3/commits?page=1&pageSize=5 →
{total:76, page:1, pageSize:5, asOf:"2026-09-17T04:58:07.347Z", syncing:true,
 items:[{revision:4156, author:"wangwenrong260601", date:"2026-08-31T02:10:46.114Z",
         message:"gb28281 use sip_sharemeory", changedCount:1}, ...]}
```

`total=76` 与缓存行数一致；`asOf` 取自 sync_events 最近一次 `svn ok`。

**`syncing` 一度恒为 true——本轮 E2E 发现并已修复（见「本轮发现」）**。修复后同一请求：

```
{total:76, ..., asOf:"2026-09-17T09:15:28.872Z", syncing:false}
```

后端行为正确（缓存已追平该分支路径），前端 5 秒轮询随之停止。

### 7. 过滤与分页

| 过滤 | 结果 |
|------|------|
| `author=wangwenrong260601` | total 10，返回项的 author 全为该值 |
| `q=gb28281`（关键字） | total 2：`gb28281 use sip_sharemeory`、`resolve FGV100 gb28281 bug` |
| `from=2026-08-01&to=2026-08-31` | total 4 |
| `pageSize=999` | 钳位为 100（集成用例覆盖） |

### 8. 单提交 diff 与 LRU

```
GET /projects/3/commits/4156/diff
→ [{"path":"app_config","additions":1,"deletions":1,
    "hunks":[{"oldStart":18,"oldLines":7,"newStart":18,"newLines":7,
              "lines":[{"t":" ","s":"GDB=gdb-6.8"}, ..., {"t":"-","s":"APP_STANDARD=..."}]}]}]

第二次同 rev 请求 → HTTP 200，耗时 0.0025 s（LRU 命中）
```

### 9. 两 revision 对比

```
GET /projects/3/compare?from=4155&to=4156   → 1 个文件（app_config）
GET /projects/3/compare?from=4156&to=4155   → 400 {"message":"from 必须小于 to","error":"Bad Request"}
```

### 10. 路径穿越（tasks.md 4.3）

| 请求 | 结果 |
|------|------|
| `?path=../../.env` | **403** |
| `?path=%2Fetc%2Fpasswd`（绝对路径） | **403** |
| `?path=..%2Ffgv100%2Fx.c` | 404（未逃逸出项目根，目标文件不存在） |
| `?path=libStore/StorePicMgr.c` | 200 + 文件内容 |

### 11. SVN 不可达降级（tasks.md 4.2 后半）

临时项目 `surveillance / kb-down`，svnUrl=`https://127.0.0.1:1/svn/nope`，手工种入 1 条缓存提交：

| 请求 | 结果 |
|------|------|
| `GET /projects/5/commits` | 200，缓存为事实源（1 条），`syncing:false` |
| `GET /projects/5/commits/100/diff` | **503** `{"reason":"svn 不可达"}` |
| `GET /projects/5/compare?from=99&to=100` | **503** `{"reason":"svn 不可达"}` |

**字面偏差如实记录**：计划预期该场景列表会带「数据截止 asOf」提示条，实测为 `asOf: null`。
原因是 `asOf` 取自 sync_events 的最近 `svn ok` 事件，而该项目从未同步成功过，没有可展示的截止时间。
对已同步过的项目（步骤 6 的 fgv100）asOf 正常。此为预期内的语义，非缺陷。

清理已执行：kb-down 的项目行 / commits / sync_events 及工作副本目录均已删除。

## 本轮发现并修复的缺陷

两个缺陷均为 E2E 执行中发现，均已修复并带回归用例（详见对应 commit）：

1. **`syncing` 恒真（commit 5d80ba3，tasks.md 4.6）**
   API 用 `svn info` 的 `Revision:`（仓库**全局** HEAD=4160）对比 commits 缓存的 `max(revision)`（路径级 4156）。
   同仓库 r4157–4160 改的是本分支以外的目录，`maxRev` 永远追不上全局 HEAD → `syncing` 恒真、
   每次读 `/commits` 重复入队、前端 `/history` 5 秒轮询不停止。
   修法：head 改取 `svn log <svn_url> --limit 1` 的最新一条（项目路径级），与 worker 第④步同一定义。
   回归用例构造第二个 svnadmin 临时仓库（r1 导入 trunk、r2 只提交 other/），断言 syncing=false 且不入队；
   同时保留反向用例（缓存 1 < head 2 → syncing=true）确认功能未被改废。

2. **集成套件文件级并行互删夹具（commit 74629a3，tasks.md 4.5）**
   多个 `*.int.spec.ts` 共用 `kb_test` 且各自建删夹具，vitest 默认并行下互删对方依赖的行
   （browse 删共享 `fgv100` → search 后半段 404；master-key 删 `cred_enc` 非空项目 → worker 凭据用例取不到 `it-cred`）。
   修法：`test:int` 加 `--no-file-parallelism`。

回归：`pnpm -r build` 通过；`pnpm test:unit` 96/96；`KB_IT=1 pnpm test:int` 56/56。

## 代码审查修复轮（`review_mode: standard`，范围 e6a2372..HEAD）

审查发现 3 个 CRITICAL，全部已修且带回归用例——**三个都是测试全绿时依然存在的缺陷**，值得记录：

### CRITICAL-1 `/browse/**` 路由永不匹配（整页空白）

`apps/web/src/router.ts` 用的是 `/browse/:productSlug/:projectSlug/*`。vue-router 4.6.4 里**裸 `*` 编译出的
模式匹配任何路径都不命中**（`resolve()` 返回 `matched: []`）；而 `:path(.*)*` 会得到**数组**参数，BrowseView 的
`routePath()` 会渲染出空路径。正确写法是计划里原本写的 `:path(.*)?`（字符串参数）。
影响面：检索结果跳转、目录树点击、以及对外分享的 `#L` 定位链接全部失效——即本 change 的头号入口。
**为什么没被测试发现**：vite 的 SPA fallback 对任何路径都回 200，`curl` 级别的「三路由可达」检查看不出来。
现由 `apps/web/src/routes.spec.ts` 用 `createMemoryHistory` 直接断言 URL 契约（含 `#L` 与多级子目录）。

### CRITICAL-2 DiffViewer 在每个 hunk 下重复渲染整个文件

模板在 `v-for hunk` 内层调用按**整文件**构建的函数，N 个 hunk 就把文件渲染 N 遍，`@@` 头还被当成代码行；
截断也变成「把每份副本各截一次」。已把行构建抽成 `apps/web/src/utils/diff-rows.ts` 纯函数并改为按文件渲染一次，
`diff-rows.spec.ts` 用多 hunk 夹具逐行精确比对（重复渲染必然被抓到）。

### CRITICAL-3 `tree` 漏掉 realpath 收口（符号链接越界）

`browse.service.ts` 的 `file()` 有 `guard()`，`tree()` 只有词法 `safeAbs`——而 `readdir` 会跟随最终组件的
符号链接，因此 `GET /tree?path=<外指符号链接>` 能列出 workdir 之外的目录内容。集成夹具里可稳定复现
（目标目录含 `secret.txt`，修复前返回 200 并列出）。另修 `readdir` 的 ENOENT/ENOTDIR 未处理导致的
`?path=nope` **500**（应 404）。已补 `tree` 的三个边界用例。
注：真实 FGV100 的目录符号链接都是相对路径（`-> ../src`，未逃逸），绝对链接指向 /tmp 的文件，
故当前数据集不可直接利用；但计划明确要求「三重收口」，且任何含外指目录链接的项目都可被利用。

### 其余已修（Important）

- head 探测改用短超时实例（10s，而非继承 `SVN_TIMEOUT_MS=600s`）并加 15s 失败负缓存——否则 svn 卡死时
  读路径会被拖到 10 分钟且每个请求都重新 spawn。用例在 PATH 前置假 `svn` 计数，直接观测调用次数
  （禁用负缓存时该用例失败：两次请求 spawn 2 次）。
- `LRU` 用例原只断言「两次响应相等」（没缓存时同样成立）；改为把上游 `svn_url` 改坏后断言同 rev 仍 200、
  未缓存 rev 才 503——真正区分出缓存是否被使用。
- 符号检索/调用链补「索引未就绪 → 409」前置（原先只有全文面拦截，符号面会冒成 500）；`limit` 钳位用例
  补齐上下界（原先只断言 `<=50`，默认 20 也满足）。
- `apps/web/.vite/deps/*`（16 文件、9.8 MB 构建缓存）误入库：加 `.gitignore` 规则并 `git rm --cached`。

### 已接受、不修（Minor，理由记录）

- `linkify.buildBrowseUrl` 未对 `path` 做百分号编码：含 `?`/`#`/`%` 的文件名会破坏往返。FGV100 当前无此类文件，
  属潜在问题，改动面涉及 shared 契约，留待后续 change。
- `history.service` 中按 `svn_url` 剥离仓库根的代码为死代码（实测 svn diff 输出的是 URL 相对路径）；
  保留无害但注释不准确，后续清理。
- 隐藏项过滤同时隐藏隐藏**文件**，且 `isFile()/isDirectory()` 对符号链接均为假 → FGV100 的 63 个符号链接
  在树中不可见。此为计划既有取舍，作为已知行为记录。
- `search` 侧 codegraph CLI 失败仍冒 500（未映射 503）：需要 CLI 失败夹具，影响面小（5xx 语义略不准），
  留待后续 change。

## 结论

三件套后端语义与安全边界全部实测通过：符号检索与定位链接闭环、调用链双向自洽、目录树懒加载与
行定位正确、历史列表/过滤/分页/diff/对比正确、401/403/503 三类边界符合设计。前端三路由可达且按页分包
（`SearchView-*` / `BrowseView-*` / `HistoryView-*`）。

## 已知限制

1. **浏览器交互与渲染未机器验证（盲区里查出两处功能性缺陷，已修）**：本机无 playwright/puppeteer/chromium，
   Shiki 高亮渲染、el-tree 展开、`#L` 滚动落点、syncing 轮询的 Network 观察、点击结果跳转等步骤均未机器验证。
   **这不是「仅视觉未验证」**：本轮代码审查正是在这个盲区里查出两个**功能性**缺陷——`/browse/**` 路由永不匹配
   （浏览器里整页空白）、`DiffViewer` 在每个 hunk 下重复渲染整个文件。二者均已修复并补了回归用例
   （`apps/web/src/routes.spec.ts`、`apps/web/src/utils/diff-rows.spec.ts`），但**人工浏览器复核仍是必要的收尾动作**
   （建议至少走一遍步骤 2/3/5/6/8/9 的前端表现）。
2. **中文全文检索为整段精确匹配**（步骤 4），无分词/子串/跨标点匹配；符号检索与路径定位不受影响。
3. **head 探测成本**：`syncing` 判定由一次 `svn info` 改为一次 `svn log --limit 1`（60s LRU 缓存内），
   换取 api 与 worker 的 head 定义一致。
4. **dev 库遗留**：`surveillance / kb-broken`（id=4，指向真实 fgv100 的 SVN URL，76 条缓存）非本 change 产物，
   疑似更早会话残留；未擅自删除，需人工确认后清理。
