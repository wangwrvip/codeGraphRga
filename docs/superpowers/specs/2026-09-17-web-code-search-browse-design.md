---
comet_change: web-code-search-browse
role: technical-design
canonical_spec: openspec
archived-with: 2026-09-17-web-code-search-browse
status: final
---

# Design Doc：检索/浏览/SVN 历史（web-code-search-browse）

> 上游事实源：`openspec/changes/web-code-search-browse/`。平台基座事实（change 1/2 已归档）：NestJS api(:3100 dev)/worker/web、鉴权两级、commits 缓存表（impact 预留列）、svn-client（log/diff/info/cat）、CliCodegraphClient（init/indexAll/status）、统一链接约定 `/browse/<productSlug>/<projectSlug>/<path>#L<n>`。FGV100 索引 62,483 节点可作真实集成对象。

## 1. codegraph-client 只读查询面

```ts
// packages/codegraph-client/src/query-client.ts（新，与 CliCodegraphClient 同 spawn 模式）
query(dir, search, opts?: { kind?: string; limit?: number }): Promise<SearchHit[]>
callers(dir, symbol, opts?: { limit?: number }): Promise<CallerRef[]>
callees(dir, symbol, opts?: { limit?: number }): Promise<CalleeRef[]>
```

- 命令映射（change 1 实测）：`query -p <dir> -l <n> [--kind k] <search> --json`、`callers -p <dir> -l <n> <symbol> --json`、`callees -p <dir> -l <n> <symbol> --json`；60s 超时；JSON 解析失败按错误抛出。
- **取舍**：spawn 每查询（~50ms）而非进程内嵌库——免 SQLite 连接管理、与 change 2 的 CLI 事实源一致；查询量上来后再评估嵌库（适配器位保留）。

## 2. 检索 API（apps/api/src/search，登录可读）

```
GET /projects/:id/search?q=&mode=symbol|full&limit=20     mode=full 走 FTS5（query 同入口，CLI 侧区分）
GET /projects/:id/symbols/:name/callers | /callees?limit=
响应项：{ name, kind, path, line, url }   // url = linkify(...)，前端直接可点
```

- 校验：q 必填非空、limit 钳位 [1,50]、mode 白名单；项目不存在 404。
- 服务层把 CLI 结果的相对 path 转绝对 workdir 路径再生成 url。

## 3. 代码浏览（apps/api/src/browse + web /browse）

- `GET /projects/:id/tree?path=`：读工作副本目录（fs.readdir withFileTypes），懒加载——每层只返回直接子项（目录在前）；返回 `{ dirs: string[], files: {name,size}[] }`。
- `GET /projects/:id/file?path=rel`：**安全收口**——
  1. `resolve(workdir, rel)` 必须 `startsWith(resolve(workdir) + sep)`；
  2. `realpath()` 复核（符号链接逃逸）同样前缀断言；
  3. size > 1MB → 413；首 8KB 含 NUL → 415（二进制不可预览）；
  4. 返回 `{ content, size, lineCount }`。
- web `/browse/:productSlug/:projectSlug/**`：el-tree 懒加载（load 回调按 path 取子层）+ **Shiki** 异步 highlighter（按需加载 c/cpp/h/js/ts/xml grammar）+ 行号 gutter + `#L<n>` 滚动；页面顶部显示项目 status/index_status 徽标（浏览的是工作副本现状）。

## 4. SVN 历史（apps/api/src/history）

- `GET /projects/:id/commits?author=&from=&to=&q=&page=&pageSize=50`：查 commits 缓存表（WHERE 拼接全参数化）；响应带 `asOf`（sync_events 最近 ok 时间）。
- **滞后回源**：`max(revision) < head` 时返回 202 语义字段 `syncing: true` 并由 api 入队 sync（复用 change 2 管道第④步补 commits）；本次仍返回缓存数据 + asOf。
  - `head` 定义 = **项目路径级**最新版本，取 `svn log <svn_url> --limit 1` 的最新一条（60s 内存缓存），与 worker 第④步同一定义。
  - **不可用 `svn info` 的 `Revision`**：那是仓库**全局** HEAD。真实 FGV100 即反例——分支 `projectMixmultiple` 停在 r4156，而同一仓库 r4157–4160 改的是其他目录，用全局 HEAD 会让 `max(revision)` 永远追不上，`syncing` 恒真、每次读 `/commits` 都重复入队、前端 `/history` 5 秒轮询不停止。（2026-09-17 E2E 实测发现并修正）
- `GET /projects/:id/commits/:rev/diff`：`svn diff -c rev` 按需，**LRU 缓存**（key=`project:rev`，50 条，TTL 60s）；解析为文件数组 `[{path, additions, deletions, hunks}]`。
- `GET /projects/:id/compare?from=&to=`：`svn diff -r a:b` 同上（不缓存）。
- **降级**：svn 命令失败 → 503 + `{ reason: 'svn 不可达' }`；列表接口不受影响（纯缓存表）。

## 5. web 三页与链接收口

- `/search`：项目选择器（/projects 列表）+ 双 tab（符号/全文）+ 结果列表（每项 url 可点跳 /browse）。
- `/history/:slug`：过滤栏（author/时间段/关键字）+ 分页表格 + 行展开 diff（side-by-side，单文件折叠、>2000 行截断提示 + "展开"）+ 顶部"数据截止 asOf"提示 + syncing 轮询。
- **linkify 收口**（apps/web/src/utils/linkify.ts + packages/shared 补 `parseBrowseUrl`）：唯一生成/解析点；change 4 评审评论、change 5 AI 回答复用。

## 6. 测试策略

- **单测**：防穿越三例（`../`、绝对路径注入、symlink 逃逸）；二进制嗅探；limit/分页钳位；LRU 行为（命中/过期/容量）；diff 解析（真实 svn diff 输出样例）；linkify 往返。
- **集成**：真实 FGV100 只读（tree 根层、file picStore_DISK → 定位 :513、search symbol=picStore_DISK、callers 非空）；svnadmin 临时仓库（commits 回源、diff -c、compare）；不可达项目降级（503 + 列表照常）。
- **E2E**：`docs/kb-platform/e2e-search-browse.md` 记录（检索→点开→历史→diff→compare 全链 + 中文全文检索效果结论）。

## 7. 风险与边界

- [大 diff 渲染] 单文件折叠 + 2000 行截断 + 展开；前端虚拟滚动不在本期（YAGNI）。
- [中文 FTS5 分词弱] FGV100 中文注释样例实测；不达标 → 已知限制记录（符号检索/路径检索不受影响）。
- [工作副本未同步即浏览] 页面徽标提示现状；file 服务只读磁盘，无一致性保证（与 svn 语义一致）。
- [CLI spawn 并发] api 侧对同项目查询并发 ≤3（简单信号量），防用户狂点打满子进程。
- [回滚] 新增模块整体删除即可；不改 change 1/2 任何资产。
