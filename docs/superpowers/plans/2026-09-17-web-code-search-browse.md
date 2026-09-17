---
change: web-code-search-browse
design-doc: docs/superpowers/specs/2026-09-17-web-code-search-browse-design.md
base-ref: 3dca7635096d1c75d19a2a3b9bb9fa4df44c6fe1
archived-with: 2026-09-17-web-code-search-browse
---

# 检索/浏览/SVN 历史（web-code-search-browse）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 在已归档的平台基座（change 1/2）之上交付用户侧三件套——符号/调用链/全文检索 REST、只读代码浏览（目录树 + 文件 + 防穿越）、SVN 历史浏览（commits 缓存列表 + 按需 diff + 降级），以及 web 端 /search、/browse、/history 三页与统一定位链接收口，最后以 FGV100 真实工作副本完成全链路 E2E 与中文全文检索效果评估。

**架构：** api 侧新增 search/browse/history 三个 NestJS 模块（与既有 projects/sync 模块平级，全部只读）：检索符号面经 codegraph-client 新增的 `CodegraphQueryClient`（spawn 每查询、60s 超时，与 change 2 的 CLI 事实源一致），全文走 node:sqlite 只读直读项目 `.codegraph/codegraph.db` 的 FTS5（CLI 无全文命令，实测确认）；浏览直读工作副本，路径经 resolve+startsWith 与 realpath 双重收口；历史列表以 commits 缓存表为事实源，滞后时用 `svn info`（60s 内存缓存）判定并入队既有同步管道，diff/compare 用既有 `SvnClient.diff` 按需取 + 进程内 LRU 短缓存。web 侧 Vue Router 追加三路由，Shiki 做语法高亮，diff side-by-side 组件带分文件折叠与 2000 行截断。

**技术栈：** 沿用基座——pnpm 9.15 workspace、NestJS 10、TypeORM 0.3（只读查询）、BullMQ 5（复用入队）、Vue 3 + Element Plus + Vite、vitest 2（+unplugin-swc）、supertest；本 change 新增依赖仅 `shiki`（web），全文检索用 node 内置 `node:sqlite`（无新装包）。

**Spec：**
- 设计文档（技术事实源）：`docs/superpowers/specs/2026-09-17-web-code-search-browse-design.md`
- 任务边界：`openspec/changes/web-code-search-browse/tasks.md`
- Delta specs：`openspec/changes/web-code-search-browse/specs/code-search/spec.md`、`openspec/changes/web-code-search-browse/specs/code-browse/spec.md`、`openspec/changes/web-code-search-browse/specs/svn-history-view/spec.md`
- 上游基座（已归档）：`openspec/changes/archive/2026-09-17-setup-product-kb-import-fgv100/`（products/ 目录规范、FGV100 工作副本与索引）；平台源码在 `feature/20260917/web-kb-platform-foundation` 分支（见 Task 1）

## 两处设计口径的裁决（已定，执行者不要摇摆）

1. **检索实现方式**：openspec `design.md` 决策 1 写的是"库直查、不包 CLI 子进程"，但 design doc 定稿（`2026-09-17-web-code-search-browse-design.md` 第 1 节）已改为 **spawn 每查询（60s 超时）、与 change 2 的 CLI 事实源一致**。本计划按定稿执行：符号/调用链走 CLI spawn；**全文（mode=full）因 CLI 无全文命令，仍按 design doc 第 2 节走 FTS5**——api 用 `node:sqlite` 以 `readOnly` 直读项目自己的 `.codegraph/codegraph.db`（已实测可行，见"前置事实"），每次查询开/关连接，不做进程内常驻。
2. **定位链接格式**：openspec `design.md` 决策 4 写 `/browse/<project-slug>/<path>#L<line>`（二元），design doc 上游事实源写 `/browse/<productSlug>/<projectSlug>/<path>#L<n>`（三元）。采用**三元**格式——(product_id, slug) 是复合唯一键，二元 slug 无法唯一定位项目；二元写法视为简写。

## 全局约束（每个任务默认全部生效）

- **工作分支**：`main`（`.comet/current-change.json` selection 为 main + web-code-search-browse）。Task 1 先把平台基座从 feature 分支合入 main，之后所有任务在 main 上逐任务 commit。
- **提交信息**：conventional + 中文描述，末尾以 heredoc 追加 trailer：
  ```bash
  git commit -m "$(cat <<'EOF'
  feat(search): xxx

  Co-Authored-By: Claude Code <noreply@anthropic.com>
  EOF
  )"
  ```
  （下文每个 commit 步骤的 `-m` 均指含此 trailer 的完整消息。）
- **对既有资产的允许改动清单（白名单，超出即违反回滚约束）**：
  1. `apps/api/src/app.module.ts`——imports 数组追加 SearchModule/BrowseModule/HistoryModule；
  2. `packages/shared/src/index.ts`、`packages/codegraph-client/src/index.ts`——追加 export 行；
  3. `apps/web/src/api.ts`、`apps/web/src/router.ts`——追加类型/请求函数/路由；
  4. `apps/web/src/App.vue`——追加导航链接；
  5. `.gitignore`、Task 1 合并与补录（一次性环境修复）。
  其余 change 1/2 文件一律不改。**回滚 = `git revert` 本 change 的提交区间**，新增模块目录整体删除即可。
- **钳位与阈值（写死，勿自造）**：检索 `limit` 钳位 [1,50] 默认 20；分页 `page>=1`、`pageSize` [1,100] 默认 50；diff LRU：key=`{projectId}:{rev}`、容量 50、TTL 60s、进程内；HEAD 判定缓存：LruTtlCache(100, 60s)；文件上限 1MB=1_048_576 字节（超出 413）；二进制嗅探=首 8192 字节含 NUL（415）；同项目 CLI 查询并发 ≤3（信号量）。
- **svn 不改包**：`svn diff -c <rev>` 用既有 `SvnClient.diff(url, rev-1, rev, auth)` 等价实现（`-c rev ≡ -r rev-1:rev`），不给 `packages/svn-client` 加方法。
- **降级语义**：commits 列表接口里 `svn info` 失败一律吞掉（返回缓存数据、`syncing=false`），列表永因 svn 不可达而 5xx；diff/compare 接口 svn 失败 → `503`，响应体 `{ reason: 'svn 不可达' }`。
- **防穿越三重收口**（browse/search 供路径处统一走 `apps/api/src/browse/safe-path.ts`）：①词法——`resolve(workdir, rel)` 必须等于 `workdir` 或以其 + `sep` 为前缀，rel 含 NUL 直接拒绝；②物理——`realpath()` 后同样前缀断言（symlink 逃逸）；③错误映射——`PathEscapeError` → 403、`ENOENT` → 404。
- **只读铁律**：api 对 `.codegraph/`、工作副本、commits 表以外的业务表一律只读；`node:sqlite` 只用 `readOnly: true`；`products/` 数据区（GB 级 SVN 工作副本）任何任务不得写入——测试 fixtures 一律放 `os.tmpdir()` 并用 `KB_PRODUCTS_ROOT` 环境覆盖指向它；FGV100 只做真实只读断言。
- **CLI spawn 参数顺序**：`--json` 放在子命令名之后、位置参数之前，位置参数前加 `--`（防以 `-` 开头的搜索词被 commander 当 flag）：如 `['query','--json','-p',dir,'-l','20','--',q]`；超时 60s，到点 `SIGKILL` 并 reject。
- **commits 列表响应契约**：`{ total, page, pageSize, items[], asOf, syncing }`；`asOf` = `sync_events` 中该项目最近一条 `kind='svn' AND status='ok'` 的 `created_at`（ISO 字符串，可为 null）；`items[]` 项为 `{ revision, author, date, message, changedCount }`。
- **检索/调用链响应契约**：每项 `{ name, kind, path, line, url }`；`path` 是项目相对 POSIX 路径（CLI `filePath` 原样，不转绝对路径——设计文档第 2 节"转绝对 workdir 路径"仅指服务端用 `projectWorkdir` 拼绝对路径做安全与存在性判断，**响应与 url 一律用相对路径**）；`url` 由 shared 的 `buildBrowseUrl` 唯一生成。
- **dev 环境**：`docker compose -f ops/docker-compose.yml up -d postgres redis`（当前已在跑：ops-postgres-1 / ops-redis-1 healthy）；api dev `KB_API_PORT=3100`（`pnpm dev:api`，读仓库根 `.env`）；web dev `pnpm dev:web`（vite :5173，代理 /api → 127.0.0.1:3100）；PG 端口 5433、库名 `kb`；集成测试库 `kb_test`（不存在时先建：`PGPASSWORD=kb_dev_password psql -h 127.0.0.1 -p 5433 -U kb -d kb -c 'CREATE DATABASE kb_test'`）。
- **代理**：npm/pnpm 走 `http://192.168.50.32:7890`（根 `.npmrc` 已配），安装 shiki 时无需额外设置。
- **node 版本**：本机 v22.23.2。`node:sqlite` 在 ≥22.13 未加旗标可用（带 ExperimentalWarning，可忽略）；不要给脚本加 `--experimental-sqlite`。
- **测试分级**（design doc 第 6 节）：单测 = vitest 纯函数/spawn mock（`pnpm vitest run <文件>`）；集成 = `*.int.spec.ts` 需 `KB_IT=1` + dev pg/redis（库 `kb_test`）+ `svnadmin create` 临时仓库；E2E = 手动脚本记录 `docs/kb-platform/e2e-search-browse.md`。全量：`pnpm test:unit`、`KB_IT=1 pnpm test:int`。
- **语言**：代码注释、文档、提交信息、E2E 记录全部中文。

## 前置事实（执行者必读——全部为本机实测，勿凭想象改写）

1. **源码位置**：平台 TS 源码（apps/api、apps/worker、apps/web、packages/\*的 `src/`）只存在于 `feature/20260917/web-kb-platform-foundation` 分支（领先 main 24 个提交，merge-base=66f04ce）；main 在 merge-base 之后仅多 2 个 docs 提交（d70ec1e、3dca763）。**当前工作区磁盘上没有这些源码**（只有残留的 dist/node_modules），Task 1 合入后才能构建。
2. **合并冲突预判**（已用 `git merge-tree` 实测）：仅 2 处——`.comet/batches/product-code-kb-platform.json`（两边都改，取 main/ours）与 `.comet/current-change.json`（feature 侧删除、main 侧修改，保留 main/ours）。
3. **gitignore 足坑**：根 `.gitignore` 第 2 行 `products/`（无根锚点）把 `apps/api/src/products/`（既有源码模块）也忽略了——它从未进过版本库（feature 分支树中也是 0 个文件），目前只存在于磁盘。Task 1 修为 `/products/` 并补录提交。
4. **codegraph CLI 实测**（FGV100，62,483 节点，`products/surveillance/fgv100`）：
   - `codegraph query --json -p <dir> -l 20 -- picStore_DISK` → `[{"node":{"id":"function:…","kind":"function","name":"picStore_DISK","qualifiedName":"picStore_DISK","filePath":"libStore/StorePicMgr.c","language":"c","startLine":513,"endLine":577,…},"score":127.7}]`；`--kind` 短选项 `-k`；**中文注释词（如"抓图"）返回 `[]`**（CLI 只搜符号名）。
   - `codegraph callers --json -p <dir> -l 20 -- picStore_DISK` → `{"symbol":"picStore_DISK","callers":[{"name":"picStoreFromFile","kind":"function","filePath":"libStore/StorePicMgr.c","startLine":583}]}`；`callees` 同构（键名 `callees`）。两命令未出现在顶层 help 但真实存在。
5. **FTS5 实测**（`products/surveillance/fgv100/.codegraph/codegraph.db`，只读打开）：表 `nodes(…)` + 虚表 `nodes_fts(id, name, qualified_name, docstring, signature)`；`nodes_fts MATCH '"移动窗口"'` JOIN nodes 命中 3 条（docstring 恰有"移动窗口，…"整段）；nodes 总数 62,483；含中文 docstring 的节点 343 个。中文按"标点切段"整段命中、无分词——这就是 design doc 第 7 节"中文 FTS5 分词弱"的具体含义，E2E 按此记录结论。
6. **node:sqlite 实测**：`node -e "new (require('node:sqlite').DatabaseSync)('…codegraph.db',{readOnly:true})"` 在 v22.23.2 直接可用（仅 ExperimentalWarning）。
7. **DB 现状**（dev 库 kb @127.0.0.1:5433）：products：1=surveillance、2=router、3=industrial-pc、4=mcu；projects：`id=3 fgv100`（ready/ready，last_synced_rev=4156）、`id=4 kb-broken`（svn_url 与 fgv100 相同）。commits 两项目各 76 条、max(revision)=4156。**`svn info` 实测 HEAD=4160 > 4156——历史页滞后回源路径在真实环境可直接触发**。
8. **dev 凭据**（仓库根 `.env`，已存在）：KB_API_PORT=3100、KB_PG_PORT=5433、KB_ADMIN_USER=admin、KB_ADMIN_PASSWORD=kb_admin_dev_2026、KB_MASTER_KEY/KB_SESSION_SECRET 已配。svn 地址：`https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple`（匿名只读、自签证书——svn-client 已统一处理，本 change 不直接拼 svn 命令）。
9. **基座既有接口/工具速览**（都在 feature 分支源码里，签名勿改）：
   - 守卫矩阵：全局 `SessionsGuard`（未登录 401）+ `RolesGuard`（`@Roles('admin')` 才校验 403）；新控制器不加 `@Public()`/`@Roles()` 即"登录可读"。
   - `ProjectsService.get(id)` 抛 404；`ProjectViewDto` 含 `productSlug/slug/status/indexStatus/workdir`；`projectWorkdir(productsRoot, productSlug, projectSlug)` 在 `@kb/shared`。
   - `DATA_SOURCE` 注入令牌（`../bootstrap/data-source.provider`）；`DbModule` 全局可用。
   - `SyncQueueService.enqueueSync(projectId, 'auto')`：同项目单飞行、jobId=`project:{id}:sync`。注意 `SyncModule` **未 export** 它——HistoryModule 直接 `providers: [SyncQueueService]` 自持一个实例（BullMQ 同名 Queue 多实例安全）。
   - `SvnClient.diff(url, from, to, auth?)` 返回 stdout 字符串；`SvnClient.info(url, auth?)` 返回 `{ url, revision }`；`SvnAuth = { username?, password?, certPem? }`。凭据解密三元组在 `@kb/shared` 的 `createCredentialCipher(masterKey).decrypt({enc,iv,tag})`，projects 表密文列 `cred_enc/cred_iv/cred_tag`、证书列 `cert_enc/cert_iv/cert_tag`、`has_cert`。
   - vitest 根配置已带 `@kb/shared|db|svn-client|codegraph-client` → `packages/*/src` 别名；集成 spec 模式：`process.env.KB_PG_DB='kb_test'` + `createDataSource` + `runMigrations` + `NestFactory.create(AppModule, {logger:false})` + supertest cookie 登录（照抄 `apps/api/test/projects-api.int.spec.ts` 的 beforeAll/afterAll 骨架）。
   - web：axios 实例 `api`（baseURL `/api`，401 拦截跳登录）；路由守卫 `beforeEach` 调 `/auth/me`；`StatusBadge.vue` 接 `{ status: string }` props；Element Plus 全量可用（el-tree/el-tabs/el-table 等）。
10. **commits 表结构**（`packages/db`，勿改）：`commits(id, project_id, revision, author varchar(128), commit_date timestamptz, message text, changed_files jsonb, impact jsonb)`，唯一键 `(project_id, revision)`。同步管道第④步（worker）已在维护它。

## 执行顺序总览（11 个计划任务 ↔ tasks.md 条目）

```
T1  基座合入 main 与工作区收口            （环境前置）
T2  shared 定位链接收口 linkify            (1.3 前半)
T3  codegraph-client 只读查询面            (1.1 前半)
T4  api 检索 REST：符号/全文/调用链+信号量   (1.1 后半, 1.2, 1.3 钳位单测)
T5  api 浏览 REST：安全收口+树/文件          (2.1, 1.3 后半防穿越单测)
T6  api 历史：commits 列表+滞后回源          (3.1, 3.2 前半)
T7  api 历史：diff/compare/降级+解析器       (3.2 后半)
T8  web linkify 与 /search 页               (2.3)
T9  web /browse 页（el-tree+Shiki+#L）      (2.2)
T10 web /history 页（side-by-side diff）    (3.3)
T11 全链路 E2E、中文全文评估与文档收尾        (4.1, 4.2, 4.3, 4.4)
```

| tasks.md | 计划任务 | 勾选时点 |
|---|---|---|
| 1.1 | T2、T3、T4 | T4 |
| 1.2 | T4 | T4 |
| 1.3 | T2、T4、T5 | T5 |
| 2.1 | T5 | T5 |
| 2.2 | T9 | T9 |
| 2.3 | T8 | T8 |
| 3.1 | T6 | T6 |
| 3.2 | T6、T7 | T7 |
| 3.3 | T10 | T10 |
| 4.1 / 4.2 / 4.3 / 4.4 | T11 | T11 |

### Task 1: 基座合入 main 与工作区收口

**Files:**
- Modify: `.gitignore`（第 2 行 `products/` → `/products/`）
- 补录进版本库：`apps/api/src/products/*.ts`（4 个文件，见前置事实 3）
- 其余：merge 引入 `apps/api/src|apps/worker/src|apps/web/src|packages/*/src|ops/` 等全部平台源码

**Interfaces:**
- Consumes: 无
- Produces: main 分支上可构建、单测全绿的平台源码基线；后续所有任务在此之上工作

- [x] **Step 1: 确认工作区干净并合并 feature 分支**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
git status --porcelain   # 必须为空
git merge --no-ff feature/20260917/web-kb-platform-foundation
```

预期：合并因 2 个文件停下（见前置事实 2）。

- [x] **Step 2: 按预判解决冲突（都保留 main/ours）**

```bash
git checkout --ours .comet/batches/product-code-kb-platform.json
git add .comet/batches/product-code-kb-platform.json
git add .comet/current-change.json   # modify/delete 冲突：add 即保留 ours
git status --porcelain               # 确认无未处理冲突
git commit --no-edit
cat .comet/current-change.json       # 确认 selection 仍是 web-code-search-browse + main
```

- [x] **Step 3: 修 gitignore 根锚点并补录 products 模块源码**

`.gitignore` 第 2 行改为：

```gitignore
/products/
```

```bash
git add .gitignore apps/api/src/products
git status --porcelain   # 应看到 .gitignore 与 apps/api/src/products/{dto,products.controller,products.module,products.service}.ts
git commit -m "$(cat <<'EOF'
chore: 修正 .gitignore 根锚点并补录 products 模块源码

products/ 无锚点导致 apps/api/src/products/ 源码从未入库，收口为 /products/。

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

- [x] **Step 4: 基线验证（构建 + 全量单测）**

```bash
corepack enable && pnpm install          # node_modules 已在，秒级完成
pnpm -r build                            # shared → db → svn-client → codegraph-client → api/worker → web 全部成功
pnpm test:unit                           # 基座既有 59 个单测全绿
```

预期：`pnpm -r build` 无错误；`pnpm test:unit` 全部通过。若 kb_test 库不存在按全局约束补建；`KB_IT=1 pnpm test:int` 为可选冒烟（环境已在跑时建议跑一遍确认基线）。

- [x] **Step 5: 收尾确认**

`ls apps/api/src` 应出现 auth/projects/sync/queue 等目录；`ls packages` 出现 4 个包；`.env`、`ops/` 就位。工作区 clean。

### Task 2: shared 定位链接收口（buildBrowseUrl / parseBrowseUrl）

**Files:**
- Create: `packages/shared/src/linkify.ts`
- Test: `packages/shared/src/linkify.spec.ts`
- Modify: `packages/shared/src/index.ts`（追加一行 export）

**Interfaces:**
- Consumes: 无
- Produces: `@kb/shared` 导出——
  ```ts
  export interface BrowseLocation { productSlug: string; projectSlug: string; path: string; line?: number }
  export function normalizeRelPath(p: string): string
  export function buildBrowseUrl(loc: BrowseLocation): string
  export function parseBrowseUrl(url: string): BrowseLocation | null
  ```
  后续 T4（api 检索结果 url）、T8（web utils）、change 4/5 复用。

- [x] **Step 1: 写失败测试**

`packages/shared/src/linkify.spec.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { buildBrowseUrl, normalizeRelPath, parseBrowseUrl } from './linkify';

describe('linkify：统一定位链接（唯一生成/解析点）', () => {
  it('build：三元格式 + 行号', () => {
    expect(buildBrowseUrl({ productSlug: 'surveillance', projectSlug: 'fgv100', path: 'libStore/StorePicMgr.c', line: 513 }))
      .toBe('/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513');
  });

  it('build：无行号 / 空路径（项目根）', () => {
    expect(buildBrowseUrl({ productSlug: 'p', projectSlug: 'j', path: 'a/b.c' })).toBe('/browse/p/j/a/b.c');
    expect(buildBrowseUrl({ productSlug: 'p', projectSlug: 'j', path: '', line: 0 })).toBe('/browse/p/j');
  });

  it('build：路径归一化（反斜杠、多余斜杠、首尾斜杠）', () => {
    expect(buildBrowseUrl({ productSlug: 'p', projectSlug: 'j', path: '/a//b\\c/' })).toBe('/browse/p/j/a/b/c');
  });

  it('parse：往返一致', () => {
    const loc = { productSlug: 'surveillance', projectSlug: 'fgv100', path: 'NVR_UI/nvr100/nvr_qt_ui/SoftKeyBoard.cpp', line: 925 };
    expect(parseBrowseUrl(buildBrowseUrl(loc))).toEqual(loc);
  });

  it('parse：无行号、无路径、带查询串', () => {
    expect(parseBrowseUrl('/browse/p/j')).toEqual({ productSlug: 'p', projectSlug: 'j', path: '', line: undefined });
    expect(parseBrowseUrl('/browse/p/j/a/b.c?x=1#L12')).toEqual({ productSlug: 'p', projectSlug: 'j', path: 'a/b.c', line: 12 });
  });

  it('parse：非 browse 链接 → null', () => {
    expect(parseBrowseUrl('/login')).toBeNull();
    expect(parseBrowseUrl('/browse/p')).toBeNull();
    expect(parseBrowseUrl('/projects/3')).toBeNull();
  });

  it('normalizeRelPath 直测', () => {
    expect(normalizeRelPath('\\\\a//b/')).toBe('a/b/');
    expect(normalizeRelPath('/x/')).toBe('x/');
  });
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/shared/src/linkify.spec.ts`
Expected: FAIL —— `Cannot find module './linkify'`

- [x] **Step 3: 实现**

`packages/shared/src/linkify.ts`：

```ts
/** 统一定位链接：唯一生成/解析点（检索结果、调用链、后续评审评论与 AI 回答复用）。
 *  格式：/browse/<productSlug>/<projectSlug>/<path>#L<line>（path 可空、line 可省略）。
 *  采用三元格式：(product_id, slug) 是复合唯一键，二元 slug 无法唯一定位项目。 */
export interface BrowseLocation { productSlug: string; projectSlug: string; path: string; line?: number }

export function normalizeRelPath(p: string): string {
  return p.replaceAll('\\\\', '/').replace(/\/{2,}/g, '/');
}

export function buildBrowseUrl(loc: BrowseLocation): string {
  const path = normalizeRelPath(loc.path);
  const base = `/browse/${loc.productSlug}/${loc.projectSlug}${path ? `/${path}` : ''}`;
  return loc.line && loc.line > 0 ? `${base}#L${loc.line}` : base;
}

export function parseBrowseUrl(url: string): BrowseLocation | null {
  const m = /^\/browse\/([^/?#\s]+)\/([^/?#\s]+)\/?([^?#]*)(?:\?[^#]*)?(?:#L(\d+))?$/.exec(url);
  if (!m) return null;
  return {
    productSlug: decodeURIComponent(m[1]),
    projectSlug: decodeURIComponent(m[2]),
    path: normalizeRelPath(decodeURIComponent(m[3] ?? '')),
    line: m[4] ? Number(m[4]) : undefined,
  };
}
```

`packages/shared/src/index.ts` 末尾追加：

```ts
export * from './linkify';
```

- [x] **Step 4: 跑测试确认通过 + 包构建**

Run: `pnpm vitest run packages/shared/src/linkify.spec.ts && pnpm --filter @kb/shared build`
Expected: 全部 PASS；tsc 构建成功

- [x] **Step 5: Commit**

```bash
git add packages/shared/src/linkify.ts packages/shared/src/linkify.spec.ts packages/shared/src/index.ts
git commit -m "$(cat <<'EOF'
feat(shared): 统一定位链接收口 buildBrowseUrl/parseBrowseUrl（检索/评审/AI 回答复用）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 3: codegraph-client 只读查询面（CodegraphQueryClient）

**Files:**
- Create: `packages/codegraph-client/src/query-client.ts`
- Test: `packages/codegraph-client/src/query-client.spec.ts`
- Modify: `packages/codegraph-client/src/index.ts`（追加 export）

**Interfaces:**
- Consumes: codegraph CLI 实测命令与 JSON 形状（前置事实 4）；`cli-client.ts` 的 spawn 骨架样式
- Produces: `@kb/codegraph-client` 导出——
  ```ts
  export interface SearchHit { name: string; kind: string; path: string; line: number; endLine: number; language: string; score: number }
  export interface SymbolRef { name: string; kind: string; path: string; line: number }
  export interface QueryOptions { kind?: string; limit?: number }
  export class CodegraphQueryClient {
    constructor(binary?: string)
    query(dir: string, search: string, opts?: QueryOptions): Promise<SearchHit[]>
    callers(dir: string, symbol: string, opts?: { limit?: number }): Promise<SymbolRef[]>
    callees(dir: string, symbol: string, opts?: { limit?: number }): Promise<SymbolRef[]>
  }
  export function parseQueryJson(stdout: string): SearchHit[]
  export function parseRefsJson(stdout: string, field: 'callers' | 'callees'): SymbolRef[]
  ```
  T4 的 SearchService 消费。

- [x] **Step 1: 写失败测试**

`packages/codegraph-client/src/query-client.spec.ts`：

```ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a) }));

import { CodegraphQueryClient, parseQueryJson, parseRefsJson } from './query-client';

function ok(stdout: string): ChildProcess {
  const p = new EventEmitter() as ChildProcess;
  (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
  (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
  queueMicrotask(() => {
    (p.stdout as EventEmitter).emit('data', Buffer.from(stdout));
    p.emit('close', 0);
  });
  return p;
}
function fail(stderr: string): ChildProcess {
  const p = new EventEmitter() as ChildProcess;
  (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
  (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
  queueMicrotask(() => p.emit('close', 1));
  spawnMock.mockImplementation(() => p);
  return p;
}

// 以下 stdout 为 2026-09-17 FGV100 实测样本（缩节）
const QUERY_JSON = JSON.stringify([{ node: { id: 'function:x', kind: 'function', name: 'picStore_DISK', qualifiedName: 'picStore_DISK', filePath: 'libStore/StorePicMgr.c', language: 'c', startLine: 513, endLine: 577 }, score: 127.7 }]);
const CALLERS_JSON = JSON.stringify({ symbol: 'picStore_DISK', callers: [{ name: 'picStoreFromFile', kind: 'function', filePath: 'libStore/StorePicMgr.c', startLine: 583 }] });

describe('CodegraphQueryClient：只读查询面（spawn 每查询）', () => {
  afterEach(() => spawnMock.mockReset());

  it('query：命令组装（--json 前置、-- 分隔、limit/kind）', async () => {
    spawnMock.mockImplementation(() => ok(QUERY_JSON));
    const hits = await new CodegraphQueryClient('codegraph').query('/dir', 'picStore_DISK', { limit: 5, kind: 'function' });
    expect(spawnMock.mock.calls[0][1]).toEqual(['query', '--json', '-p', '/dir', '-l', '5', '-k', 'function', '--', 'picStore_DISK']);
    expect(hits[0]).toEqual({ name: 'picStore_DISK', kind: 'function', path: 'libStore/StorePicMgr.c', line: 513, endLine: 577, language: 'c', score: 127.7 });
  });

  it('query：默认 limit=20、无 kind', async () => {
    spawnMock.mockImplementation(() => ok(QUERY_JSON));
    await new CodegraphQueryClient().query('/dir', 'x');
    expect(spawnMock.mock.calls[0][1]).toEqual(['query', '--json', '-p', '/dir', '-l', '20', '--', 'x']);
  });

  it('callers/callees：命令组装与解析', async () => {
    spawnMock.mockImplementation(() => ok(CALLERS_JSON));
    const refs = await new CodegraphQueryClient().callers('/dir', 'picStore_DISK', { limit: 50 });
    expect(spawnMock.mock.calls[0][1]).toEqual(['callers', '--json', '-p', '/dir', '-l', '50', '--', 'picStore_DISK']);
    expect(refs[0]).toEqual({ name: 'picStoreFromFile', kind: 'function', path: 'libStore/StorePicMgr.c', line: 583 });

    spawnMock.mockImplementation(() => ok(JSON.stringify({ symbol: 'a', callees: [{ name: 'b', kind: 'function', filePath: 'p.c', startLine: 1 }] })));
    const out = await new CodegraphQueryClient().callees('/dir', 'a');
    expect(spawnMock.mock.calls[1][1][0]).toBe('callees');
    expect(out[0].name).toBe('b');
  });

  it('非零退出 → reject 且带 stderr 片段', async () => {
    await expect(new CodegraphQueryClient().query('/nope', 'x')).rejects.toThrow(/exit=1/);
  });

  it('stdout 非 JSON → 抛错（按错误处理，不静默）', async () => {
    spawnMock.mockImplementation(() => ok('plain text'));
    await expect(new CodegraphQueryClient().query('/dir', 'x')).rejects.toThrow(/非 JSON/);
  });
});

describe('解析纯函数', () => {
  it('parseQueryJson/parseRefsJson', () => {
    expect(parseQueryJson(QUERY_JSON)[0].line).toBe(513);
    expect(parseRefsJson(CALLERS_JSON, 'callers')[0].path).toBe('libStore/StorePicMgr.c');
    expect(() => parseQueryJson('bad')).toThrow(/非 JSON/);
  });
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/codegraph-client/src/query-client.spec.ts`
Expected: FAIL —— `Cannot find module './query-client'`

- [x] **Step 3: 实现**

`packages/codegraph-client/src/query-client.ts`：

```ts
import { spawn } from 'node:child_process';

/** 只读查询面（design doc 第 1 节）：与 CliCodegraphClient 同 spawn 模式，但每查询一个子进程、60s 超时。
 *  命令映射为 change 1 实测：query/callers/callees + --json（--json 前置、位置参数前加 --，防搜索词以 - 开头）。 */
export interface SearchHit { name: string; kind: string; path: string; line: number; endLine: number; language: string; score: number }
export interface SymbolRef { name: string; kind: string; path: string; line: number }
export interface QueryOptions { kind?: string; limit?: number }

const QUERY_TIMEOUT_MS = 60_000;

function parseJson(stdout: string): unknown {
  try { return JSON.parse(stdout); } catch { throw new Error(`codegraph 输出非 JSON：${stdout.slice(0, 120)}`); }
}

export function parseQueryJson(stdout: string): SearchHit[] {
  const arr = parseJson(stdout) as Array<{ node: { name: string; kind: string; filePath: string; startLine: number; endLine?: number; language?: string }; score?: number }>;
  return (Array.isArray(arr) ? arr : []).map((h) => ({
    name: h.node.name, kind: h.node.kind, path: h.node.filePath, line: h.node.startLine,
    endLine: h.node.endLine ?? h.node.startLine, language: h.node.language ?? '', score: h.score ?? 0,
  }));
}

export function parseRefsJson(stdout: string, field: 'callers' | 'callees'): SymbolRef[] {
  const obj = parseJson(stdout) as Record<string, unknown>;
  const list = (Array.isArray(obj[field]) ? obj[field] : []) as Array<{ name: string; kind: string; filePath: string; startLine: number }>;
  return list.map((r) => ({ name: r.name, kind: r.kind, path: r.filePath, line: r.startLine }));
}

export class CodegraphQueryClient {
  constructor(private readonly binary = 'codegraph') {}

  async query(dir: string, search: string, opts: QueryOptions = {}): Promise<SearchHit[]> {
    const args = ['query', '--json', '-p', dir, '-l', String(opts.limit ?? 20)];
    if (opts.kind) args.push('-k', opts.kind);
    args.push('--', search);
    return parseQueryJson(await this.run(args));
  }

  async callers(dir: string, symbol: string, opts: { limit?: number } = {}): Promise<SymbolRef[]> {
    return parseRefsJson(await this.run(['callers', '--json', '-p', dir, '-l', String(opts.limit ?? 50), '--', symbol]), 'callers');
  }

  async callees(dir: string, symbol: string, opts: { limit?: number } = {}): Promise<SymbolRef[]> {
    return parseRefsJson(await this.run(['callees', '--json', '-p', dir, '-l', String(opts.limit ?? 50), '--', symbol]), 'callees');
  }

  /** 与 cli-client.ts 的 run 同构（spawn 每查询 / 60s SIGKILL / 非零 reject） */
  private run(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.binary, args, { env: { ...process.env, LC_ALL: 'C.UTF-8' } });
      let stdout = ''; let stderr = '';
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`codegraph 查询超时（60s）：${args[0]}`)); }, QUERY_TIMEOUT_MS);
      child.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve(stdout);
        reject(new Error(`codegraph ${args[0]} 失败（exit=${code}）：${stderr.slice(0, 300)}`));
      });
    });
  }
}
```

`packages/codegraph-client/src/index.ts` 末尾追加：

```ts
export * from './query-client';
```

- [x] **Step 4: 跑测试确认通过 + 真实 CLI 冒烟**

Run: `pnpm vitest run packages/codegraph-client/src/query-client.spec.ts && pnpm --filter @kb/codegraph-client build`
Expected: 全部 PASS

```bash
node -e "
const { CodegraphQueryClient } = require('./packages/codegraph-client/dist/index.js');
new CodegraphQueryClient().query('products/surveillance/fgv100', 'picStore_DISK', { limit: 3 }).then(h => console.log(h[0].name, h[0].path + ':' + h[0].line));
"
```
Expected: `picStore_DISK libStore/StorePicMgr.c:513`

- [x] **Step 5: Commit**

```bash
git add packages/codegraph-client/src/query-client.ts packages/codegraph-client/src/query-client.spec.ts packages/codegraph-client/src/index.ts
git commit -m "$(cat <<'EOF'
feat(codegraph-client): 只读查询面 query/callers/callees（spawn 每查询、60s 超时、实测 JSON 样本单测）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 4: api 检索 REST（符号/全文/调用链 + 信号量 + 钳位）

**Files:**
- Create: `apps/api/src/common/project-row.ts`
- Create: `apps/api/src/search/clamp.ts`、`apps/api/src/search/semaphore.ts`、`apps/api/src/search/fts.ts`、`apps/api/src/search/search.service.ts`、`apps/api/src/search/search.controller.ts`、`apps/api/src/search/search.module.ts`
- Test: `apps/api/src/search/clamp.spec.ts`、`apps/api/src/search/semaphore.spec.ts`、`apps/api/src/search/fts.spec.ts`、`apps/api/test/search.int.spec.ts`
- Modify: `apps/api/src/app.module.ts`（imports 追加 `SearchModule`）

**Interfaces:**
- Consumes: T3 `CodegraphQueryClient`；T2 `buildBrowseUrl`（来自 `@kb/shared`）；基座 `DATA_SOURCE`、`getProjectRow`（本任务产出）
- Produces:
  ```ts
  // common/project-row.ts（search/browse/history 三模块共用）
  export interface ProjectRow { id: number; slug: string; name: string; svn_url: string; product_slug: string;
    status: string; index_status: string; cred_enc: string | null; cred_iv: string | null; cred_tag: string | null;
    has_cert: boolean; cert_enc: string | null; cert_iv: string | null; cert_tag: string | null }
  export async function getProjectRow(ds: DataSource, id: number): Promise<ProjectRow>   // 不存在 → 404
  export function workdirOf(row: ProjectRow): string

  // search/clamp.ts
  export function clampInt(raw: string | undefined, def: number, min: number, max: number): number

  // search/semaphore.ts
  export class Semaphore { constructor(max: number); run<T>(fn: () => Promise<T>): Promise<T> }
  export function createProjectSemaphores(max?: number): { run<T>(projectId: number, fn: () => Promise<T>): Promise<T> }

  // search/fts.ts
  export class FtsUnavailableError extends Error {}
  export function sanitizeFtsQuery(q: string): string
  export interface FtsRow { name: string; kind: string; path: string; line: number }
  export function searchFullText(dbPath: string, q: string, limit: number): FtsRow[]   // node:sqlite readOnly

  // search.service.ts
  export interface SearchHitDto { name: string; kind: string; path: string; line: number; url: string }
  export class SearchService {
    search(projectId: number, q: string, mode: 'symbol' | 'full', limit: number): Promise<SearchHitDto[]>
    refs(projectId: number, symbol: string, kind: 'callers' | 'callees', limit: number): Promise<SearchHitDto[]>
  }
  ```
  REST（登录可读，全局守卫已保证）：
  - `GET /projects/:id/search?q=&mode=symbol|full&limit=20`
  - `GET /projects/:id/symbols/:name/callers?limit=`、`GET /projects/:id/symbols/:name/callees?limit=`

- [x] **Step 1: 写失败单测（clamp / semaphore / fts）**

`apps/api/src/search/clamp.spec.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { clampInt } from './clamp';

describe('clampInt：查询参数钳位（M-2 同款收口）', () => {
  it('默认值：undefined/空串/非数字', () => {
    expect(clampInt(undefined, 20, 1, 50)).toBe(20);
    expect(clampInt('', 20, 1, 50)).toBe(20);
    expect(clampInt('abc', 20, 1, 50)).toBe(20);
  });
  it('钳位 [1,50]', () => {
    expect(clampInt('0', 20, 1, 50)).toBe(1);
    expect(clampInt('-3', 20, 1, 50)).toBe(1);
    expect(clampInt('999', 20, 1, 50)).toBe(50);
    expect(clampInt('7.9', 20, 1, 50)).toBe(7);
  });
});
```

`apps/api/src/search/semaphore.spec.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { createProjectSemaphores, Semaphore } from './semaphore';

describe('Semaphore：同项目 CLI 查询并发 ≤3', () => {
  it('超发排队：并发峰值不超过 max', async () => {
    const s = new Semaphore(3);
    let active = 0; let peak = 0;
    const task = async (n: number) => s.run(async () => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, n));
      active--;
      return n;
    });
    await Promise.all([task(10), task(10), task(10), task(1), task(1)]);
    expect(peak).toBe(3);
  });

  it('按项目隔离：项目 A 打满不影响项目 B', async () => {
    const reg = createProjectSemaphores(1);
    const gate = new Promise<void>((r) => (globalThis.__gate = r)); // eslint-disable-line
    let bDone = false;
    const a = reg.run(1, () => gate.then(() => 'a'));
    const b = reg.run(2, async () => { bDone = true; return 'b'; });
    await new Promise((r) => setTimeout(r, 20));
    expect(bDone).toBe(true);   // 项目 1 被闸住，项目 2 不受影响
    (globalThis as { __gate?: () => void }).__gate?.();
    await Promise.all([a, b]);
  });
});
```

`apps/api/src/search/fts.spec.ts`：

```ts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { sanitizeFtsQuery, searchFullText, FtsUnavailableError } from './fts';

describe('sanitizeFtsQuery：用户输入包成 phrase，防 FTS5 语法注入', () => {
  it('双引号转义', () => {
    expect(sanitizeFtsQuery('移动窗口')).toBe('"移动窗口"');
    expect(sanitizeFtsQuery('a"b OR c')).toBe('"a""b OR c"');   // OR 不再生效
  });
});

describe('searchFullText：FTS5 只读查询（临时库夹具）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-fts-'));
  const dbPath = join(dir, 'idx.db');

  it('MATCH 命中 docstring 并 JOIN 出符号元信息', () => {
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE nodes(rowid INTEGER PRIMARY KEY, name TEXT, kind TEXT, file_path TEXT, start_line INTEGER);
      CREATE VIRTUAL TABLE nodes_fts USING fts5(name, docstring, signature);
      INSERT INTO nodes(rowid, name, kind, file_path, start_line) VALUES (1, 'mouseMoveEvent', 'method', 'NVR_UI/SoftKeyBoard.cpp', 925);
      INSERT INTO nodes_fts(rowid, name, docstring, signature) VALUES (1, 'mouseMoveEvent', '移动窗口，在此程序中设置为不可移动', '');`);
    db.close();
    const rows = searchFullText(dbPath, '移动窗口', 10);
    expect(rows).toEqual([{ name: 'mouseMoveEvent', kind: 'method', path: 'NVR_UI/SoftKeyBoard.cpp', line: 925 }]);
  });

  it('库打不开 → FtsUnavailableError', () => {
    expect(() => searchFullText(join(dir, 'missing.db'), 'x', 5)).toThrow(FtsUnavailableError);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});
```

注意：第三段 describe 里 `afterAll` 需从 vitest 导入（把顶部 import 改为 `import { afterAll, describe, expect, it } from 'vitest';`）。

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/api/src/search/clamp.spec.ts apps/api/src/search/semaphore.spec.ts apps/api/src/search/fts.spec.ts`
Expected: FAIL —— 模块不存在

- [x] **Step 3: 实现三个纯模块**

`apps/api/src/common/project-row.ts`：

```ts
import { HttpException, HttpStatus } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { loadPlatformConfig, projectWorkdir } from '@kb/shared';

/** search/browse/history 共用的项目行读取（只读；p.* 含凭据密文列，仅供 worker 同款解密流程使用，
 *  绝不整行返回给前端——响应一律走白名单字段）。ProjectsService 不外曝，避免改 change 1/2 资产。 */
export interface ProjectRow {
  id: number; slug: string; name: string; svn_url: string; product_slug: string;
  status: string; index_status: string;
  cred_enc: string | null; cred_iv: string | null; cred_tag: string | null;
  has_cert: boolean; cert_enc: string | null; cert_iv: string | null; cert_tag: string | null;
}

export async function getProjectRow(ds: DataSource, id: number): Promise<ProjectRow> {
  const rows = await ds.query(
    `SELECT p.*, pr.slug AS product_slug FROM projects p JOIN products pr ON pr.id = p.product_id WHERE p.id = $1`, [id],
  );
  if (!rows[0]) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
  return rows[0] as ProjectRow;
}

export function workdirOf(row: ProjectRow): string {
  return projectWorkdir(loadPlatformConfig(process.cwd()).productsRoot, row.product_slug, row.slug);
}
```

`apps/api/src/search/clamp.ts`：

```ts
/** 查询参数钳位：undefined/空串/非数字 → 默认值；其余截断取整后夹进 [min,max] */
export function clampInt(raw: string | undefined, def: number, min: number, max: number): number {
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}
```

`apps/api/src/search/semaphore.ts`：

```ts
/** 简单计数信号量：design doc 第 7 节"api 侧对同项目查询并发 ≤3，防用户狂点打满子进程" */
export class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try { return await fn(); } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

export function createProjectSemaphores(max = 3) {
  const map = new Map<number, Semaphore>();
  return {
    run<T>(projectId: number, fn: () => Promise<T>): Promise<T> {
      let s = map.get(projectId);
      if (!s) { s = new Semaphore(max); map.set(projectId, s); }
      return s.run(fn);
    },
  };
}
```

`apps/api/src/search/fts.ts`：

```ts
import { DatabaseSync } from 'node:sqlite';

/** 全文检索（design doc 第 2 节 mode=full）：直读项目自己的 .codegraph/codegraph.db（FTS5）。
 *  只读打开、每次开关连接（与"spawn 每查询、不进程内常驻"的取舍一致）；CLI 无全文命令，此为唯一路径。 */
export class FtsUnavailableError extends Error {}

export interface FtsRow { name: string; kind: string; path: string; line: number }

/** 用户输入包成 FTS5 phrase（内部双引号翻倍），查询词里的 AND/OR/NEAR 等操作符全部失效 */
export function sanitizeFtsQuery(q: string): string {
  return `"${q.replaceAll('"', '""')}"`;
}

export function searchFullText(dbPath: string, q: string, limit: number): FtsRow[] {
  let db: InstanceType<typeof DatabaseSync>;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (e) {
    throw new FtsUnavailableError(`项目索引库不可读：${String((e as Error).message).slice(0, 120)}`);
  }
  try {
    return db.prepare(
      `SELECT n.name, n.kind, n.file_path AS path, n.start_line AS line
       FROM nodes_fts f JOIN nodes n ON n.rowid = f.rowid
       WHERE nodes_fts MATCH ? ORDER BY rank LIMIT ?`,
    ).all(sanitizeFtsQuery(q), limit) as unknown as FtsRow[];
  } finally {
    db.close();
  }
}
```

- [x] **Step 4: 跑单测确认通过**

Run: `pnpm vitest run apps/api/src/search/clamp.spec.ts apps/api/src/search/semaphore.spec.ts apps/api/src/search/fts.spec.ts`
Expected: PASS

- [x] **Step 5: 写集成失败测试（FGV100 真实只读）**

`apps/api/test/search.int.spec.ts`：

```ts
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('检索 REST（集成，FGV100 真实只读）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let cookie: string;
  let pid: number;

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 7).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('ra', $1, 'admin')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4)]);
    // FGV100 只读真实数据：项目行指向真实 products/surveillance/fgv100（本测试绝不写 products/）
    await ds.query(`INSERT INTO products (slug, name) VALUES ('surveillance', '监控') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'fgv100', 'FGV100', 'https://svn.example/fgv100', 'ready', 'ready' FROM products WHERE slug='surveillance'
      ON CONFLICT DO NOTHING`);
    pid = (await ds.query(`SELECT p.id FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='surveillance' AND p.slug='fgv100'`))[0].id;

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = await request(app.getHttpServer()).post('/auth/login').send({ username: 'ra', password: 'pw1' });
    cookie = login.headers['set-cookie'][0].split(';')[0];
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM projects WHERE slug='fgv100' AND product_id IN (SELECT id FROM products WHERE slug='surveillance')`).catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  it('未登录 → 401', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/search?q=x`)).status).toBe(401);
  });

  it('符号检索 picStore_DISK → 命中 libStore/StorePicMgr.c:513，url 为三元定位链接', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/search?q=picStore_DISK`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    const hit = r.body.find((x: { name: string }) => x.name === 'picStore_DISK');
    expect(hit).toBeTruthy();
    expect(hit.path).toBe('libStore/StorePicMgr.c');
    expect(hit.line).toBe(513);
    expect(hit.url).toBe('/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513');
  });

  it('callers 非空且带 url；callees 端点 200', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/symbols/picStore_DISK/callers`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThan(0);
    expect(r.body[0].url).toMatch(/^\/browse\/surveillance\/fgv100\//);
    const c = await request(app.getHttpServer()).get(`/projects/${pid}/symbols/picStoreFromFile/callees`).set('Cookie', cookie);
    expect(c.status).toBe(200);
  });

  it('校验：q 空 400、mode 非法 400、limit 钳位生效、项目不存在 404', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/search?q=`).set('Cookie', cookie)).status).toBe(400);
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/search?q=x&mode=regex`).set('Cookie', cookie)).status).toBe(400);
    const clamped = await request(app.getHttpServer()).get(`/projects/${pid}/search?q=a&limit=0`).set('Cookie', cookie);
    expect(clamped.status).toBe(200);
    expect(clamped.body.length).toBeLessThanOrEqual(50);
    expect((await request(app.getHttpServer()).get('/projects/999999/search?q=x').set('Cookie', cookie)).status).toBe(404);
  });

  it('全文检索：中文 docstring 整段命中（FGV100 实测词）', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/search?q=${encodeURIComponent('移动窗口')}&mode=full`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThan(0);
    expect(r.body[0]).toMatchObject({ url: expect.stringMatching(/^\/browse\/surveillance\/fgv100\//) });
  });

  it('以 - 开头的搜索词不被当 CLI flag（正常 200、0 结果）', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/search?q=${encodeURIComponent('-notflag')}`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body).toEqual([]);
  });
});
```

- [x] **Step 6: 跑集成测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/search.int.spec.ts`
Expected: FAIL —— 404（路由不存在）

- [x] **Step 7: 实现 service/controller/module 并注册**

`apps/api/src/search/search.service.ts`：

```ts
import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { join } from 'node:path';
import { buildBrowseUrl } from '@kb/shared';
import type { DataSource } from 'typeorm';
import type { SearchHit, SymbolRef } from '@kb/codegraph-client';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { getProjectRow, workdirOf, type ProjectRow } from '../common/project-row';
import { CodegraphQueryClient } from '@kb/codegraph-client';
import { createProjectSemaphores } from './semaphore';
import { FtsUnavailableError, searchFullText } from './fts';
import type { SearchHitDto } from './dto';

@Injectable()
export class SearchService {
  private readonly semaphores = createProjectSemaphores(3);   // 同项目 CLI 并发 ≤3（design doc 第 7 节）

  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly cg: CodegraphQueryClient,
  ) {}

  async search(projectId: number, q: string, mode: 'symbol' | 'full', limit: number): Promise<SearchHitDto[]> {
    if (!q || !q.trim()) throw new BadRequestException('q 必填且非空');
    if (mode !== 'symbol' && mode !== 'full') throw new BadRequestException('mode 只支持 symbol|full');
    const row = await getProjectRow(this.ds, projectId);
    const workdir = workdirOf(row);
    const hits: Array<SearchHit | { name: string; kind: string; path: string; line: number }> = mode === 'symbol'
      ? await this.semaphores.run(projectId, () => this.cg.query(workdir, q, { limit }))
      : this.fullText(row, workdir, q, limit);
    return hits.map((h) => this.toDto(row, h.name, h.kind, h.path, h.line));
  }

  async refs(projectId: number, symbol: string, kind: 'callers' | 'callees', limit: number): Promise<SearchHitDto[]> {
    if (!symbol?.trim()) throw new BadRequestException('symbol 必填');
    const row = await getProjectRow(this.ds, projectId);
    const workdir = workdirOf(row);
    const refs: SymbolRef[] = await this.semaphores.run(projectId, () =>
      kind === 'callers' ? this.cg.callers(workdir, symbol, { limit }) : this.cg.callees(workdir, symbol, { limit }));
    return refs.map((r) => this.toDto(row, r.name, r.kind, r.path, r.line));
  }

  /** mode=full：FTS5 直读（设计第 2 节）；索引未就绪/缺失 → 409 */
  private fullText(row: ProjectRow, workdir: string, q: string, limit: number) {
    if (row.index_status !== 'ready') throw new HttpException('项目索引未就绪', HttpStatus.CONFLICT);
    try {
      return searchFullText(join(workdir, '.codegraph', 'codegraph.db'), q, limit);
    } catch (e) {
      if (e instanceof FtsUnavailableError) throw new HttpException('项目索引不存在', HttpStatus.CONFLICT);
      throw e;
    }
  }

  /** 响应契约唯一出口：{ name, kind, path(项目相对), line, url }；url 由 shared 收口生成 */
  private toDto(row: ProjectRow, name: string, kind: string, path: string, line: number): SearchHitDto {
    return { name, kind, path, line, url: buildBrowseUrl({ productSlug: row.product_slug, projectSlug: row.slug, path, line }) };
  }
}
```

`apps/api/src/search/dto.ts`：

```ts
export interface SearchHitDto { name: string; kind: string; path: string; line: number; url: string }
```

`apps/api/src/search/search.controller.ts`：

```ts
import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { clampInt } from './clamp';
import { SearchService } from './search.service';

/** 登录用户只读（全局 SessionsGuard）；不带 @Roles → 登录即可用 */
@Controller('projects')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get(':id/search')
  search(
    @Param('id', ParseIntPipe) id: number,
    @Query('q') q = '',
    @Query('mode') mode?: string,
    @Query('limit') limit?: string,
  ) {
    // mode 原样透传，白名单校验在 service（非法 → 400），控制器不做静默纠正
    return this.search.search(id, q, (mode ?? 'symbol') as 'symbol' | 'full', clampInt(limit, 20, 1, 50));
  }

  @Get(':id/symbols/:name/callers')
  callers(@Param('id', ParseIntPipe) id: number, @Param('name') name: string, @Query('limit') limit?: string) {
    return this.search.refs(id, name, 'callers', clampInt(limit, 20, 1, 50));
  }

  @Get(':id/symbols/:name/callees')
  callees(@Param('id', ParseIntPipe) id: number, @Param('name') name: string, @Query('limit') limit?: string) {
    return this.search.refs(id, name, 'callees', clampInt(limit, 20, 1, 50));
  }
}
```

`apps/api/src/search/search.module.ts`：

```ts
import { Module } from '@nestjs/common';
import { CodegraphQueryClient } from '@kb/codegraph-client';
import { DbModule } from '../bootstrap/db.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({
  imports: [DbModule],
  controllers: [SearchController],
  providers: [SearchService, CodegraphQueryClient],
})
export class SearchModule {}
```

`apps/api/src/app.module.ts`：imports 数组改为
`imports: [DbModule, AuthModule, ProductsModule, ProjectsModule, SyncModule, SearchModule],`

- [x] **Step 8: 跑集成与单测确认全绿 + api 构建**

Run: `KB_IT=1 pnpm vitest run apps/api/test/search.int.spec.ts && pnpm vitest run apps/api/src/search && pnpm --filter @kb/api build`
Expected: 全部 PASS（含 FGV100 真实命中断言）

- [x] **Step 9: Commit**

```bash
git add apps/api/src/common apps/api/src/search apps/api/src/app.module.ts apps/api/test/search.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(search): 检索 REST——符号/全文/调用链三类端点，limit 钳位与同项目并发 ≤3 信号量

符号/调用链走 codegraph CLI spawn（60s 超时），全文 mode=full 直读项目 .codegraph FTS5（node:sqlite 只读）；
响应项 {name,kind,path,line,url}，url 由 shared buildBrowseUrl 唯一生成。FGV100 真实只读集成。

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 5: api 浏览 REST（防穿越三重收口 + 目录树/文件）

**Files:**
- Create: `apps/api/src/browse/safe-path.ts`、`apps/api/src/browse/browse.service.ts`、`apps/api/src/browse/browse.controller.ts`、`apps/api/src/browse/browse.module.ts`
- Test: `apps/api/src/browse/safe-path.spec.ts`、`apps/api/test/browse.int.spec.ts`
- Modify: `apps/api/src/app.module.ts`（imports 追加 `BrowseModule`）

**Interfaces:**
- Consumes: T4 的 `getProjectRow/workdirOf`
- Produces:
  ```ts
  // safe-path.ts
  export class PathEscapeError extends Error
  export function resolveInsideWorkdir(workdir: string, rel: string): string      // 词法收口（同步、纯）
  export async function assertRealpathInside(abs: string, workdir: string): Promise<void>  // 物理收口，ENOENT 原样抛出
  export function sniffBinary(buf: Buffer): boolean                               // 首段含 NUL 即二进制

  // browse.service.ts
  export class BrowseService {
    tree(projectId: number, rel: string): Promise<{ dirs: string[]; files: Array<{ name: string; size: number }> }>
    file(projectId: number, rel: string): Promise<{ content: string; size: number; lineCount: number }>
  }
  ```
  REST：`GET /projects/:id/tree?path=`（缺省根）、`GET /projects/:id/file?path=rel`

- [x] **Step 1: 写失败单测（防穿越三例 + 嗅探）**

`apps/api/src/browse/safe-path.spec.ts`：

```ts
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PathEscapeError, resolveInsideWorkdir, sniffBinary } from './safe-path';

describe('safe-path：防穿越三重收口之词法层（delta spec：不泄露项目外任何文件）', () => {
  const workdir = join(tmpdir(), 'kb-safe-wd');

  it('例 1：../ 越出 → PathEscapeError', () => {
    expect(() => resolveInsideWorkdir(workdir, '../../etc/passwd')).toThrow(PathEscapeError);
    expect(() => resolveInsideWorkdir(workdir, 'a/../../..')).toThrow(PathEscapeError);
  });

  it('例 2：绝对路径注入 → PathEscapeError', () => {
    expect(() => resolveInsideWorkdir(workdir, '/etc/passwd')).toThrow(PathEscapeError);
  });

  it('例 3：NUL 字节 → PathEscapeError', () => {
    expect(() => resolveInsideWorkdir(workdir, 'a\0b')).toThrow(PathEscapeError);
  });

  it('合法：根（空串/./）与子路径', () => {
    expect(resolveInsideWorkdir(workdir, '')).toBe(workdir);
    expect(resolveInsideWorkdir(workdir, '.')).toBe(workdir);
    expect(resolveInsideWorkdir(workdir, 'libStore/StorePicMgr.c')).toBe(join(workdir, 'libStore/StorePicMgr.c'));
  });
});

describe('safe-path：物理层（realpath 复核 symlink 逃逸）', () => {
  const base = mkdtempOuter();
  const workdir = join(base, 'wd');
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  function mkdtempOuter(): string {
    const dir = join(tmpdir(), `kb-safe-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(dir, 'wd', 'sub'), { recursive: true });
    mkdirSync(join(dir, 'outside'), { recursive: true });
    writeFileSync(join(dir, 'outside', 'secret.txt'), 'x');
    symlinkSync(join(dir, 'outside'), join(dir, 'wd', 'link'));   // 工作副本内 symlink 指向外面
    return dir;
  }

  it('例 3（物理）：symlink 指向 workdir 外 → PathEscapeError', async () => {
    const { assertRealpathInside } = await import('./safe-path');
    await expect(assertRealpathInside(join(workdir, 'link'), workdir)).rejects.toThrow(PathEscapeError);
  });

  it('工作副本内部路径 realpath 通过', async () => {
    const { assertRealpathInside } = await import('./safe-path');
    await expect(assertRealpathInside(join(workdir, 'sub'), workdir)).resolves.toBeUndefined();
  });

  it('目标不存在 → ENOENT 原样抛出（上层映射 404）', async () => {
    const { assertRealpathInside } = await import('./safe-path');
    await expect(assertRealpathInside(join(workdir, 'nope'), workdir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('sniffBinary：NUL 嗅探', () => {
  it('含 NUL → true；纯文本 → false', () => {
    expect(sniffBinary(Buffer.from([0x23, 0x00, 0x69]))).toBe(true);
    expect(sniffBinary(Buffer.from('int main(void) { return 0; }\n'))).toBe(false);
  });
});
```

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/api/src/browse/safe-path.spec.ts`
Expected: FAIL —— 模块不存在

- [x] **Step 3: 实现 safe-path.ts**

```ts
import { realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

/** 防穿越三重收口（design doc 第 3 节）：词法 resolve+startsWith → 物理 realpath 前缀断言 → 错误映射（上层 403/404）。 */
export class PathEscapeError extends Error {
  constructor(msg: string) { super(msg); this.name = 'PathEscapeError'; }
}

/** 词法收口：resolve 后必须等于 workdir（目录树根用）或以其 + sep 为前缀。同步、无 IO。 */
export function resolveInsideWorkdir(workdir: string, rel: string): string {
  if (rel.includes('\0')) throw new PathEscapeError('路径含 NUL 字节');
  const root = resolve(workdir);
  const abs = resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + sep)) throw new PathEscapeError(`路径越界：${rel.slice(0, 80)}`);
  return abs;
}

/** 物理收口：realpath 解析符号链接后同样必须仍在 workdir 内。目标不存在时 ENOENT 原样抛出（上层映射 404）。 */
export async function assertRealpathInside(abs: string, workdir: string): Promise<void> {
  const [physical, root] = await Promise.all([realpath(abs), realpath(workdir)]);
  if (physical !== root && !physical.startsWith(root + sep)) throw new PathEscapeError('符号链接越界');
}

/** 二进制嗅探：首段出现 NUL 即判二进制（design doc 第 3 节：首 8KB 含 NUL → 415） */
export function sniffBinary(buf: Buffer): boolean {
  return buf.includes(0);
}
```

- [x] **Step 4: 跑单测确认通过**

Run: `pnpm vitest run apps/api/src/browse/safe-path.spec.ts`
Expected: PASS

- [x] **Step 5: 写集成失败测试（夹具 tmp 目录 + FGV100 真实只读）**

`apps/api/test/browse.int.spec.ts`：

```ts
import 'reflect-metadata';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('浏览 REST（集成）：夹具边界 + FGV100 真实只读', () => {
  let app: INestApplication;
  let ds: DataSource;
  let cookie: string;
  let fixturePid: number;
  let fgvPid: number;
  const fixtureRoot = mkdtempSync(join(tmpdir(), 'kb-browse-'));
  const fixtureWd = join(fixtureRoot, 'it-browse-fixture');

  beforeAll(async () => {
    // 夹具工作副本：大文件(>1MB)、二进制(含 NUL)、文本、子目录、外指 symlink（指向真实存在的外部目录）
    mkdirSync(join(fixtureWd, 'sub'), { recursive: true });
    mkdirSync(join(fixtureRoot, 'outside'), { recursive: true });
    writeFileSync(join(fixtureRoot, 'outside', 'secret.txt'), 'x');
    writeFileSync(join(fixtureWd, 'hello.c'), 'int main(void) {\n    return 0;\n}\n');
    writeFileSync(join(fixtureWd, 'big.txt'), 'x'.repeat(1_048_577));
    writeFileSync(join(fixtureWd, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02]));
    symlinkSync(join(fixtureRoot, 'outside'), join(fixtureWd, 'evil-link'));

    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = fixtureRoot;   // 夹具 workdir = fixtureRoot/it-browse-fixture
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 8).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('ba', $1, 'admin')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4)]);
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-browse', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-browse-fixture', 'x', 'https://svn.example/x', 'ready', 'ready' FROM products WHERE slug='it-browse'`);
    fixturePid = (await ds.query(`SELECT id FROM projects WHERE slug='it-browse-fixture'`))[0].id;

    // FGV100 真实只读（不改 KB_PRODUCTS_ROOT 的默认推导——重启一个 app 前 set 回真实 products 根）
    process.env.KB_PRODUCTS_ROOT = join(__dirname, '../../../products');
    await ds.query(`INSERT INTO products (slug, name) VALUES ('surveillance', '监控') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'fgv100', 'FGV100', 'https://svn.example/fgv100', 'ready', 'ready' FROM products WHERE slug='surveillance'
      ON CONFLICT DO NOTHING`);
    fgvPid = (await ds.query(`SELECT p.id FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='surveillance' AND p.slug='fgv100'`))[0].id;
    process.env.KB_PRODUCTS_ROOT = fixtureRoot;   // 测 FGV100 时单独改回（见具体用例）

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = await request(app.getHttpServer()).post('/auth/login').send({ username: 'ba', password: 'pw1' });
    cookie = login.headers['set-cookie'][0].split(';')[0];
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM projects WHERE slug IN ('it-browse-fixture','fgv100')`).catch(() => undefined);
    rmSync(fixtureRoot, { recursive: true, force: true });
    await app?.close();
    await ds?.destroy();
  });

  it('未登录 → 401', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/tree`)).status).toBe(401);
  });

  it('tree：根层只回直接子项，目录在前、隐藏目录(.svn/.codegraph)不出现', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${fixturePid}/tree`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.dirs).toEqual(['sub']);
    expect(r.body.files.map((f: { name: string }) => f.name)).toEqual(['big.txt', 'bin.dat', 'hello.c']);
    expect(r.body.files[0].size).toBe(1_048_577);
  });

  it('file：文本返回 content/size/lineCount', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=hello.c`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ size: r.body.content.length, lineCount: 3 });
    expect(r.body.content).toContain('int main');
  });

  it('file：>1MB → 413；含 NUL → 415', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=big.txt`).set('Cookie', cookie)).status).toBe(413);
    const bin = await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=bin.dat`).set('Cookie', cookie);
    expect(bin.status).toBe(415);
  });

  it('防穿越：../ 与绝对路径 → 403；workdir 内 symlink 外指 → 403；不存在 → 404；path 缺省 → 400', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=../../.env`).set('Cookie', cookie)).status).toBe(403);
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=${encodeURIComponent('/etc/passwd')}`).set('Cookie', cookie)).status).toBe(403);
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=${encodeURIComponent('sub/../../..')}`).set('Cookie', cookie)).status).toBe(403);
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=${encodeURIComponent('evil-link')}`).set('Cookie', cookie)).status).toBe(403);
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=nope.c`).set('Cookie', cookie)).status).toBe(404);
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file`).set('Cookie', cookie)).status).toBe(400);
  });

  it('FGV100 真实只读：tree 根层含 libStore；file StorePicMgr.c lineCount≥513', async () => {
    process.env.KB_PRODUCTS_ROOT = join(__dirname, '../../../products');
    try {
      const t = await request(app.getHttpServer()).get(`/projects/${fgvPid}/tree`).set('Cookie', cookie);
      expect(t.status).toBe(200);
      expect(t.body.dirs).toContain('libStore');
      const f = await request(app.getHttpServer()).get(`/projects/${fgvPid}/file?path=libStore/StorePicMgr.c`).set('Cookie', cookie);
      expect(f.status).toBe(200);
      expect(f.body.lineCount).toBeGreaterThanOrEqual(513);
    } finally {
      process.env.KB_PRODUCTS_ROOT = fixtureRoot;
    }
  });
});
```

说明：`workdirOf` 每次调用实时读 `loadPlatformConfig`（读 `process.env.KB_PRODUCTS_ROOT`），因此用例内切换环境变量即时生效，无需重启 app。

- [x] **Step 6: 跑集成确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/browse.int.spec.ts`
Expected: FAIL —— 404（路由不存在）

- [x] **Step 7: 实现 service/controller/module 并注册**

`apps/api/src/browse/browse.service.ts`：

```ts
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { getProjectRow, workdirOf } from '../common/project-row';
import { assertRealpathInside, resolveInsideWorkdir, sniffBinary } from './safe-path';

const FILE_MAX_BYTES = 1_048_576;   // 1MB（design doc 第 3 节）
const SNIFF_BYTES = 8_192;

@Injectable()
export class BrowseService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /** 目录树懒加载：每层只回直接子项，目录在前、各自按名排序；.svn/.codegraph 等隐藏目录不进树 */
  async tree(projectId: number, rel: string): Promise<{ dirs: string[]; files: Array<{ name: string; size: number }> }> {
    const row = await getProjectRow(this.ds, projectId);
    const workdir = workdirOf(row);
    const dir = resolveInsideWorkdir(workdir, rel ?? '');
    await this.guard(dir, workdir);
    const entries = await readdir(dir, { withFileTypes: true });
    const dirs: string[] = [];
    const files: Array<{ name: string; size: number }> = [];
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) dirs.push(e.name);
      else if (e.isFile()) files.push({ name: e.name, size: (await stat(join(dir, e.name))).size });
    }
    const cmp = (a: string, b: string) => a.localeCompare(b, 'zh-Hans-CN');
    dirs.sort(cmp);
    files.sort((a, b) => cmp(a.name, b.name));
    return { dirs, files };
  }

  /** 文件内容：1MB 上限 413、NUL 嗅探 415，返回 { content, size, lineCount } */
  async file(projectId: number, rel: string): Promise<{ content: string; size: number; lineCount: number }> {
    if (!rel) throw new HttpException('path 必填', HttpStatus.BAD_REQUEST);
    const row = await getProjectRow(this.ds, projectId);
    const workdir = workdirOf(row);
    const abs = resolveInsideWorkdir(workdir, rel);
    await this.guard(abs, workdir);
    const st = await stat(abs);
    if (!st.isFile()) throw new HttpException('文件不存在', HttpStatus.NOT_FOUND);
    if (st.size > FILE_MAX_BYTES) {
      throw new HttpException({ reason: '文件超过 1MB，不支持预览', size: st.size }, HttpStatus.PAYLOAD_TOO_LARGE);
    }
    const fh = await open(abs, 'r');
    let head: Buffer;
    try {
      head = Buffer.alloc(Math.min(SNIFF_BYTES, st.size));
      await fh.read(head, 0, head.length, 0);
    } finally {
      await fh.close();
    }
    if (sniffBinary(head)) {
      throw new HttpException({ reason: '二进制文件不支持预览', size: st.size }, HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    }
    const content = await readFile(abs, 'utf8');
    return { content, size: st.size, lineCount: content.split('\n').length };
  }

  /** 错误映射：PathEscapeError → 403；ENOENT → 404 */
  private async guard(abs: string, workdir: string): Promise<void> {
    try {
      await assertRealpathInside(abs, workdir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new HttpException('文件不存在', HttpStatus.NOT_FOUND);
      }
      throw e;
    }
  }
}
```

`apps/api/src/browse/browse.controller.ts`：

```ts
import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { BrowseService } from './browse.service';

/** 只读浏览（delta spec：不提供任何编辑/保存/删除入口） */
@Controller('projects')
export class BrowseController {
  constructor(private readonly browse: BrowseService) {}

  @Get(':id/tree')
  tree(@Param('id', ParseIntPipe) id: number, @Query('path') path = '') {
    return this.browse.tree(id, path);
  }

  @Get(':id/file')
  file(@Param('id', ParseIntPipe) id: number, @Query('path') path?: string) {
    return this.browse.file(id, path ?? '');
  }
}
```

`apps/api/src/browse/browse.module.ts`：

```ts
import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { BrowseController } from './browse.controller';
import { BrowseService } from './browse.service';

@Module({ imports: [DbModule], controllers: [BrowseController], providers: [BrowseService] })
export class BrowseModule {}
```

`apps/api/src/app.module.ts`：imports 追加 `BrowseModule`。

- [x] **Step 8: 跑集成与全部相关单测确认绿 + api 构建**

Run: `KB_IT=1 pnpm vitest run apps/api/test/browse.int.spec.ts && pnpm vitest run apps/api/src/browse && pnpm --filter @kb/api build`
Expected: 全部 PASS（含防穿越三例 403 与 FGV100 真实浏览断言）

- [x] **Step 9: Commit**

```bash
git add apps/api/src/browse apps/api/src/app.module.ts apps/api/test/browse.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(browse): 只读文件服务——目录树懒加载端点 + 文件预览（resolve+startsWith+realpath 三重防穿越、1MB 413、NUL 415）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 6: api 历史 I——commits 列表、滞后回源、凭据解密、LRU 工具

**Files:**
- Create: `apps/api/src/history/lru-ttl-cache.ts`、`apps/api/src/history/project-auth.ts`、`apps/api/src/history/history.service.ts`、`apps/api/src/history/history.controller.ts`、`apps/api/src/history/history.module.ts`
- Test: `apps/api/src/history/lru-ttl-cache.spec.ts`、`apps/api/src/history/project-auth.spec.ts`、`apps/api/test/history-commits.int.spec.ts`
- Modify: `apps/api/src/app.module.ts`（imports 追加 `HistoryModule`）

**Interfaces:**
- Consumes: `SvnClient.info`（基座）、`SyncQueueService.enqueueSync`（基座类，本模块自持实例）、`createCredentialCipher`（`@kb/shared`）、T4 `getProjectRow`
- Produces:
  ```ts
  // lru-ttl-cache.ts
  export class LruTtlCache<V> {
    constructor(max: number, ttlMs: number, now?: () => number)
    get(key: string): V | undefined     // 命中刷新 LRU 位序；过期返回 undefined 并删除
    set(key: string, value: V): void    // 超容量淘汰最久未用
    get size(): number
  }

  // project-auth.ts
  export class CredentialUnavailableError extends Error {}
  export function decryptProjectAuth(cfg: PlatformConfig, row: ProjectRow): SvnAuth | undefined

  // history.service.ts（本任务先落 commits 与 headRev；diff/compare 在 Task 7 补）
  export interface CommitItem { revision: number; author: string; date: string; message: string; changedCount: number }
  export interface CommitsPage { total: number; page: number; pageSize: number; items: CommitItem[]; asOf: string | null; syncing: boolean }
  export interface CommitFilter { author?: string; from?: string; to?: string; q?: string; page: number; pageSize: number }
  export class HistoryService {
    commits(projectId: number, f: CommitFilter): Promise<CommitsPage>
  }
  ```
  REST：`GET /projects/:id/commits?author=&from=&to=&q=&page=&pageSize=50`（from/to 格式 `YYYY-MM-DD`，非法 400）

- [x] **Step 1: 写失败单测（LRU 与凭据解密）**

`apps/api/src/history/lru-ttl-cache.spec.ts`：

```ts
import { describe, expect, it, vi } from 'vitest';
import { LruTtlCache } from './lru-ttl-cache';

describe('LruTtlCache：diff/HEAD 缓存（命中/过期/容量）', () => {
  it('命中与未命中', () => {
    const c = new LruTtlCache<number>(2, 60_000);
    c.set('a', 1);
    expect(c.get('a')).toBe(1);
    expect(c.get('b')).toBeUndefined();
  });

  it('TTL 过期（注入时钟）', () => {
    let now = 1_000;
    const c = new LruTtlCache<number>(2, 60_000, () => now);
    c.set('a', 1);
    now += 59_999;
    expect(c.get('a')).toBe(1);
    now += 2;   // 超过 60s
    expect(c.get('a')).toBeUndefined();
    c.set('b', 2);           // 过期键不占容量
    expect(c.size).toBe(1);
  });

  it('容量淘汰：淘汰最久未用（get 刷新位序）', () => {
    let now = 1_000;
    const c = new LruTtlCache<string>(2, 60_000, () => now);
    c.set('a', 'A'); c.set('b', 'B');
    c.get('a');              // a 变为最近使用
    now += 1;
    c.set('c', 'C');         // 淘汰 b
    expect(c.get('a')).toBe('A');
    expect(c.get('b')).toBeUndefined();
    expect(c.get('c')).toBe('C');
  });
});
```

`apps/api/src/history/project-auth.spec.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { createCredentialCipher } from '@kb/shared';
import { CredentialUnavailableError, decryptProjectAuth } from './project-auth';
import type { ProjectRow } from '../../common/project-row';

function row(partial: Partial<ProjectRow>): ProjectRow {
  return { id: 1, slug: 'x', name: 'x', svn_url: 'https://svn.example/x', product_slug: 'p', status: 'ready',
    index_status: 'ready', cred_enc: null, cred_iv: null, cred_tag: null, has_cert: false,
    cert_enc: null, cert_iv: null, cert_tag: null, ...partial };
}

describe('decryptProjectAuth：api 侧凭据解密（与 worker resolveAuth 同语义）', () => {
  it('匿名项目 → undefined', () => {
    expect(decryptProjectAuth({ masterKey: 'k' } as never, row({}))).toBeUndefined();
  });

  it('有密文 + 主密钥可用 → 解出 SvnAuth（含证书）', () => {
    const key = Buffer.alloc(32, 9).toString('base64');
    const cipher = createCredentialCipher(key);
    const blob = cipher.encrypt(JSON.stringify({ username: 'svnuser', password: 'pw' }));
    const cert = cipher.encrypt('-----BEGIN CERTIFICATE-----x');
    const auth = decryptProjectAuth({ masterKey: key } as never, row({
      cred_enc: blob.enc, cred_iv: blob.iv, cred_tag: blob.tag, has_cert: true,
      cert_enc: cert.enc, cert_iv: cert.iv, cert_tag: cert.tag,
    }));
    expect(auth).toEqual({ username: 'svnuser', password: 'pw', certPem: '-----BEGIN CERTIFICATE-----x' });
  });

  it('有密文 + 主密钥缺失 → CredentialUnavailableError（上层降级/503）', () => {
    const key = Buffer.alloc(32, 9).toString('base64');
    const cipher = createCredentialCipher(key);
    const blob = cipher.encrypt('{"username":"u","password":"p"}');
    expect(() => decryptProjectAuth({ masterKey: undefined } as never, row({ cred_enc: blob.enc, cred_iv: blob.iv, cred_tag: blob.tag })))
      .toThrow(CredentialUnavailableError);
  });
});
```

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/api/src/history`
Expected: FAIL —— 模块不存在

- [x] **Step 3: 实现 lru-ttl-cache.ts 与 project-auth.ts**

`apps/api/src/history/lru-ttl-cache.ts`：

```ts
/** 进程内 LRU + TTL 缓存（Map 保持插入序；get 命中删除重插实现"最近使用"）。 */
export class LruTtlCache<V> {
  private readonly map = new Map<string, { value: V; at: number }>();
  constructor(private readonly max: number, private readonly ttlMs: number, private readonly now: () => number = Date.now) {}

  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (this.now() - hit.at > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, hit);   // 刷新为最近使用
    return hit.value;
  }

  set(key: string, value: V): void {
    this.map.delete(key);     // 重插 = 置为最近使用
    this.map.set(key, { value, at: this.now() });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }
}
```

`apps/api/src/history/project-auth.ts`：

```ts
import { createCredentialCipher, type CipherTriple, type PlatformConfig } from '@kb/shared';
import type { SvnAuth } from '@kb/svn-client';
import type { ProjectRow } from '../common/project-row';

/** api 侧凭据解密（worker resolveAuth 的 api 版）：密文 → SvnAuth；匿名项目 undefined；
 *  有密文但主密钥不可用 → CredentialUnavailableError（列表降级吞掉 / diff 503）。 */
export class CredentialUnavailableError extends Error {}

export function decryptProjectAuth(cfg: PlatformConfig, row: ProjectRow): SvnAuth | undefined {
  if (!row.cred_enc) return undefined;
  if (!cfg.masterKey) throw new CredentialUnavailableError('未配置 KB_MASTER_KEY，无法解密项目凭据');
  const cipher = createCredentialCipher(cfg.masterKey);
  const plain = cipher.decrypt({ enc: row.cred_enc, iv: row.cred_iv as string, tag: row.cred_tag as string });
  const { username, password } = JSON.parse(plain) as { username: string; password: string };
  let certPem: string | undefined;
  if (row.has_cert && row.cert_enc) {
    const t: CipherTriple = { enc: row.cert_enc, iv: row.cert_iv as string, tag: row.cert_tag as string };
    certPem = cipher.decrypt(t);
  }
  return { username: username || undefined, password, certPem };
}
```

- [x] **Step 4: 跑单测确认通过**

Run: `pnpm vitest run apps/api/src/history/lru-ttl-cache.spec.ts apps/api/src/history/project-auth.spec.ts`
Expected: PASS

- [x] **Step 5: 写集成失败测试（svnadmin 临时仓库 + 滞后回源）**

`apps/api/test/history-commits.int.spec.ts`：

```ts
import 'reflect-metadata';
import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { Queue } from 'bullmq';
import { createDataSource } from '@kb/db';
import { QUEUE_SVN_SYNC, SESSION_TTL_MS, loadPlatformConfig, syncJobId } from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('commits 列表与滞后回源（集成，svnadmin 临时仓库）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let cookie: string;
  let pid: number;
  let downPid: number;
  const tmp = mkdtempSync(join(tmpdir(), 'kb-hist-'));
  const repoUrl = () => `file://${join(tmp, 'repo')}`;

  beforeAll(async () => {
    // r1 导入 + r2 修改 → HEAD=2
    mkdirSync(join(tmp, 'seed'), { recursive: true });
    writeFileSync(join(tmp, 'seed', 'a.txt'), 'v1\n');
    execSync(`svnadmin create "${join(tmp, 'repo')}"`);
    execSync(`svn import -q -m "r1 初始导入" "${join(tmp, 'seed')}" "${repoUrl()}/trunk"`);
    execSync(`svn checkout -q "${repoUrl()}/trunk" "${join(tmp, 'co')}"`);
    writeFileSync(join(tmp, 'co', 'a.txt'), 'v2\n');
    execSync(`svn commit -q -m "r2 修改" "${join(tmp, 'co')}"`);

    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;   // 保险：即使 worker 消费了测试入队的 job，workdir 也落在 tmp，绝不写真实 products/
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 10).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('ha', $1, 'admin')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4)]);
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-hist', 'x') ON CONFLICT DO NOTHING`);

    // 项目 A：指向临时仓库；先只种 r1 缓存（滞后于 HEAD=2）+ 一条 svn ok 事件（asOf）
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-hist-lag', 'x', $1, 'ready', 'ready' FROM products WHERE slug='it-hist'`, [repoUrl()]);
    pid = (await ds.query(`SELECT id FROM projects WHERE slug='it-hist-lag'`))[0].id;
    await ds.query(`INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
      VALUES ($1, 1, 'alice', now() - interval '1 day', 'r1 初始导入', $2)`, [pid, JSON.stringify(['a.txt'])]);
    await ds.query(`INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1, 'svn', 'ok', '{}')`, [pid]);

    // 项目 B：不可达地址 + 种缓存 → 列表照常（降级）
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-hist-down', 'x', 'https://127.0.0.1:1/svn/nope', 'ready', 'ready' FROM products WHERE slug='it-hist'`);
    downPid = (await ds.query(`SELECT id FROM projects WHERE slug='it-hist-down'`))[0].id;
    await ds.query(`INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
      VALUES ($1, 7, 'bob', now() - interval '2 day', '旧缓存提交', $2)`, [downPid, JSON.stringify(['x.c'])]);

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = await request(app.getHttpServer()).post('/auth/login').send({ username: 'ha', password: 'pw1' });
    cookie = login.headers['set-cookie'][0].split(';')[0];
  }, 120_000);

  afterAll(async () => {
    const cfg = loadPlatformConfig(process.cwd());
    for (const id of [pid, downPid]) {
      const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
      const job = await q.getJob(syncJobId(id)).catch(() => null);
      if (job) await job.remove().catch(() => undefined);
      await q.close();
    }
    await ds?.query(`DELETE FROM commits WHERE project_id IN ($1,$2)`, [pid, downPid]).catch(() => undefined);
    await ds?.query(`DELETE FROM sync_events WHERE project_id IN ($1,$2)`, [pid, downPid]).catch(() => undefined);
    await ds?.query(`DELETE FROM projects WHERE id IN ($1,$2)`, [pid, downPid]).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    await app?.close();
    await ds?.destroy();
  });

  it('未登录 → 401', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/commits`)).status).toBe(401);
  });

  it('滞后：缓存 max(rev)=1 < HEAD=2 → syncing=true 且已入队 sync job；仍返回缓存数据 + asOf', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/commits`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(1);
    expect(r.body.syncing).toBe(true);
    expect(r.body.asOf).toBeTruthy();
    expect(r.body.items[0]).toMatchObject({ revision: 1, author: 'alice', changedCount: 1 });
    const cfg = loadPlatformConfig(process.cwd());
    const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
    const job = await q.getJob(syncJobId(pid));
    expect(job).toBeTruthy();          // 回源已入队（api 不自己跑 svn log，交给既有管道第④步）
    await q.close();
  });

  it('补齐后不再滞后：种入 r2 → syncing=false', async () => {
    await ds.query(`INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
      VALUES ($1, 2, 'alice', now(), 'r2 修改', $2) ON CONFLICT DO NOTHING`, [pid, JSON.stringify(['a.txt'])]);
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/commits`).set('Cookie', cookie);
    expect(r.body.syncing).toBe(false);
    expect(r.body.total).toBe(2);
  });

  it('过滤与分页：author/from/to/q、钳位（page≥1、pageSize≤100）、非法日期 400', async () => {
    const byAuthor = await request(app.getHttpServer()).get(`/projects/${pid}/commits?author=alice`).set('Cookie', cookie);
    expect(byAuthor.body.total).toBe(2);
    const byKw = await request(app.getHttpServer()).get(`/projects/${pid}/commits?q=${encodeURIComponent('初始')}`).set('Cookie', cookie);
    expect(byKw.body.total).toBe(1);
    const future = await request(app.getHttpServer()).get(`/projects/${pid}/commits?from=2099-01-01`).set('Cookie', cookie);
    expect(future.body.total).toBe(0);
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/commits?page=0`).set('Cookie', cookie)).body.page).toBe(1);
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/commits?pageSize=999`).set('Cookie', cookie)).body.pageSize).toBe(100);
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/commits?from=2099/01/01`).set('Cookie', cookie)).status).toBe(400);
  });

  it('降级：svn 不可达项目列表照常 200（syncing=false，svn info 失败被吞掉）', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${downPid}/commits`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(1);
    expect(r.body.syncing).toBe(false);
    expect(r.body.items[0].revision).toBe(7);
  });
});
```

- [x] **Step 6: 跑集成确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/history-commits.int.spec.ts`
Expected: FAIL —— 404（路由不存在）

- [x] **Step 7: 实现 service/controller/module 并注册**

`apps/api/src/history/history.service.ts`：

```ts
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { loadPlatformConfig } from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { getProjectRow } from '../common/project-row';
import { SyncQueueService } from '../queue/sync-queue.service';
import { decryptProjectAuth } from './project-auth';
import { LruTtlCache } from './lru-ttl-cache';
import type { CommitFilter, CommitItem, CommitsPage } from './types';

const HEAD_CACHE_LIMIT = 100;
const HEAD_CACHE_TTL_MS = 60_000;   // design doc 第 4 节：svn info 60s 内存缓存

@Injectable()
export class HistoryService {
  private readonly svn = new SvnClient();
  private readonly headCache = new LruTtlCache<number>(HEAD_CACHE_LIMIT, HEAD_CACHE_TTL_MS);

  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly queue: SyncQueueService,
  ) {}

  /** 列表：commits 缓存表为事实源（全参数化 WHERE）；滞后判定 best-effort，svn 失败一律吞掉 */
  async commits(projectId: number, f: CommitFilter): Promise<CommitsPage> {
    const row = await getProjectRow(this.ds, projectId);
    if (f.from && !/^\d{4}-\d{2}-\d{2}$/.test(f.from)) throw new BadRequestException('from 必须是 YYYY-MM-DD');
    if (f.to && !/^\d{4}-\d{2}-\d{2}$/.test(f.to)) throw new BadRequestException('to 必须是 YYYY-MM-DD');

    const where = ['project_id = $1'];
    const params: unknown[] = [projectId];
    if (f.author) { params.push(f.author); where.push(`author = $${params.length}`); }
    if (f.from) { params.push(`${f.from} 00:00:00`); where.push(`commit_date >= $${params.length}::timestamptz`); }
    if (f.to) { params.push(`${f.to} 23:59:59`); where.push(`commit_date <= $${params.length}::timestamptz`); }
    if (f.q) { params.push(`%${f.q}%`); where.push(`message ILIKE $${params.length}`); }
    const whereSql = `WHERE ${where.join(' AND ')}`;

    const total = (await this.ds.query(`SELECT count(*)::int AS n FROM commits ${whereSql}`, params))[0].n;
    const offset = (f.page - 1) * f.pageSize;
    const rows = await this.ds.query(
      `SELECT revision, author, commit_date, message, jsonb_array_length(changed_files) AS changed_count
       FROM commits ${whereSql} ORDER BY revision DESC OFFSET $${params.length + 1} LIMIT $${params.length + 2}`,
      [...params, offset, f.pageSize],
    );
    const items: CommitItem[] = rows.map((r: Record<string, unknown>) => ({
      revision: r.revision as number,
      author: r.author as string,
      date: new Date(r.commit_date as string).toISOString(),
      message: r.message as string,
      changedCount: r.changed_count as number,
    }));

    // 滞后判定 → 回源入队（复用既有管道第④步补 commits）；本次仍返回缓存数据 + asOf（design doc 第 4 节）
    const maxRow = await this.ds.query(`SELECT max(revision) AS m FROM commits WHERE project_id = $1`, [projectId]);
    const maxRev = maxRow[0]?.m ?? null;
    const head = await this.headRev(row);
    let syncing = false;
    if (head !== null && (maxRev === null || maxRev < head)) {
      syncing = true;
      void this.queue.enqueueSync(projectId, 'auto').catch(() => undefined);   // 入队失败不影响本次响应
    }

    const asOfRow = await this.ds.query(
      `SELECT max(created_at) AS t FROM sync_events WHERE project_id = $1 AND kind = 'svn' AND status = 'ok'`, [projectId],
    );
    const asOf = asOfRow[0]?.t ? new Date(asOfRow[0].t as string).toISOString() : null;
    return { total, page: f.page, pageSize: f.pageSize, items, asOf, syncing };
  }

  /** HEAD 判定：60s LRU 缓存；svn/凭据失败 → null（列表降级，永不因 svn 不可达而 5xx） */
  private async headRev(row: Awaited<ReturnType<typeof getProjectRow>>): Promise<number | null> {
    const cached = this.headCache.get(String(row.id));
    if (cached !== undefined) return cached;
    try {
      const auth = decryptProjectAuth(loadPlatformConfig(process.cwd()), row);
      const info = await this.svn.info(row.svn_url, auth);
      this.headCache.set(String(row.id), info.revision);
      return info.revision;
    } catch {
      return null;
    }
  }
}
```

`apps/api/src/history/types.ts`：

```ts
export interface CommitItem { revision: number; author: string; date: string; message: string; changedCount: number }
export interface CommitsPage { total: number; page: number; pageSize: number; items: CommitItem[]; asOf: string | null; syncing: boolean }
export interface CommitFilter { author?: string; from?: string; to?: string; q?: string; page: number; pageSize: number }
```

`apps/api/src/history/history.controller.ts`：

```ts
import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { clampInt } from '../search/clamp';
import { HistoryService } from './history.service';

/** 登录可读；diff/compare 见 Task 7 */
@Controller('projects')
export class HistoryController {
  constructor(private readonly history: HistoryService) {}

  @Get(':id/commits')
  commits(
    @Param('id', ParseIntPipe) id: number,
    @Query('author') author?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.history.commits(id, {
      author: author?.trim() || undefined,
      from: from?.trim() || undefined,
      to: to?.trim() || undefined,
      q: q?.trim() || undefined,
      page: clampInt(page, 1, 1, 1_000_000),
      pageSize: clampInt(pageSize, 50, 1, 100),
    });
  }
}
```

`apps/api/src/history/history.module.ts`：

```ts
import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { SyncQueueService } from '../queue/sync-queue.service';
import { HistoryController } from './history.controller';
import { HistoryService } from './history.service';

/** SyncQueueService 自持实例（SyncModule 未 export；BullMQ 同名 Queue 多实例安全） */
@Module({ imports: [DbModule], controllers: [HistoryController], providers: [HistoryService, SyncQueueService] })
export class HistoryModule {}
```

`apps/api/src/app.module.ts`：imports 追加 `HistoryModule`。

- [x] **Step 8: 跑集成与单测确认绿 + api 构建**

Run: `KB_IT=1 pnpm vitest run apps/api/test/history-commits.int.spec.ts && pnpm vitest run apps/api/src/history && pnpm --filter @kb/api build`
Expected: 全部 PASS（滞后→syncing=true+入队、降级列表照常）

- [x] **Step 9: Commit**

```bash
git add apps/api/src/history apps/api/src/app.module.ts apps/api/test/history-commits.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(history): commits 缓存列表（author/时间段/关键字过滤分页）+ 滞后回源入队 + asOf 数据截止

列表纯缓存表事实源；svn info 60s LRU 判定滞后，滞后即复用既有同步管道补齐；svn 不可达时列表照常。

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 7: api 历史 II——单提交 diff、两 revision 对比、503 降级、diff 解析器

**Files:**
- Create: `apps/api/src/history/diff-parser.ts`
- Test: `apps/api/src/history/diff-parser.spec.ts`、`apps/api/test/history-diff.int.spec.ts`
- Modify: `apps/api/src/history/history.service.ts`（追加 `commitDiff/compare` 与 diffCache）、`apps/api/src/history/history.controller.ts`（追加两路由）

**Interfaces:**
- Consumes: Task 6 `LruTtlCache`、`decryptProjectAuth`、`getProjectRow`；基座 `SvnClient.diff(url, from, to, auth?)`
- Produces:
  ```ts
  // diff-parser.ts
  export interface DiffLine { t: '+' | '-' | ' '; s: string }
  export interface DiffHunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLine[] }
  export interface DiffFile { path: string; additions: number; deletions: number; hunks: DiffHunk[] }
  export function parseUnifiedDiff(stdout: string): DiffFile[]

  // history.service.ts 追加
  export class HistoryService {
    // …Task 6 已有…
    commitDiff(projectId: number, rev: number): Promise<DiffFile[]>   // LRU(50, 60s)，key=`{projectId}:{rev}`
    compare(projectId: number, from: number, to: number): Promise<DiffFile[]>   // 不缓存；from>=to → 400
  }
  ```
  REST：`GET /projects/:id/commits/:rev/diff`、`GET /projects/:id/compare?from=&to=`；svn 失败 → `503 { reason: 'svn 不可达' }`

- [x] **Step 1: 写失败单测（真实 svn diff 样本解析）**

`apps/api/src/history/diff-parser.spec.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from './diff-parser';

// 2026-09-17 由 svnadmin 临时仓库 r1→r2 实测捕获的原始 `svn diff -c 2` 输出（tab 保留）
const SAMPLE = [
  'Index: src/calc.c',
  '===================================================================',
  '--- src/calc.c\t(revision 1)',
  '+++ src/calc.c\t(revision 2)',
  '@@ -1,7 +1,7 @@',
  ' int add(int a, int b) {',
  '-    return a + b;',
  '+    return a + b + 1;',
  ' }',
  ' ',
  ' int main(void) {',
  '-    return add(1, 2);',
  '+    return add(2, 3);',
  '}',
  'Index: src/conf.xml',
  '===================================================================',
  '--- src/conf.xml\t(revision 1)',
  '+++ src/conf.xml\t(revision 2)',
  '@@ -1,3 +1,4 @@',
  ' <config>',
  '-  <port>80</port>',
  '+  <port>8080</port>',
  '+  <host>0.0.0.0</host>',
  ' </config>',
  '',
].join('\n');

describe('parseUnifiedDiff：svn unified diff 解析（真实样例）', () => {
  it('多文件：路径/增删行数/块结构', () => {
    const files = parseUnifiedDiff(SAMPLE);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ path: 'src/calc.c', additions: 2, deletions: 2 });
    expect(files[0].hunks).toHaveLength(1);
    expect(files[0].hunks[0]).toMatchObject({ oldStart: 1, oldLines: 7, newStart: 1, newLines: 7 });
    expect(files[0].hunks[0].lines[0]).toEqual({ t: ' ', s: 'int add(int a, int b) {' });
    expect(files[1]).toMatchObject({ path: 'src/conf.xml', additions: 2, deletions: 1 });
    expect(files[1].hunks[0].newLines).toBe(4);
  });

  it('空输出 → 空数组（纯属性提交/无差异）', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });

  it('\\ No newline at end of file 与末尾换行不误计', () => {
    const out = ['Index: x.c', '===================================================================', '--- x.c\t(revision 1)', '+++ x.c\t(revision 2)', '@@ -1 +1 @@', '-a', '\\ No newline at end of file', '+b', ''].join('\n');
    const f = parseUnifiedDiff(out);
    expect(f[0]).toMatchObject({ additions: 1, deletions: 1 });
  });
});
```

- [x] **Step 2: 跑单测确认失败**

Run: `pnpm vitest run apps/api/src/history/diff-parser.spec.ts`
Expected: FAIL —— 模块不存在

- [x] **Step 3: 实现 diff-parser.ts**

```ts
/** svn unified diff → 结构化文件数组（供 side-by-side 渲染）。
 *  文件以 "Index: <path>" 开始；hunk 头 "@@ -o[,n] +p[,m] @@"；行类型 +/-/空格（空串行按上下文处理，
 *  但吞掉 split 产生的末尾空串）。"---/+++/===" 与 "\ No newline…" 行跳过不计数。 */
export interface DiffLine { t: '+' | '-' | ' '; s: string }
export interface DiffHunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLine[] }
export interface DiffFile { path: string; additions: number; deletions: number; hunks: DiffHunk[] }

export function parseUnifiedDiff(stdout: string): DiffFile[] {
  const lines = stdout.split('\n');
  if (lines.at(-1) === '') lines.pop();

  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  let hunk: DiffHunk | null = null;

  for (const line of lines) {
    if (line.startsWith('Index: ')) {
      cur = { path: line.slice(7).trim(), additions: 0, deletions: 0, hunks: [] };
      files.push(cur);
      hunk = null;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (m) {
        hunk = {
          oldStart: Number(m[1]), oldLines: m[2] === undefined ? 1 : Number(m[2]),
          newStart: Number(m[3]), newLines: m[4] === undefined ? 1 : Number(m[4]),
          lines: [],
        };
        cur.hunks.push(hunk);
      }
      continue;
    }
    if (hunk && (line === '' || line.startsWith(' ') || line.startsWith('+') || line.startsWith('-'))) {
      const t = line.startsWith('+') ? '+' : line.startsWith('-') ? '-' : ' ';
      const s = t === ' ' ? (line === '' ? '' : line.slice(1)) : line.slice(1);
      hunk.lines.push({ t, s });
      if (t === '+') cur.additions++;
      else if (t === '-') cur.deletions++;
    }
  }
  return files;
}
```

- [x] **Step 4: 跑单测确认通过**

Run: `pnpm vitest run apps/api/src/history/diff-parser.spec.ts`
Expected: PASS

- [x] **Step 5: 写集成失败测试（diff -c / compare / LRU / 503）**

`apps/api/test/history-diff.int.spec.ts`（svnadmin 仓库搭建与 Task 6 集成测试相同的 beforeAll 骨架；差异点如下，其余照抄 `history-commits.int.spec.ts` 的登录/建库部分）：

```ts
// …与 history-commits.int.spec.ts 相同的 RUN/d/beforeAll 骨架，但：
//  - 项目 svn_url 指向临时仓库（r1 a.txt=v1 → r2 a.txt=v2），且种入 rev=1、rev=2 两条 commits 缓存
//  - 不可达项目 downPid 同 Task 6
d('diff/compare（集成）', () => {
  it('未登录 → 401', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/commits/2/diff`)).status).toBe(401);
  });

  it('commitDiff：svn diff -c rev 解析为文件数组（增删行数正确）', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/commits/2/diff`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(1);
    expect(r.body[0]).toMatchObject({ path: 'a.txt', additions: 1, deletions: 1 });
    expect(r.body[0].hunks[0].lines).toEqual([
      { t: '-', s: 'v1' },
      { t: '+', s: 'v2' },
    ]);
  });

  it('LRU：同 rev 二次命中（行为等价，结果一致）', async () => {
    const r1 = await request(app.getHttpServer()).get(`/projects/${pid}/commits/2/diff`).set('Cookie', cookie);
    const r2 = await request(app.getHttpServer()).get(`/projects/${pid}/commits/2/diff`).set('Cookie', cookie);
    expect(r2.body).toEqual(r1.body);
  });

  it('compare：两 revision 累积 diff；from>=to → 400', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/compare?from=1&to=2`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body[0]).toMatchObject({ path: 'a.txt', additions: 1, deletions: 1 });
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/compare?from=2&to=1`).set('Cookie', cookie)).status).toBe(400);
  });

  it('降级：不可达项目 diff → 503 { reason: "svn 不可达" }；rev 非法 → 400', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${downPid}/commits/7/diff`).set('Cookie', cookie);
    expect(r.status).toBe(503);
    expect(r.body.reason).toBe('svn 不可达');
    expect((await request(app.getHttpServer()).get(`/projects/${downPid}/commits/xx/diff`).set('Cookie', cookie)).status).toBe(400);
  });
});
```

- [x] **Step 6: 跑集成确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/history-diff.int.spec.ts`
Expected: FAIL —— 404（路由不存在）

- [x] **Step 7: 实现 service 扩展与两路由**

`apps/api/src/history/history.service.ts` 追加（类成员与 import 调整）：

```ts
// 文件头新增 import：
import { HttpException, HttpStatus } from '@nestjs/common';
import { parseUnifiedDiff, type DiffFile } from './diff-parser';

const DIFF_CACHE_LIMIT = 50;
const DIFF_CACHE_TTL_MS = 60_000;   // design doc 第 4 节：diff -c LRU 50 条 × 60s

// 类成员追加：
  private readonly diffCache = new LruTtlCache<DiffFile[]>(DIFF_CACHE_LIMIT, DIFF_CACHE_TTL_MS);

// 类方法追加：
  /** 单提交 diff：svn diff -c rev ≡ -r rev-1:rev（不改 svn-client）；LRU(50,60s) 缓存；失败 503 */
  async commitDiff(projectId: number, rev: number): Promise<DiffFile[]> {
    if (!Number.isInteger(rev) || rev < 1) throw new BadRequestException('revision 必须是正整数');
    const key = `${projectId}:${rev}`;
    const hit = this.diffCache.get(key);
    if (hit) return hit;
    const row = await getProjectRow(this.ds, projectId);
    const parsed = await this.svnDiffParsed(row, rev - 1, rev);
    this.diffCache.set(key, parsed);
    return parsed;
  }

  /** 任意两 revision 目录级对比：不缓存（design doc 第 4 节） */
  async compare(projectId: number, from: number, to: number): Promise<DiffFile[]> {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0) throw new BadRequestException('from/to 必须是非负整数');
    if (from >= to) throw new BadRequestException('from 必须小于 to');
    const row = await getProjectRow(this.ds, projectId);
    return this.svnDiffParsed(row, from, to);
  }

  /** svn diff + 解析 + 统一降级：svn/凭据失败 → 503 { reason: 'svn 不可达' } */
  private async svnDiffParsed(row: Awaited<ReturnType<typeof getProjectRow>>, from: number, to: number): Promise<DiffFile[]> {
    try {
      const auth = decryptProjectAuth(loadPlatformConfig(process.cwd()), row);
      const stdout = await this.svn.diff(row.svn_url, from, to, auth);
      return parseUnifiedDiff(stdout);
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw new HttpException({ reason: 'svn 不可达' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
  }
```

`apps/api/src/history/history.controller.ts` 追加：

```ts
  @Get(':id/commits/:rev/diff')
  commitDiff(@Param('id', ParseIntPipe) id: number, @Param('rev', ParseIntPipe) rev: number) {
    return this.history.commitDiff(id, rev);
  }

  @Get(':id/compare')
  compare(@Param('id', ParseIntPipe) id: number, @Query('from', ParseIntPipe) from: number, @Query('to', ParseIntPipe) to: number) {
    return this.history.compare(id, from, to);
  }
```

注意路由顺序：`:id/commits/:rev/diff` 与 Task 6 的 `:id/commits` 不冲突（段数不同）；`@Query('from', ParseIntPipe)` 对缺失/非数字抛 400（`from>=to` 的语义校验在 service）。

- [x] **Step 8: 跑集成与单测确认绿 + api 构建**

Run: `KB_IT=1 pnpm vitest run apps/api/test/history-diff.int.spec.ts apps/api/test/history-commits.int.spec.ts && pnpm vitest run apps/api/src/history && pnpm --filter @kb/api build`
Expected: 全部 PASS

- [x] **Step 9: Commit**

```bash
git add apps/api/src/history apps/api/test/history-diff.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(history): 单提交 diff（svn diff -c 等价 + LRU 50×60s）、两 revision compare、svn 失败 503 降级

真实 svn unified diff 样本解析单测（多文件/增删计数/No-newline 容错）。

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 8: web linkify 收口与 /search 页

**Files:**
- Create: `apps/web/src/utils/linkify.ts`、`apps/web/src/views/SearchView.vue`
- Modify: `apps/web/src/api.ts`（追加类型）、`apps/web/src/router.ts`（追加路由）、`apps/web/src/App.vue`（导航追加"检索"）

**Interfaces:**
- Consumes: T4 REST（`/projects/:id/search`、`/projects/:id/symbols/:name/callers|callees`）、T2 `buildBrowseUrl`（`@kb/shared`）
- Produces:
  ```ts
  // utils/linkify.ts（web 侧唯一 import 面）
  export { buildBrowseUrl, parseBrowseUrl, normalizeRelPath, type BrowseLocation } from '@kb/shared';

  // api.ts 追加类型
  export interface ProjectView { id: number; productSlug: string; slug: string; name: string; status: string; indexStatus: string; svnUrl: string; hasCredentials: boolean; usernameMasked: string | null; hasCert: boolean; lastSyncedRev: number | null; errorMsg: string | null; workdir: string }
  export interface HitItem { name: string; kind: string; path: string; line: number; url: string }
  export interface TreeResp { dirs: string[]; files: Array<{ name: string; size: number }> }
  export interface FileResp { content: string; size: number; lineCount: number }
  export interface CommitItem { revision: number; author: string; date: string; message: string; changedCount: number }
  export interface CommitsPage { total: number; page: number; pageSize: number; items: CommitItem[]; asOf: string | null; syncing: boolean }
  export interface DiffLineDto { t: '+' | '-' | ' '; s: string }
  export interface DiffHunkDto { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLineDto[] }
  export interface DiffFileDto { path: string; additions: number; deletions: number; hunks: DiffHunkDto[] }
  ```

- [x] **Step 1: 追加类型与 linkify 收口**

`apps/web/src/api.ts` 末尾追加上面 Interfaces 中的全部类型（axios 实例不动）。

新建 `apps/web/src/utils/linkify.ts`：

```ts
/** 定位链接的 web 侧唯一入口（生成/解析都从 shared 出，本文件只是收口 import 面） */
export { buildBrowseUrl, parseBrowseUrl, normalizeRelPath, type BrowseLocation } from '@kb/shared';
```

- [x] **Step 2: 路由与导航**

`apps/web/src/router.ts` routes 数组追加（在 `/projects/:id` 之后）：

```ts
{ path: '/search', component: () => import('./views/SearchView.vue') },
```

`apps/web/src/App.vue` 导航区（`<router-link to="/">项目</router-link>` 之后）追加：

```html
<router-link to="/search">检索</router-link>
```

- [x] **Step 3: 实现 SearchView.vue**

`apps/web/src/views/SearchView.vue`：

```vue
<template>
  <div>
    <h2>代码检索</h2>
    <div style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap">
      <el-select v-model="projectId" placeholder="选择项目" style="width: 240px">
        <el-option v-for="p in projects" :key="p.id" :label="`${p.productSlug} / ${p.slug}`" :value="p.id" />
      </el-select>
      <el-input v-model="q" style="width: 320px" clearable placeholder="符号名或关键字" @keyup.enter="doSearch" />
      <el-button type="primary" :loading="loading" @click="doSearch">检索</el-button>
    </div>
    <el-tabs v-model="tab" style="margin-top: 8px">
      <el-tab-pane label="符号" name="symbol" />
      <el-tab-pane label="全文" name="full" />
    </el-tabs>

    <el-empty v-if="!hits.length && !loading" description="无结果（先选项目再检索）" />
    <ul class="hits">
      <li v-for="(h, i) in hits" :key="`${h.path}:${h.line}:${i}`">
        <el-tag size="small" type="info">{{ h.kind }}</el-tag>
        <a class="name" href="#" @click.prevent="go(h.url)">{{ h.name }}</a>
        <span class="loc">{{ h.path }}:{{ h.line }}</span>
        <template v-if="tab === 'symbol'">
          <el-button link size="small" @click="showRefs(i, 'callers')">调用者</el-button>
          <el-button link size="small" @click="showRefs(i, 'callees')">被调用</el-button>
        </template>
        <div v-if="expanded === i" class="refs">
          <div v-if="!refs.items.length" class="loc">（无{{ refs.kind === 'callers' ? '调用者' : '被调用' }}）</div>
          <div v-for="(r, j) in refs.items" :key="j">
            <el-tag size="small" type="info">{{ r.kind }}</el-tag>
            <a class="name" href="#" @click.prevent="go(r.url)">{{ r.name }}</a>
            <span class="loc">{{ r.path }}:{{ r.line }}</span>
          </div>
        </div>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, type HitItem, type ProjectView } from '../api';

const router = useRouter();
const projects = ref<ProjectView[]>([]);
const projectId = ref<number>();
const tab = ref<'symbol' | 'full'>('symbol');
const q = ref('');
const loading = ref(false);
const hits = ref<HitItem[]>([]);
const expanded = ref<number | null>(null);
const refs = ref<{ kind: 'callers' | 'callees'; items: HitItem[] }>({ kind: 'callers', items: [] });

onMounted(async () => {
  projects.value = (await api.get('/projects')).data;
});

async function doSearch(): Promise<void> {
  if (!projectId.value || !q.value.trim()) return;
  loading.value = true;
  expanded.value = null;
  try {
    const r = await api.get(`/projects/${projectId.value}/search`, { params: { q: q.value, mode: tab.value, limit: 20 } });
    hits.value = r.data;
  } finally {
    loading.value = false;
  }
}

/** 调用链视图（code-search delta spec：点击"调用者"列出调用位置并可跳源码） */
async function showRefs(idx: number, kind: 'callers' | 'callees'): Promise<void> {
  if (expanded.value === idx && refs.value.kind === kind) { expanded.value = null; return; }
  const name = hits.value[idx].name;
  const r = await api.get(`/projects/${projectId.value}/symbols/${encodeURIComponent(name)}/${kind}`, { params: { limit: 50 } });
  refs.value = { kind, items: r.data };
  expanded.value = idx;
}

/** url 为站内定位链接（/browse/...#L n），直接交给路由 */
function go(url: string): void {
  void router.push(url);
}
</script>

<style scoped>
.hits { list-style: none; padding: 0; }
.hits li { padding: 6px 0; border-bottom: 1px solid #f0f0f0; }
.name { margin: 0 8px; font-weight: 600; }
.loc { color: #888; font-size: 12px; margin: 0 8px; }
.refs { margin: 6px 0 0 24px; }
</style>
```

- [x] **Step 4: 构建验证**

Run: `pnpm --filter @kb/web build`
Expected: vite build 成功（vue-tsc 不在 build 链，类型错误主要由编辑器暴露；如有明显 TS 报错以 `vue-tsc --noEmit` 复核并修复）

- [x] **Step 5: dev 冒烟（手测）**

```bash
pnpm dev:api &   # :3100，或复用已运行的 dev api
pnpm dev:web     # :5173
```

浏览器（登录 admin / kb_admin_dev_2026）：
1. `/search` 选 `surveillance / fgv100`，符号 tab 搜 `picStore_DISK` → 命中 `libStore/StorePicMgr.c:513`；
2. 点结果名 → 跳 `/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513`（browse 页 T9 完成后验证滚动；本任务允许 404）；
3. 点"调用者" → 列出 `picStoreFromFile`；点"被调用"（在 picStoreFromFile 行）→ 列出 `picStore_DISK`。

- [x] **Step 6: Commit**

```bash
git add apps/web/src/utils/linkify.ts apps/web/src/views/SearchView.vue apps/web/src/api.ts apps/web/src/router.ts apps/web/src/App.vue
git commit -m "$(cat <<'EOF'
feat(web): /search 页——项目选择器 + 符号/全文双 tab + 结果定位链接跳转 + 调用链展开

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 9: web /browse 页（el-tree 懒加载 + Shiki + 行号 + #L 滚动）

**Files:**
- Create: `apps/web/src/shiki.ts`、`apps/web/src/views/BrowseView.vue`
- Modify: `apps/web/src/router.ts`（追加路由）、`apps/web/package.json`（依赖 `shiki`，经 `pnpm --filter @kb/web add shiki`）

**Interfaces:**
- Consumes: T5 REST（`/projects/:id/tree|file`）、`api.ts` 类型、项目解析走 `GET /projects` 列表按双 slug 匹配
- Produces: 路由 `/:productSlug/:projectSlug/:path(.*)?` 的浏览页（供 /search 与 change 4/5 的定位链接落地）

- [x] **Step 1: 安装 shiki**

```bash
pnpm --filter @kb/web add shiki
```
Expected: 安装成功（走根 .npmrc 代理）；`apps/web/package.json` dependencies 出现 `"shiki": "^…"`

- [x] **Step 2: 实现 shiki 单例**

`apps/web/src/shiki.ts`：

```ts
import { createHighlighter, type Highlighter } from 'shiki';

/** 单例异步 highlighter：按 design doc 第 3 节按需加载 c/cpp/h/js/ts/xml 等 grammar，一次性预热 */
let cached: Promise<Highlighter> | null = null;
const LANGS = ['c', 'cpp', 'javascript', 'typescript', 'xml', 'json', 'shell'];

export function getHighlighter(): Promise<Highlighter> {
  cached ??= createHighlighter({ themes: ['github-light'], langs: [...LANGS] });
  return cached;
}

const EXT_MAP: Record<string, string> = {
  c: 'c', h: 'c',
  cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  xml: 'xml', json: 'json', sh: 'shell',
};

/** 按扩展名识别语言；未知扩展名 → 'text'（不高亮，直接渲染） */
export function langOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return EXT_MAP[ext] ?? 'text';
}
```

- [x] **Step 3: 路由追加**

`apps/web/src/router.ts` routes 追加：

```ts
{ path: '/browse/:productSlug/:projectSlug/:path(.*)?', component: () => import('./views/BrowseView.vue') },
```

- [x] **Step 4: 实现 BrowseView.vue**

`apps/web/src/views/BrowseView.vue`：

```vue
<template>
  <div>
    <div class="head">
      <h2 style="margin: 0">代码浏览</h2>
      <template v-if="project">
        <el-tag>{{ project.productSlug }} / {{ project.slug }}</el-tag>
        <StatusBadge :status="project.status" />
        <StatusBadge :status="project.indexStatus" />
        <span class="loc">浏览的是工作副本现状（数据随最近一次同步）</span>
      </template>
    </div>

    <div class="layout">
      <div class="tree-col">
        <el-input v-model="filterKw" size="small" placeholder="过滤已加载节点" clearable style="margin-bottom: 6px" />
        <el-tree
          ref="treeRef"
          class="tree"
          lazy
          :load="loadNode"
          :props="{ label: 'name', isLeaf: 'leaf' }"
          node-key="path"
          :filter-node-method="filterNode"
          @node-click="onNodeClick"
        />
      </div>
      <div class="pane">
        <el-alert v-if="fileErr" :title="fileErr" type="warning" show-icon :closable="false" />
        <template v-else-if="html">
          <div class="file-head">
            <b>{{ routePath }}</b>
            <span class="loc" v-if="fileMeta">{{ fileMeta.size }} 字节 · {{ fileMeta.lineCount }} 行</span>
          </div>
          <!-- eslint-disable-next-line vue/no-v-html：内容来自 Shiki 高亮器（对源码转义），非用户 HTML -->
          <div class="code" ref="codeEl" v-html="html"></div>
        </template>
        <el-empty v-else description="左侧选择文件" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type FileResp, type ProjectView, type TreeResp } from '../api';
import { getHighlighter, langOf } from '../shiki';
import StatusBadge from '../components/StatusBadge.vue';

interface TreeNode { name: string; path: string; leaf: boolean; size?: number }

const route = useRoute();
const router = useRouter();
const project = ref<ProjectView | null>(null);
const treeRef = ref<{ filter: (kw: string) => void } | null>(null);
const filterKw = ref('');
const codeEl = ref<HTMLElement>();
const html = ref('');
const fileErr = ref('');
const fileMeta = ref<FileResp | null>(null);

const productSlug = () => String(route.params.productSlug);
const projectSlug = () => String(route.params.projectSlug);
const routePath = () => (typeof route.params.path === 'string' ? route.params.path : '');

onMounted(async () => {
  const list: ProjectView[] = (await api.get('/projects')).data;
  project.value = list.find((p) => p.productSlug === productSlug() && p.slug === projectSlug()) ?? null;
  await openFromRoute();
});

watch(() => route.fullPath, () => void openFromRoute());

/** 目录树关键字过滤（delta spec：支持折叠/过滤）——只作用于已加载节点 */
watch(filterKw, (kw) => treeRef.value?.filter(kw));

function filterNode(kw: string, data: TreeNode): boolean {
  if (!kw) return true;
  return data.name.toLowerCase().includes(kw.toLowerCase());
}

/** 打开路由所指文件并滚动到 #L 行 */
async function openFromRoute(): Promise<void> {
  const p = routePath();
  if (!project.value || !p) { html.value = ''; return; }
  await loadFile(p);
}

async function loadFile(path: string): Promise<void> {
  fileErr.value = '';
  fileMeta.value = null;
  try {
    const r = await api.get<FileResp>(`/projects/${project.value!.id}/file`, { params: { path } });
    fileMeta.value = r.data;
    const highlighter = await getHighlighter();
    html.value = highlighter.codeToHtml(r.data.content, { lang: langOf(path), theme: 'github-light' });
    await nextTick();
    markLines();
    scrollToHashLine();
  } catch (e) {
    html.value = '';
    const status = (e as { response?: { status?: number; data?: { reason?: string } } }).response?.status;
    const reason = (e as { response?: { data?: { reason?: string } } }).response?.data?.reason;
    const size = (e as { response?: { data?: { size?: number } } }).response?.data?.size;
    fileErr.value = reason
      ? `${reason}${size ? `（${size} 字节）` : ''}`
      : status === 403 ? '路径越界'
      : status === 404 ? '文件不存在'
      : '文件加载失败';
  }
}

/** shiki 每行输出 .line span——补 data-line 供 CSS 行号与锚点滚动 */
function markLines(): void {
  codeEl.value?.querySelectorAll('.line').forEach((el, i) => {
    (el as HTMLElement).dataset.line = String(i + 1);
  });
}

function scrollToHashLine(): void {
  const m = /^#L(\d+)$/.exec(route.hash);
  if (!m) return;
  const line = codeEl.value?.querySelector(`[data-line="${m[1]}"]`) as HTMLElement | null;
  if (line) {
    line.scrollIntoView({ block: 'center' });
    line.classList.add('line-hl');
  }
}

/** el-tree 懒加载：level 0 = 根层；目录在前由后端保证 */
async function loadNode(node: { level: number; data?: TreeNode }, resolve: (children: TreeNode[]) => void): Promise<void> {
  if (!project.value) { resolve([]); return; }
  const parent = node.level === 0 ? '' : node.data!.path;
  const r = await api.get<TreeResp>(`/projects/${project.value.id}/tree`, { params: { path: parent } });
  resolve([
    ...r.data.dirs.map((d): TreeNode => ({ name: d, path: parent ? `${parent}/${d}` : d, leaf: false })),
    ...r.data.files.map((f): TreeNode => ({ name: f.name, path: parent ? `${parent}/${f.name}` : f.name, leaf: true, size: f.size })),
  ]);
}

function onNodeClick(data: TreeNode): void {
  if (data.leaf) void router.push({ path: `/browse/${productSlug()}/${projectSlug()}/${data.path}` });
}
</script>

<style scoped>
.head { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 10px; }
.loc { color: #888; font-size: 12px; }
.layout { display: flex; gap: 16px; align-items: flex-start; }
.tree-col { width: 320px; flex: none; }
.pane { flex: 1; min-width: 0; }
.file-head { display: flex; gap: 12px; align-items: baseline; padding: 6px 0; }
.code :deep(pre) { margin: 0; padding: 8px 0; overflow-x: auto; background: #fff; border: 1px solid #eee; border-radius: 4px; }
.code :deep(.line) { display: inline-block; width: 100%; padding-left: 56px; position: relative; min-height: 1.4em; }
.code :deep(.line::before) { content: attr(data-line); position: absolute; left: 0; width: 48px; text-align: right; color: #aaa; font-size: 12px; user-select: none; }
.code :deep(.line-hl) { background: #fff8c5; }
</style>
```

实现注记（执行者按此为准，可微调但不许降级语义）：
- 节点点击一律 `router.push` 站内跳转（不得 `location.href` 整页刷新）；文件面板由路由参数驱动，/search 的定位链接（含 `#L<n>`）由此直达。
- 行号用 CSS `attr(data-line)` 画 gutter，锚点滚动用 `querySelector('[data-line="n"]')`——不用真 `#L` 锚元素，但 URL hash 仍是 `#L<n>`（可分享）。
- 目录树过滤只作用于已加载节点（懒加载语义下的合理实现，满足 delta spec"折叠/过滤"）。

- [x] **Step 5: 构建验证**

Run: `pnpm --filter @kb/web build`
Expected: build 成功（首次构建会打包 shiki，产物变大属预期）

- [x] **Step 6: dev 冒烟（手测，接 Task 8 环境）**

1. `/search` 点 `picStore_DISK` 结果 → `/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513` 打开，C 高亮 + 行号，自动滚动到 513 行并高亮；
2. 左树根层懒加载（首次只拉一层），展开 `libStore` → 点击 `StorePicMgr.c` 同样定位；
3. 选 `goahead-4.1.3` 下任一 `.h` → 正常高亮；选一个图片/`.so`（若树中可见）→ 415 提示条；构造超大文件路径 → 413 提示条带字节数。

- [x] **Step 7: Commit**

```bash
git add apps/web/src/shiki.ts apps/web/src/views/BrowseView.vue apps/web/src/router.ts apps/web/package.json pnpm-lock.yaml
git commit -m "$(cat <<'EOF'
feat(web): /browse 页——el-tree 懒加载 + Shiki 语法高亮 + CSS 行号 gutter + #L 行定位滚动 + 项目徽标

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 10: web /history 页（过滤分页 + side-by-side diff + 截断 + syncing 轮询）

**Files:**
- Create: `apps/web/src/components/DiffViewer.vue`、`apps/web/src/views/HistoryView.vue`
- Modify: `apps/web/src/router.ts`（追加路由）

**Interfaces:**
- Consumes: T6/T7 REST（`/projects/:id/commits`、`/commits/:rev/diff`、`/compare`）
- Produces: `<DiffViewer :files="DiffFileDto[]" />` 组件（分文件折叠、side-by-side、单文件 >2000 行截断 + "展开全部"）；路由 `/history/:productSlug/:projectSlug`

- [x] **Step 1: 实现 DiffViewer.vue**

`apps/web/src/components/DiffViewer.vue`：

```vue
<template>
  <div class="diff">
    <div v-for="(f, fi) in files" :key="f.path" class="file">
      <div class="file-head" @click="toggle(fi)">
        <b>{{ collapsed.has(fi) ? '▸' : '▾' }} {{ f.path }}</b>
        <span class="add">+{{ f.additions }}</span>
        <span class="del">-{{ f.deletions }}</span>
        <span class="loc">（{{ rowCount(f) }} 行）</span>
      </div>
      <template v-if="!collapsed.has(fi)">
        <div v-for="(h, hi) in f.hunks" :key="hi" class="hunk">
          <div class="hunk-head">@@ -{{ h.oldStart }},{{ h.oldLines }} +{{ h.newStart }},{{ h.newLines }} @@</div>
          <div class="grid">
            <div v-for="(row, ri) in visibleRows(f, hi)" :key="ri" class="row">
              <span class="ln" :class="{ del: row.del, add: row.add }">{{ row.lnDel ?? '' }}</span>
              <pre class="cell" :class="{ del: row.del, add: row.add }">{{ row.del ?? '' }}</pre>
              <span class="ln" :class="{ add: row.add }">{{ row.lnAdd ?? '' }}</span>
              <pre class="cell" :class="{ add: row.add }">{{ row.add ?? row.ctx ?? '' }}</pre>
            </div>
          </div>
        </div>
        <el-alert v-if="isTruncated(f)" :closable="false" type="info"
          :title="`该文件共 ${rowCount(f)} 行，已截断显示前 ${TRUNCATE} 行`">
          <el-button size="small" @click="expandAll(fi)">展开全部</el-button>
        </el-alert>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import type { DiffFileDto, DiffHunkDto } from '../api';

const props = defineProps<{ files: DiffFileDto[] }>();
const TRUNCATE = 2000;   // design doc 第 5 节：单文件 >2000 行截断 + 展开

const collapsed = ref<Set<number>>(new Set());
const expandedAll = ref<Set<number>>(new Set());

// 默认仅展开第一个文件，其余折叠（大 diff 分文件折叠，design doc 第 7 节）
watch(() => props.files, (fs) => {
  collapsed.value = new Set(fs.map((_, i) => i).slice(1));
  expandedAll.value = new Set();
}, { immediate: true });

interface Row { del?: string; add?: string; ctx?: string; lnDel?: number; lnAdd?: number }

/** side-by-side 配对：hunk 内连续 - 块与 + 块按行号对齐成行，余量单边呈现 */
function rowsOf(h: DiffHunkDto): Row[] {
  const rows: Row[] = [];
  let i = 0;
  let oldNo = h.oldStart;
  let newNo = h.newStart;
  while (i < h.lines.length) {
    const l = h.lines[i];
    if (l.t === ' ') { rows.push({ ctx: l.s, lnDel: oldNo++, lnAdd: newNo++ }); i++; continue; }
    const dels: string[] = []; const adds: string[] = [];
    while (h.lines[i]?.t === '-') { dels.push(h.lines[i].s); oldNo++; i++; }
    while (h.lines[i]?.t === '+') { adds.push(h.lines[i].s); newNo++; i++; }
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) rows.push({ del: dels[k], add: adds[k], lnDel: dels[k] !== undefined ? oldNo - dels.length + k : undefined, lnAdd: adds[k] !== undefined ? newNo - adds.length + k : undefined });
  }
  return rows;
}

function allRows(f: DiffFileDto): Row[] {
  const out: Row[] = [];
  for (const h of f.hunks) {
    out.push({ ctx: `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@` });
    out.push(...rowsOf(h));
  }
  return out;
}

function rowCount(f: DiffFileDto): number {
  return allRows(f).length;
}

function visibleRows(f: DiffFileDto, _hi: number): Row[] {
  const rows = allRows(f);
  return expandedAll.value.has(filesIndex(f)) ? rows : rows.slice(0, TRUNCATE);
}

function filesIndex(f: DiffFileDto): number {
  return props.files.indexOf(f);
}

function isTruncated(f: DiffFileDto): boolean {
  return rowCount(f) > TRUNCATE && !expandedAll.value.has(filesIndex(f));
}

function toggle(i: number): void {
  const next = new Set(collapsed.value);
  if (next.has(i)) next.delete(i); else next.add(i);
  collapsed.value = next;
}

function expandAll(i: number): void {
  const next = new Set(expandedAll.value);
  next.add(i);
  expandedAll.value = next;
}
</script>

<style scoped>
.file { border: 1px solid #eee; border-radius: 4px; margin-bottom: 10px; overflow: hidden; }
.file-head { padding: 6px 10px; background: #f7f8fa; cursor: pointer; display: flex; gap: 10px; }
.add { color: #1a7f37; }
.del { color: #cf222e; }
.loc { color: #999; font-size: 12px; }
.hunk-head { padding: 2px 10px; background: #f0f6fc; color: #57606a; font-size: 12px; }
.grid { overflow-x: auto; }
.row { display: grid; grid-template-columns: 48px 1fr 48px 1fr; }
.ln { text-align: right; padding: 0 6px; color: #aaa; font-size: 12px; background: #fafbfc; user-select: none; }
.cell { margin: 0; padding: 0 8px; font-family: Menlo, Consolas, monospace; font-size: 12px; white-space: pre-wrap; word-break: break-all; }
.cell.del { background: #ffebe9; }
.cell.add { background: #e6ffec; }
</style>
```

- [x] **Step 2: 路由追加**

`apps/web/src/router.ts` routes 追加：

```ts
{ path: '/history/:productSlug/:projectSlug', component: () => import('./views/HistoryView.vue') },
```

- [x] **Step 3: 实现 HistoryView.vue**

`apps/web/src/views/HistoryView.vue`：

```vue
<template>
  <div>
    <div class="head">
      <h2 style="margin: 0">提交历史</h2>
      <template v-if="project">
        <el-tag>{{ project.productSlug }} / {{ project.slug }}</el-tag>
        <StatusBadge :status="project.status" />
      </template>
    </div>

    <el-alert v-if="data?.asOf" type="info" :closable="false" show-icon
      :title="`数据截止于 ${new Date(data.asOf).toLocaleString()}`" />
    <el-alert v-if="data?.syncing" type="warning" :closable="false" show-icon
      title="缓存滞后于 SVN HEAD，正在回源同步（每 5 秒自动刷新）…" style="margin-top: 6px" />

    <div class="filters">
      <el-input v-model="author" placeholder="作者" style="width: 140px" clearable @keyup.enter="reload" />
      <el-date-picker v-model="range" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开始" end-placeholder="结束" />
      <el-input v-model="kw" placeholder="提交说明关键字" style="width: 220px" clearable @keyup.enter="reload" />
      <el-button type="primary" @click="reload">查询</el-button>
      <span style="flex: 1" />
      <span class="loc">对比：</span>
      <el-input-number v-model="cmpFrom" :min="1" controls-position="right" />
      <span class="loc">→</span>
      <el-input-number v-model="cmpTo" :min="1" controls-position="right" />
      <el-button @click="doCompare">对比</el-button>
    </div>

    <el-table v-loading="loading" :data="data?.items ?? []" style="margin-top: 10px">
      <el-table-column prop="revision" label="Revision" width="100" />
      <el-table-column prop="author" label="作者" width="160" />
      <el-table-column label="时间" width="180">
        <template #default="{ row }">{{ new Date(row.date).toLocaleString() }}</template>
      </el-table-column>
      <el-table-column prop="message" label="说明" show-overflow-tooltip />
      <el-table-column prop="changedCount" label="改动文件数" width="110" />
      <el-table-column label="操作" width="120">
        <template #default="{ row }">
          <el-button link type="primary" @click="toggleDiff(row.revision)">
            {{ expandedRev === row.revision ? '收起 diff' : '查看 diff' }}
          </el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-pagination v-model:current-page="page" :page-size="pageSize" :total="data?.total ?? 0"
      layout="prev, pager, next, total" style="margin-top: 10px" @current-change="load" />

    <div v-if="expandedRev" style="margin-top: 12px">
      <el-alert v-if="diffErr" type="error" :title="`${diffErr}（可点'查看 diff'重试）`" :closable="false" show-icon />
      <el-skeleton v-else-if="diffLoading" :rows="4" animated />
      <DiffViewer v-else :files="diffFiles" />
    </div>

    <div v-if="compareFiles" style="margin-top: 12px">
      <h3>r{{ cmpFrom }} → r{{ cmpTo }} 对比</h3>
      <el-alert v-if="cmpErr" type="error" :title="cmpErr" :closable="false" show-icon />
      <DiffViewer v-else :files="compareFiles" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api, type CommitsPage, type DiffFileDto, type ProjectView } from '../api';
import DiffViewer from '../components/DiffViewer.vue';
import StatusBadge from '../components/StatusBadge.vue';

const route = useRoute();
const productSlug = computed(() => String(route.params.productSlug));
const projectSlug = computed(() => String(route.params.projectSlug));
const project = ref<ProjectView | null>(null);

const author = ref('');
const range = ref<[string, string] | null>(null);
const kw = ref('');
const page = ref(1);
const pageSize = 50;
const data = ref<CommitsPage | null>(null);
const loading = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;

const expandedRev = ref<number | null>(null);
const diffCache = new Map<number, DiffFileDto[]>();
const diffFiles = ref<DiffFileDto[]>([]);
const diffLoading = ref(false);
const diffErr = ref('');

const cmpFrom = ref(1);
const cmpTo = ref(2);
const compareFiles = ref<DiffFileDto[] | null>(null);
const cmpErr = ref('');

onMounted(async () => {
  const list: ProjectView[] = (await api.get('/projects')).data;
  project.value = list.find((p) => p.productSlug === productSlug.value && p.slug === projectSlug.value) ?? null;
  await load();
});

onBeforeUnmount(stopPolling);

watch(() => route.fullPath, async () => {
  const list: ProjectView[] = (await api.get('/projects')).data;
  project.value = list.find((p) => p.productSlug === productSlug.value && p.slug === projectSlug.value) ?? null;
  page.value = 1;
  await load();
});

function stopPolling(): void {
  if (timer) { clearInterval(timer); timer = null; }
}

async function load(): Promise<void> {
  if (!project.value) return;
  loading.value = true;
  try {
    const params: Record<string, unknown> = { page: page.value, pageSize };
    if (author.value) params.author = author.value;
    if (range.value) { params.from = range.value[0]; params.to = range.value[1]; }
    if (kw.value) params.q = kw.value;
    data.value = (await api.get<CommitsPage>(`/projects/${project.value.id}/commits`, { params })).data;
    stopPolling();
    if (data.value.syncing) timer = setInterval(() => void load(), 5000);   // syncing 轮询（design doc 第 5 节）
  } finally {
    loading.value = false;
  }
}

function reload(): void {
  page.value = 1;
  void load();
}

async function toggleDiff(rev: number): Promise<void> {
  diffErr.value = '';
  if (expandedRev.value === rev) { expandedRev.value = null; return; }
  expandedRev.value = rev;
  if (diffCache.has(rev)) { diffFiles.value = diffCache.get(rev)!; return; }
  diffLoading.value = true;
  try {
    const r = await api.get<DiffFileDto[]>(`/projects/${project.value!.id}/commits/${rev}/diff`);
    diffCache.set(rev, r.data);
    diffFiles.value = r.data;
  } catch (e) {
    diffErr.value = (e as { response?: { data?: { reason?: string } } }).response?.data?.reason ?? 'diff 加载失败';
  } finally {
    diffLoading.value = false;
  }
}

async function doCompare(): Promise<void> {
  cmpErr.value = '';
  compareFiles.value = null;
  try {
    const r = await api.get<DiffFileDto[]>(`/projects/${project.value!.id}/compare`, { params: { from: cmpFrom.value, to: cmpTo.value } });
    compareFiles.value = r.data;
  } catch (e) {
    cmpErr.value = (e as { response?: { data?: { reason?: string } } }).response?.data?.reason ?? '对比失败（from 必须小于 to）';
  }
}
</script>

<style scoped>
.head { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; }
.filters { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 10px; }
.loc { color: #888; font-size: 12px; }
</style>
```

- [x] **Step 4: 构建验证**

Run: `pnpm --filter @kb/web build`
Expected: build 成功

- [x] **Step 5: dev 冒烟（手测，接 Task 9 环境；当前 fgv100 last_synced_rev=4156 < HEAD=4160，syncing 必然出现）**

1. 访问 `/history/surveillance/fgv100` → 76 条、asOf 提示条、syncing 黄条 + 5 秒轮询（Network 面板可见周期请求）；
2. author 过滤 `wangwenrong260601` → 只剩该作者；关键字过滤 → 生效；翻页 → 生效；
3. 任一行"查看 diff" → side-by-side 渲染、+/- 高亮、第二个文件默认折叠；点击文件头展开/收起；
4. 对比 `4155 → 4156` → 累积 diff；`4156 → 4155` → 400 错误提示。

- [x] **Step 6: Commit**

```bash
git add apps/web/src/components/DiffViewer.vue apps/web/src/views/HistoryView.vue apps/web/src/router.ts
git commit -m "$(cat <<'EOF'
feat(web): /history 页——过滤分页列表 + side-by-side diff（分文件折叠/2000 行截断展开）+ asOf 提示与 syncing 轮询

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 11: 全链路 E2E、中文全文效果评估与文档收尾

**Files:**
- Create: `docs/kb-platform/e2e-search-browse.md`（E2E 记录）、`docs/kb-platform/user-guide-search-browse.md`（用户使用指南）
- Modify: `openspec/changes/web-code-search-browse/tasks.md`（全部勾选，与上表映射一致）

**Interfaces:**
- Consumes: T4–T10 全部交付物；dev api :3100 与 web :5173；FGV100 真实项目（DB id=3）
- Produces: E2E 证据文档（含中文全文检索效果结论与降级记录）、用户指南、tasks.md 全勾

- [x] **Step 1: 启动全栈 dev 环境**

```bash
docker compose -f ops/docker-compose.yml up -d postgres redis   # 已在跑则幂等
pnpm dev:api    # :3100（读 .env 的 KB_API_PORT=3100）
pnpm dev:web    # :5173
```
Expected: api 日志 `[api] 已启动 http://127.0.0.1:3100`；web `Local: http://127.0.0.1:5173/`

- [x] **Step 2: 执行 E2E 手测并即时记录**（每步的命令/结果/截图说明都写进 `docs/kb-platform/e2e-search-browse.md`，登录 `admin / kb_admin_dev_2026`）

1. **未登录 401**：直接访问 `http://127.0.0.1:5173/search` → 跳登录页（路由守卫）；`curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3100/projects/3/search?q=x` → `401`。
2. **符号检索→定位链接→浏览**：`/search` 选 `surveillance / fgv100` 搜 `picStore_DISK` → 命中 `libStore/StorePicMgr.c:513`；点击 → `/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513`，C 高亮、滚动到 513 行。
3. **调用链**：结果行"调用者"→ `picStoreFromFile`（StorePicMgr.c:583）；点击跳转。
4. **中文全文检索效果评估（tasks.md 4.2）**：全文 tab 依次测并记录——
   - `移动窗口` → 命中（docstring 整段，预期 3 条量级）；
   - `抓图` → 0 条（符号/注释无此整段）——结论：中文按标点切段、无分词，跨标点/子串不命中；
   - `snapshot` → 命中符号 docstring/signature。
   记录为已知限制："全文检索对中文=标点切段整段匹配；符号检索/路径定位不受影响；如需更强中文检索，后续评估 trigram tokenizer（openspec design.md 风险项）"。
5. **目录树浏览**：`/browse` 左树根层懒加载（Network 面板确认逐层 `/tree?path=`），展开 `libStore`，打开文件；隐藏目录（.svn/.codegraph）不出现。
6. **历史列表**：`/history/surveillance/fgv100` → 76 条、"数据截止于…"asOf 提示、**syncing 黄条出现**（HEAD=4160 > 缓存 4156，真实触发回源）且 5s 轮询；若干分钟后（worker 补齐 commits）轮询自动消失——记录时间点。
7. **历史过滤分页**：author=`wangwenrong260601`、时间段、关键字各测一次；翻页。
8. **单提交 diff**：任一行"查看 diff"→ side-by-side、+/- 高亮、第二文件默认折叠、点击展开；重开同 rev → 秒出（LRU 命中）。
9. **两版本对比**：`4155 → 4156` 正常；`4156 → 4155` → 错误提示（400）。
10. **路径穿越 403（tasks.md 4.3）**：
    ```bash
    CJ=$(mktemp); curl -s -c $CJ -X POST http://127.0.0.1:3100/auth/login -H 'Content-Type: application/json' -d '{"username":"admin","password":"kb_admin_dev_2026"}' > /dev/null
    curl -s -b $CJ -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:3100/projects/3/file?path=../../.env'                       # 403
    curl -s -b $CJ -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:3100/projects/3/file?path=%2Fetc%2Fpasswd'                  # 403
    curl -s -b $CJ 'http://127.0.0.1:3100/projects/3/file?path=libStore/StorePicMgr.c' | head -c 80; echo                        # 200 内容
    rm -f $CJ
    ```
11. **svn 不可达降级（tasks.md 4.2 后半）**：用管理端建临时项目 `surveillance / kb-down`，svnUrl=`https://127.0.0.1:1/svn/nope`（建后即触发同步失败不影响本测），再手工种缓存并访问：
    ```bash
    PGPASSWORD=kb_dev_password psql -h 127.0.0.1 -p 5433 -U kb -d kb -c \
      "INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files) \
       SELECT id, 100, 'e2e', now(), '降级测试缓存提交', '[\"x.c\"]'::jsonb FROM projects WHERE slug='kb-down';"
    ```
    打开 `/history/surveillance/kb-down` → 列表显示该缓存记录 + 数据截止提示、无 syncing；"查看 diff" → 503 友好错误与重试入口。测完清理：
    ```bash
    PGPASSWORD=kb_dev_password psql -h 127.0.0.1 -p 5433 -U kb -d kb -c \
      "DELETE FROM commits WHERE project_id IN (SELECT id FROM projects WHERE slug='kb-down');
       DELETE FROM sync_events WHERE project_id IN (SELECT id FROM projects WHERE slug='kb-down');
       DELETE FROM projects WHERE slug='kb-down';"
    ```

- [x] **Step 3: 单测/集成全量回归**

```bash
pnpm test:unit
KB_IT=1 pnpm test:int
pnpm -r build
```
Expected: 全绿（基座既有用例 + 本 change 新增单测/集成）。

- [x] **Step 4: 写用户使用指南（tasks.md 4.4）**

`docs/kb-platform/user-guide-search-browse.md`：面向登录用户的操作指南——如何检索（符号/全文/调用链三种玩法与 limit/过滤说明）、如何浏览（目录树、行号定位、`/browse/.../#L` 链接格式说明与分享方法、1MB/二进制限制）、如何看历史（过滤分页、diff 阅读、对比、asOf"数据截止"与 syncing 回源含义、svn 不可达时的降级表现）。全部中文，段落式而非截图画廊。

- [x] **Step 5: E2E 文档定稿并提交**

`docs/kb-platform/e2e-search-browse.md` 结构（对齐既有 `e2e-fgv100.md` 风格）：环境快照 → 上述 11 步的命令/期望/实测结果 → 中文全文检索效果结论（含第 4 步数据）→ 降级与安全（401/403/503）实测记录 → 结论与已知限制。写成后提交：

```bash
git add docs/kb-platform/e2e-search-browse.md docs/kb-platform/user-guide-search-browse.md
git commit -m "$(cat <<'EOF'
docs(e2e): 检索/浏览/历史全链路 FGV100 实测记录（含中文全文效果结论与降级安全证据）+ 用户使用指南

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

- [x] **Step 6: 对照 tasks.md 全量勾选并提交**

按本计划头部映射表勾选 `openspec/changes/web-code-search-browse/tasks.md` 全部 14 项（`- [ ]` → `- [x]`），核对每项都有对应交付与验证证据：

```bash
grep -c '\- \[ \]' openspec/changes/web-code-search-browse/tasks.md   # 预期 0
git add openspec/changes/web-code-search-browse/tasks.md
git commit -m "$(cat <<'EOF'
chore: 勾选 web-code-search-browse tasks.md 全部任务（14/14，与实施计划 T1-T11 对齐）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

## 回滚方案

- 本 change 全部工作在 `main` 的线性提交区间内（Task 1 的合并提交除外）。功能回滚：`git revert <本 change 起始提交>^..<T11 末次提交>`；新增的 `apps/api/src/{search,browse,history,common}`、`packages/shared/src/linkify.ts`、`packages/codegraph-client/src/query-client.ts`、web 三页与组件整体消失，即回到 change 2 交付状态。
- 对既有文件仅有 5 处白名单追加（见全局约束），revert 自动还原；不改 commits 表结构、不加迁移文件、不改 svn-client/codegraph-client 既有类。
- Task 1 的合并提交**不回滚**（平台基座归属 change 1/2）；若必须整体回到 base-ref，用 `git reset --hard 3dca763` 前先与用户确认（会丢掉基座合入）。

## 计划自检记录（写计划时已核对）

- **Spec 覆盖**：code-search 三场景（按项目符号检索=T4、调用链=T4/T8、全文=T4/T8/T11）、定位链接=T2/T4/T8、code-browse 三场景（浏览高亮+行定位=T5/T9、防穿越=T5、二进制/大文件=T5/T9）、svn-history-view 五场景（过滤列表=T6/T10、回源=T6/T10、单提交 diff=T7/T10、两版本对比=T7/T10、不可达降级=T6/T7/T10/T11）均有对应任务与测试。
- **tasks.md 14 项**全部映射到 T1–T11（见映射表），勾选时点明确。
- **类型一致性**：`SearchHitDto{ name, kind, path, line, url }` 贯穿 T4 契约、T8 HitItem；`DiffFile/DiffHunk/DiffLine` 命名在 T7（api）与 T8 `DiffFileDto/DiffHunkDto/DiffLineDto`（web 视图层，语义同构）；`getProjectRow/workdirOf` 由 T4 定义、T5/T6/T7 消费；`LruTtlCache` 由 T6 定义、T6（HEAD）/T7（diff）两处消费；`buildBrowseUrl` 由 T2 定义、T4/T8 消费。
- **实测基线**：前置事实 4/5/6/7 的命令输出为 2026-09-17 本机实测；若执行时 FGV100 HEAD 已被 worker 同步追平（syncing 不触发），集成测试中的滞后场景不依赖它（用 svnadmin 临时仓库构造），仅 E2E 第 6 步的展示效果会变化，据实记录即可。

## 执行记录（T1–T11 全部完成后回填）

- **T1–T7**（后端 + 基座收口）：由前序会话执行并提交，本轮回归验证通过——`pnpm -r build` 通过、
  单测 96/96、集成 56/56（含 browse/search/history-commits/history-diff/sync-trigger）。
- **T8–T10**（web 三页）：由前序会话执行并提交。三个「dev 冒烟（手测）」步骤**以 API 等价证据 +
  构建产物 + SPA 三路由 200 替代**（经用户确认，沿用本仓 `e2e-fgv100.md` 既有 E2E 标准：
  「REST API 驱动 + DB/日志/文件系统证据，浏览器 UI 为同一 REST 的前端呈现，build 已验证」）。
  浏览器交互/渲染未机器验证，已在 `docs/kb-platform/e2e-search-browse.md` 的「已知限制」显式列出。
- **T11**：全链路 E2E 实测完成，产物见 `docs/kb-platform/e2e-search-browse.md`（含中文全文检索结论的
  更正）与 `docs/kb-platform/user-guide-search-browse.md`。
- **T11 期间发现并修复的两个缺陷**（原计划未预见，已回填 tasks.md 4.5 / 4.6）：
  1. 集成套件文件级并行共用 `kb_test` 互删夹具 → `test:int` 加 `--no-file-parallelism`（commit 74629a3）。
  2. `/history` 的 `syncing` 恒真：head 误用 `svn info` 的仓库全局 HEAD（4160）对比路径级缓存（4156），
     而同仓库 r4157–4160 不在本分支 → head 改取 `svn log --limit 1` 的路径级最新版本（commit 5d80ba3）。
- **口径偏差**：T11 第 6 步预期的「syncing 黄条最终消失」在修复 2 之前不可能达成（判定基准错误）；
  修复后真实滞后仍会正确触发（集成用例覆盖），仅当时 FGV100 的展示效果由「恒真」变为「正确为 false」。
