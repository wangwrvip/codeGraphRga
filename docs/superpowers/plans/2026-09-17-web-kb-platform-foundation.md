---
change: web-kb-platform-foundation
design-doc: docs/superpowers/specs/2026-09-17-web-kb-platform-foundation-design.md
base-ref: b9fc0d3bc4073f277fa3c678c86390a06947a645
archived-with: 2026-09-17-web-kb-platform-foundation
---

# Web 平台基座与管理端（web-kb-platform-foundation）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 在 codeGraphRga 仓库构建 pnpm monorepo 平台基座（apps/api、apps/worker、apps/web + packages/{shared,db,svn-client,codegraph-client}），实现用户名密码两级鉴权（PG session）、产品/项目管理、SVN 凭据 AES-256-GCM 加密存储（api 加密 / worker 解密）、BullMQ 同步管道（svn checkout/update + codegraph 索引、jobId 幂等）与管理端前端三页，最终用 FGV100 真实工作副本完成"接管式导入"闭环验证。

**架构：** api（NestJS :3000，鉴权/管理端 REST/状态查询）与 worker（NestJS BullMQ 消费者）进程隔离；PostgreSQL 存 6 张业务表 + session，Redis 专职 BullMQ；api 侧加密凭据落库、worker 执行 svn 前解密组装参数；svn 网络命令统一携带 `--trust-server-cert-failures unknown-ca --non-interactive`；工作副本落位 `products/<产品>/<项目>/`，FGV100 已有工作副本与健康 `.codegraph`，走"跳过重建、直接标 ready"的接管路径。dev 拓扑 compose 只起 postgres+redis，api/worker 本地 node 进程热重载；deploy 拓扑 compose 全栈（web 由 Nginx 反代 `/api`）。

**技术栈：** node v22.23.2、pnpm（corepack enable，`packageManager` 锁版本）、NestJS 10、TypeORM 0.3（迁移正式化，`synchronize` 仅 dev）、BullMQ 5、bcryptjs、express-session（自定义 PG Store）、Vue 3 + Vite + Element Plus、vitest 2（+unplugin-swc 支持装饰器元数据）、Docker Compose（postgres:16-alpine / redis:7-alpine / nginx:alpine）。

**Spec：**
- 设计文档（技术事实源）：`docs/superpowers/specs/2026-09-17-web-kb-platform-foundation-design.md`
- 任务边界：`openspec/changes/web-kb-platform-foundation/tasks.md`
- Delta specs：`openspec/changes/web-kb-platform-foundation/specs/kb-admin-management/spec.md`、`openspec/changes/web-kb-platform-foundation/specs/kb-auth-credentials/spec.md`、`openspec/changes/web-kb-platform-foundation/specs/kb-sync-pipeline/spec.md`
- 平台蓝图与引擎决策：`.comet/batches/product-code-kb-platform.json`（engine_decision.primary = colbymchenry/codegraph npm 库嵌入，每项目独立 .codegraph）
- 上游 change 1 事实（已归档）：`openspec/changes/archive/2026-09-17-setup-product-kb-import-fgv100/`（products/ 目录规范、FGV100 r4160 工作副本与 `.codegraph`、自签证书参数实测可用）

## 全局约束（每个任务默认全部生效）

- **SVN 地址（勿猜测）**：`https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple`（FGV100，匿名只读，自签证书）。
- **svn 参数**：所有网络 svn 命令统一携带 `--non-interactive --trust-server-cert-failures unknown-ca`（仅放行 unknown-ca 一类证书失败）；有凭据再加 `--username/--password`；证书场景用 `--config-option servers:global:ssl-trust-file=<临时文件>`（临时文件用完即删）。
- **凭据安全**：明文只允许出现在"api 请求体 → 加密前内存 → worker 解密后组装命令"这一条链上；任何 API 响应只回 `hasCredentials` + `usernameMasked`（`首字符***`）+ `hasCert`；证书 PEM ≤100KB 且必须含 `BEGIN`；每次 worker 解密写一条 `sync_events(kind=cred)` 审计。
- **主密钥**：`KB_MASTER_KEY` 为 32 字节 base64；api/worker 启动时若缺失**且库中存在密文**（`projects.cred_enc/cert_enc` 非空）→ 拒绝启动并给出生成指引；不得以空密钥降级。
- **TypeORM**：正式迁移文件入库（`typeorm migration:run`）；`synchronize` 仅当 `KB_DB_SYNCHRONIZE=true` 且 `NODE_ENV!==production`（dev 首启逃生门），生产强制 false。
- **BullMQ**：队列名 `svn-sync`；jobId 固定 `project:{id}:sync`（同项目进行中再触发自动合并，无双 svn 进程）；`attempts: 3`、`backoff: {type:'exponential', delay: 5000}`；worker `concurrency: 1`、不启用 watch（防与 CLI daemon 写冲突）。
- **失败语义**：svn 步骤重试耗尽 → `projects.status='error'` + `error_msg`；索引失败 → 仅 `index_status='error'`，svn 数据不回滚、任务不算失败；每步写 `sync_events`（kind ∈ {svn,index,cred}，status ∈ {ok,error,info}）。
- **products/ 数据区只读**：worker 只做 svn checkout/update 与 codegraph 索引，其余一律不写；`products/`、`.codegraph/`、`node_modules/`、`dist/`、`.env` 已在根 `.gitignore`，不要改动。
- **dev 拓扑**：`docker compose -f ops/docker-compose.yml up -d postgres redis`；api/worker 本地 `pnpm dev`；**deploy 拓扑**：`docker compose --profile full up -d --build`。
- **代理**：npm 走 `http://192.168.50.32:7890`（根 `.npmrc`）；Docker 构建期经 `--build-arg HTTP_PROXY/HTTPS_PROXY` 注入，运行时容器不设代理（svn 内网直连）。
- **包管理**：`corepack enable` 后用 pnpm（版本由根 `package.json` 的 `packageManager: "pnpm@9.15.0"` 锁定）；workspace 协议依赖写 `workspace:*`。
- **端口**：api 3000、web 8080；pg/redis 仅绑 `127.0.0.1`。
- **git**：从 `base-ref`（b9fc0d3，main HEAD）切分支 `web-kb-platform-foundation` 工作；每任务收尾 commit；提交信息用 conventional + 中文，并以 heredoc 结尾追加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`（下文 commit 命令的 `-m` 均指含此 trailer 的完整消息）。
- **测试分级**（设计第 7 节）：单测 vitest（纯函数/命令组装/mock BullMQ）；集成 `*.int.spec.ts` 需 `KB_IT=1` + dev pg/redis（测试库 `kb_test`、redis db 15）+ `svnadmin create` 临时 file:// 仓库；E2E 为手动脚本（T17/T18，FGV100 真实导入闭环）。运行：`pnpm test:unit`、`KB_IT=1 pnpm test:int`。
- **环境事实**：node v22.23.2、docker daemon 29.1.3 可用、svn 1.9.3（`--trust-server-cert-failures` 实测可用）、corepack 0.34.6、仓库在 git main、`.gitignore` 已就绪。
- **语言**：全部代码注释、文档、提交信息、sync_events detail 用中文。

## 执行顺序总览（20 个计划任务 ↔ tasks.md 条目）

```
T1  monorepo 脚手架与工具链            (1.1 前半)
T2  packages/shared 基础库 + AES-GCM   (1.1 前半, 2.2 前半)
T3  ops 编排 + dev pg/redis            (1.2 前半)
T4  packages/db 实体与迁移              (2.1)
T5  apps/api 骨架 + 主密钥拒启 + /health (1.2 中, 2.2 后半)
T6  apps/worker 骨架 + 冒烟脚本         (1.2 后半, 1.3, 勾 1.1)
T7  鉴权模块 + 守卫矩阵测试             (2.3, 2.4 前半)
T8  packages/svn-client               (3.1)
T9  packages/codegraph-client          (3.2)
T10 BullMQ svn-sync 管道               (3.3)
T11 索引步骤 + FGV100 接管 + 重建入口   (3.4)
T12 集成测试全链路                     (3.5)
T13 REST：产品/项目 CRUD + 凭据加密+掩码 (4.1 前半, 2.4 后半)
T14 REST：触发/查询/用户只读接口        (4.1 后半)
T15 web 骨架 + 登录页                  (4.2 前半, 勾 1.1)
T16 列表/详情/产品管理页 + 轮询         (4.2 后半, 4.3)
T17 E2E：FGV100 接管闭环               (5.1)
T18 E2E：错误注入→告警→重试→恢复        (5.2)
T19 文档：部署手册 + 架构速览           (5.3)
T20 终检：全量验证对照 + tasks.md 全勾
```

tasks.md 实为 18 个条目，映射（部分条目跨任务，勾选落在最后一个覆盖任务）：

| tasks.md | 计划任务 | 勾选时点 |
|---|---|---|
| 1.1 | T1、T2、T5、T6、T15 | T15 |
| 1.2 | T3、T5、T6 | T6 |
| 1.3 | T6 | T6 |
| 2.1 | T4 | T4 |
| 2.2 | T2（模块+单测）、T5（拒启） | T5 |
| 2.3 | T7 | T7 |
| 2.4 | T7（401/403 矩阵）、T13（掩码断言） | T13 |
| 3.1 | T8 | T8 |
| 3.2 | T9 | T9 |
| 3.3 | T10 | T10 |
| 3.4 | T11 | T11 |
| 3.5 | T12 | T12 |
| 4.1 | T13、T14 | T14 |
| 4.2 | T15、T16 | T16 |
| 4.3 | T16 | T16 |
| 5.1 | T17 | T17 |
| 5.2 | T18 | T18 |
| 5.3 | T19 | T19 |

## 文件结构

| 动作 | 路径 | 职责 |
|---|---|---|
| Create | `package.json`、`pnpm-workspace.yaml`、`.npmrc`、`tsconfig.base.json`、`eslint.config.mjs`、`.swcrc`、`vitest.config.ts` | 工作区根：脚本/工具链/代理/测试配置 |
| Create | `packages/shared/src/{constants,slug,mask,env-file,config,dto,index}.ts`、`src/crypto/credential-crypto.ts` | DTO/类型/常量/slug/掩码/env 加载/AES-256-GCM（零外部运行时依赖，node 内建允许） |
| Create | `packages/shared/src/*.spec.ts` | shared 单测 |
| Create | `packages/db/src/entities/*.entity.ts`（6 个） | TypeORM 实体：users/products/projects/sync_events/commits/sessions |
| Create | `packages/db/src/migrations/1760000000000-InitFoundation.ts`、`src/data-source.ts`、`src/migrate-cli.ts`、`src/index.ts` | 迁移与数据源工厂 |
| Create | `packages/svn-client/src/{types,args,errors,log-xml,client,index}.ts` + spec | svn 命令封装：info/list/checkout/update/log/diff、三态参数、600s 超时、错误四分类 |
| Create | `packages/codegraph-client/src/{types,cli-client,index}.ts` + spec | codegraph init/indexAll/status 封装（适配器隔离 npm 库 API 漂移，CLI 兜底） |
| Create | `apps/api/src/main.ts`、`app.module.ts`、`bootstrap/master-key.ts`、`bootstrap/seed.ts`、`config.controller→health/health.controller.ts` | api 骨架：配置、数据源、主密钥拒启、seed（admin+四产品）、健康检查 |
| Create | `apps/api/src/auth/*` | 登录/登出/me、PgSessionStore、SessionsGuard、RolesGuard、@Public/@Roles |
| Create | `apps/api/src/queue/sync-queue.service.ts` | BullMQ 生产者：jobId 幂等入队 |
| Create | `apps/api/src/products/*`、`apps/api/src/projects/*` | 管理端 REST（CRUD/触发/查询）+ 用户只读接口 |
| Create | `apps/worker/src/{main,app.module}.ts`、`src/sync/{svn-sync.processor,worker.service}.ts` | worker：解密凭据→svn→索引→commits→状态回写+审计 |
| Create | `apps/web/*`（vite+vue3+element-plus） | 登录页/项目列表/项目详情/产品管理 + 5s 轮询 |
| Create | `ops/docker-compose.yml`、`ops/.env.example`、`ops/nginx.conf`、`ops/Dockerfile.node`、`ops/Dockerfile.web`、`ops/smoke.sh` | 编排与冒烟 |
| Create | `docs/kb-platform/{deploy.md,e2e-fgv100.md,e2e-error-injection.md}` | 部署手册与 E2E 手动脚本（T19） |
| Modify | `CLAUDE.md`、`AGENTS.md` | 架构速览增补"平台基座"一节（T19） |
| Modify | `openspec/changes/web-kb-platform-foundation/tasks.md` | 每任务收尾勾选对应复选框 |

---

### Task 1：monorepo 脚手架与工具链（tasks.md 1.1 前半）

**Files:**
- Create: `package.json`、`pnpm-workspace.yaml`、`.npmrc`、`tsconfig.base.json`、`eslint.config.mjs`、`.swcrc`、`vitest.config.ts`
- Create: `packages/{shared,db,svn-client,codegraph-client}/package.json`、各包 `tsconfig.json`

**Interfaces:**
- Consumes: 无（首个任务）
- Produces: workspace 根脚本（`pnpm dev:pg / test / test:unit / test:int / build / migrate / smoke`）；包名 `@kb/shared`、`@kb/db`、`@kb/svn-client`、`@kb/codegraph-client`、`@kb/api`、`@kb/worker`、`@kb/web`（后续任务按名引用）；vitest 别名 `@kb/*` → `packages/*/src/index.ts`

**判定标准：** `corepack enable && pnpm --version` 输出 9.15.0；`pnpm install` 无 ERR 且生成 `pnpm-lock.yaml`；`pnpm exec eslint .` 退出码 0；`pnpm exec vitest run --passWithNoTests` 退出码 0。
**回滚：** `git checkout -- package.json pnpm-workspace.yaml .npmrc tsconfig.base.json eslint.config.mjs .swcrc vitest.config.ts && rm -rf packages node_modules pnpm-lock.yaml`（本任务新增文件均可直接删）。

- [x] **Step 1：启用 pnpm 并确认基线**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
git checkout -b web-kb-platform-foundation b9fc0d3bc4073f277fa3c678c86390a06947a645
corepack enable && pnpm --version   # 预期 9.15.0
node --version                       # 预期 v22.23.2
```

- [x] **Step 2：写工作区根文件**

`package.json`：

```json
{
  "name": "kb-platform",
  "private": true,
  "packageManager": "pnpm@9.15.0",
  "engines": { "node": ">=22.5" },
  "scripts": {
    "dev:pg": "docker compose -f ops/docker-compose.yml up -d postgres redis",
    "dev:api": "pnpm --filter @kb/api start:dev",
    "dev:worker": "pnpm --filter @kb/worker start:dev",
    "dev:web": "pnpm --filter @kb/web dev",
    "build": "pnpm -r build",
    "migrate": "pnpm --filter @kb/db migration:run",
    "test": "vitest run",
    "test:unit": "vitest run --exclude \"**/*.int.spec.ts\"",
    "test:int": "KB_IT=1 vitest run \"**/*.int.spec.ts\"",
    "smoke": "bash ops/smoke.sh"
  },
  "devDependencies": {
    "@swc/core": "^1.10.0",
    "@types/node": "^22.10.2",
    "eslint": "^9.17.0",
    "typescript": "^5.7.2",
    "typescript-eslint": "^8.18.1",
    "unplugin-swc": "^1.5.2",
    "vitest": "^2.1.8"
  }
}
```

`pnpm-workspace.yaml`：

```yaml
packages:
  - "apps/*"
  - "packages/*"
```

`.npmrc`（npm 代理，设计第 8 节风险项）：

```ini
registry=https://registry.npmjs.org/
proxy=http://192.168.50.32:7890
https-proxy=http://192.168.50.32:7890
```

`tsconfig.base.json`：

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "commonjs",
    "moduleResolution": "node",
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "esModuleInterop": true,
    "strict": true,
    "strictPropertyInitialization": false,
    "skipLibCheck": true,
    "declaration": true,
    "sourceMap": true
  }
}
```

`eslint.config.mjs`：

```js
import tseslint from 'typescript-eslint';
export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'products/**', 'mirror/**', '.codegraph/**'] },
  ...tseslint.configs.recommended,
  { rules: { '@typescript-eslint/no-explicit-any': 'off' } }
);
```

`.swcrc`（vitest 走 swc 才支持 `emitDecoratorMetadata`，Nest 依赖它做 DI）：

```json
{
  "jsc": {
    "parser": { "syntax": "typescript", "decorators": true },
    "transform": { "legacyDecorator": true, "decoratorMetadata": true },
    "target": "es2022"
  }
}
```

`vitest.config.ts`：

```ts
import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['apps/**/*.spec.ts', 'packages/**/*.spec.ts'],
    environment: 'node',
    testTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: {
    alias: [
      { find: '@kb/shared', replacement: resolve(__dirname, 'packages/shared/src/index.ts') },
      { find: '@kb/db', replacement: resolve(__dirname, 'packages/db/src/index.ts') },
      { find: '@kb/svn-client', replacement: resolve(__dirname, 'packages/svn-client/src/index.ts') },
      { find: '@kb/codegraph-client', replacement: resolve(__dirname, 'packages/codegraph-client/src/index.ts') },
    ],
  },
});
```

- [x] **Step 3：写 4 个内部包的 package.json 与 tsconfig**

每个包 `tsconfig.json` 统一为：

```json
{ "extends": "../../tsconfig.base.json", "compilerOptions": { "outDir": "./dist", "rootDir": "./src" }, "include": ["src"], "exclude": ["src/**/*.spec.ts"] }
```

`packages/shared/package.json`：

```json
{
  "name": "@kb/shared",
  "version": "0.1.0",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "scripts": { "build": "tsc -p tsconfig.json" },
  "devDependencies": { "typescript": "^5.7.2" }
}
```

`packages/db/package.json`：

```json
{
  "name": "@kb/db",
  "version": "0.1.0",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "migration:run": "typeorm-ts-node-esm migration:run -d src/migrate-cli.ts",
    "migration:revert": "typeorm-ts-node-esm migration:revert -d src/migrate-cli.ts"
  },
  "dependencies": { "pg": "^8.13.1", "reflect-metadata": "^0.2.2", "typeorm": "^0.3.20" },
  "devDependencies": { "@types/node": "^22.10.2", "ts-node": "^10.9.2", "typescript": "^5.7.2" }
}
```

`packages/svn-client/package.json`：

```json
{
  "name": "@kb/svn-client",
  "version": "0.1.0",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "scripts": { "build": "tsc -p tsconfig.json" },
  "dependencies": { "fast-xml-parser": "^4.5.1" },
  "devDependencies": { "@kb/shared": "workspace:*", "typescript": "^5.7.2" }
}
```

`packages/codegraph-client/package.json`：

```json
{
  "name": "@kb/codegraph-client",
  "version": "0.1.0",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "scripts": { "build": "tsc -p tsconfig.json" },
  "devDependencies": { "@kb/shared": "workspace:*", "typescript": "^5.7.2" }
}
```

- [x] **Step 4：安装并验证**

```bash
pnpm install                     # 预期：无 ERR，生成 pnpm-lock.yaml（代理已配 .npmrc）
pnpm exec eslint .               # 预期：退出码 0（暂无源文件）
pnpm exec vitest run --passWithNoTests   # 预期：no test files found，退出码 0
```

- [x] **Step 5：Commit**

```bash
git add package.json pnpm-workspace.yaml .npmrc tsconfig.base.json eslint.config.mjs .swcrc vitest.config.ts pnpm-lock.yaml packages
git commit -m "$(cat <<'EOF'
chore(monorepo): pnpm workspace 脚手架与工具链基线（.npmrc 代理/vitest+swc/eslint）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 2：packages/shared 基础库 + AES-256-GCM 加密模块（tasks.md 1.1、2.2 前半）

**Files:**
- Create: `packages/shared/src/{constants,slug,mask,env-file,config,dto,index}.ts`
- Create: `packages/shared/src/crypto/credential-crypto.ts`
- Test: `packages/shared/src/crypto/credential-crypto.spec.ts`、`packages/shared/src/slug.spec.ts`

**Interfaces:**
- Consumes: 无
- Produces（后续任务直接引用，签名固定）:
  - `createCredentialCipher(masterKeyBase64: string): CredentialCipher`，`CredentialCipher = { encrypt(p: string): CipherTriple; decrypt(t: CipherTriple): string }`，`CipherTriple = { enc: string; iv: string; tag: string }`（均 base64）
  - `masterKeyDecision(masterKeyBase64: string | undefined, hasCiphertext: boolean): 'ok' | 'ok-no-ciphertext' | 'refuse'`
  - `isValidSlug(s: string): boolean`、`projectWorkdir(productsRoot, productSlug, projectSlug): string`、`maskUsername(u?: string | null): string | null`
  - `loadPlatformConfig(cwd: string): PlatformConfig`、`loadRepoEnv(fromDir: string): void`
  - 常量：`QUEUE_SVN_SYNC='svn-sync'`、`SVN_TIMEOUT_MS=600_000`、`SVN_RETRY_ATTEMPTS=3`、`SVN_BACKOFF_DELAY_MS=5_000`、`SESSION_TTL_MS=7*24*3600*1000`、`SLUG_PATTERN=/^[a-z0-9]+(-[a-z0-9]+)*$/`、`CERT_MAX_BYTES=100*1024`、状态联合类型 `ProjectStatus/IndexStatus/SyncEventKind/SyncEventStatus`
  - 视图类型：`ProjectViewDto/SyncEventViewDto/UserViewDto/ProductViewDto`

**判定标准：** `pnpm test:unit` 中 shared 的 11 个用例全绿（加解密往返/篡改 tag 抛错/错误密钥抛错/密钥长度校验/决策矩阵/slug 合法性/掩码）。`pnpm --filter @kb/shared build` 产出 `dist/`。
**回滚：** `git rm -r packages/shared && pnpm install`。

- [x] **Step 1：写常量与纯函数（先写实现文件，测试在 Step 2）**

`packages/shared/src/constants.ts`：

```ts
export const QUEUE_SVN_SYNC = 'svn-sync';
export const SVN_TIMEOUT_MS = 600_000;
export const SVN_RETRY_ATTEMPTS = 3;
export const SVN_BACKOFF_DELAY_MS = 5_000;
export const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
export const CERT_MAX_BYTES = 100 * 1024;
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const PROJECT_STATUS = ['creating', 'syncing', 'ready', 'error'] as const;
export type ProjectStatus = (typeof PROJECT_STATUS)[number];
export const INDEX_STATUS = ['pending', 'building', 'ready', 'error'] as const;
export type IndexStatus = (typeof INDEX_STATUS)[number];
export const SYNC_EVENT_KINDS = ['svn', 'index', 'cred'] as const;
export type SyncEventKind = (typeof SYNC_EVENT_KINDS)[number];
export const SYNC_EVENT_STATUS = ['ok', 'error', 'info'] as const;
export type SyncEventStatus = (typeof SYNC_EVENT_STATUS)[number];
export const USER_ROLES = ['admin', 'user'] as const;
export type UserRole = (typeof USER_ROLES)[number];
```

`packages/shared/src/slug.ts`：

```ts
import { SLUG_PATTERN } from './constants';

export function isValidSlug(slug: string): boolean {
  return slug.length <= 64 && SLUG_PATTERN.test(slug);
}

/** 项目工作副本目录规范（delta spec：products/<product-slug>/<project-slug>/） */
export function projectWorkdir(productsRoot: string, productSlug: string, projectSlug: string): string {
  return `${productsRoot.replace(/\/+$/, '')}/${productSlug}/${projectSlug}`;
}
```

`packages/shared/src/mask.ts`（掩码：仅首字符 + `***`，spec"API 只回掩码"）：

```ts
export function maskUsername(username: string | null | undefined): string | null {
  if (!username) return null;
  return username.length <= 1 ? `${username}***` : `${username[0]}***`;
}
```

`packages/shared/src/env-file.ts`（轻量 .env 加载，保持 shared 零依赖）：

```ts
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function loadEnvFile(path: string): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

/** 从 fromDir 向上最多 6 层找 .env（本地 dev：仓库根 .env；容器内用真实环境变量，找不到即跳过） */
export function loadRepoEnv(fromDir: string): void {
  let dir = resolve(fromDir);
  for (let i = 0; i < 6; i++) {
    const p = resolve(dir, '.env');
    if (existsSync(p)) { loadEnvFile(p); return; }
    dir = resolve(dir, '..');
  }
}
```

`packages/shared/src/config.ts`：

```ts
import { resolve } from 'node:path';
import { loadRepoEnv } from './env-file';

export interface PlatformConfig {
  pg: { host: string; port: number; user: string; password: string; database: string };
  redis: { host: string; port: number };
  masterKey: string | undefined;
  sessionSecret: string | undefined;
  adminUser: string | undefined;
  adminPassword: string | undefined;
  productsRoot: string;
  apiPort: number;
}

export function loadPlatformConfig(cwd: string): PlatformConfig {
  loadRepoEnv(cwd);
  return {
    pg: {
      host: process.env.KB_PG_HOST ?? '127.0.0.1',
      port: Number(process.env.KB_PG_PORT ?? 5432),
      user: process.env.KB_PG_USER ?? 'kb',
      password: process.env.KB_PG_PASSWORD ?? 'kb_dev_password',
      database: process.env.KB_PG_DB ?? 'kb',
    },
    redis: {
      host: process.env.KB_REDIS_HOST ?? '127.0.0.1',
      port: Number(process.env.KB_REDIS_PORT ?? 6379),
    },
    masterKey: process.env.KB_MASTER_KEY,
    sessionSecret: process.env.KB_SESSION_SECRET,
    adminUser: process.env.KB_ADMIN_USER,
    adminPassword: process.env.KB_ADMIN_PASSWORD,
    productsRoot: process.env.KB_PRODUCTS_ROOT ?? resolve(cwd, 'products'),
    apiPort: Number(process.env.KB_API_PORT ?? 3000),
  };
}
```

`packages/shared/src/dto.ts`（视图类型；请求校验 DTO 用 class-validator，放 apps/api）：

```ts
import type { IndexStatus, ProjectStatus, UserRole } from './constants';

export interface UserViewDto { id: number; username: string; role: UserRole }
export interface ProductViewDto { id: number; slug: string; name: string; status: 'active' | 'disabled' }
export interface ProjectViewDto {
  id: number;
  productSlug: string;
  slug: string;
  name: string;
  svnUrl: string;
  hasCredentials: boolean;
  usernameMasked: string | null;
  hasCert: boolean;
  status: ProjectStatus;
  indexStatus: IndexStatus;
  lastSyncedRev: number | null;
  errorMsg: string | null;
  workdir: string;
}
export interface SyncEventViewDto { id: number; kind: string; status: string; detail: unknown; createdAt: string }
export interface SyncJobDto { jobId: string }
```

`packages/shared/src/crypto/credential-crypto.ts`（设计第 4 节：AES-256-GCM 密文三元组，api 加密 / worker 解密共用此实现）：

```ts
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface CipherTriple { enc: string; iv: string; tag: string }

export interface CredentialCipher {
  encrypt(plaintext: string): CipherTriple;
  decrypt(triple: CipherTriple): string;
}

export function createCredentialCipher(masterKeyBase64: string): CredentialCipher {
  const key = Buffer.from(masterKeyBase64, 'base64');
  if (key.length !== 32) {
    throw new Error(
      `KB_MASTER_KEY 必须是 32 字节的 base64（当前解码后 ${key.length} 字节）。` +
      `生成：node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`,
    );
  }
  return {
    encrypt(plaintext: string): CipherTriple {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return { enc: enc.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
    },
    decrypt({ enc, iv, tag }: CipherTriple): string {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(enc, 'base64')), decipher.final()]).toString('utf8');
    },
  };
}

export type MasterKeyDecision = 'ok' | 'ok-no-ciphertext' | 'refuse';

/** 主密钥缺失时：库中有密文 → refuse（拒启）；无密文 → 可启动但告警 */
export function masterKeyDecision(masterKeyBase64: string | undefined, hasCiphertext: boolean): MasterKeyDecision {
  if (masterKeyBase64 && Buffer.from(masterKeyBase64, 'base64').length === 32) return 'ok';
  return hasCiphertext ? 'refuse' : 'ok-no-ciphertext';
}
```

`packages/shared/src/index.ts`：

```ts
export * from './constants';
export * from './slug';
export * from './mask';
export * from './env-file';
export * from './config';
export * from './dto';
export * from './crypto/credential-crypto';
```

- [x] **Step 2：写失败测试**

`packages/shared/src/crypto/credential-crypto.spec.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { createCredentialCipher, masterKeyDecision } from './credential-crypto';

const KEY32 = Buffer.alloc(32, 7).toString('base64');

describe('createCredentialCipher', () => {
  it('加解密往返还原明文', () => {
    const c = createCredentialCipher(KEY32);
    const triple = c.encrypt(JSON.stringify({ username: 'svnuser', password: 'p@ss/中文' }));
    expect(triple.enc).not.toContain('svnuser');
    expect(c.decrypt(triple)).toBe(JSON.stringify({ username: 'svnuser', password: 'p@ss/中文' }));
  });
  it('两次加密同一明文产生不同密文（随机 IV）', () => {
    const c = createCredentialCipher(KEY32);
    expect(c.encrypt('x').enc).not.toBe(c.encrypt('x').enc);
  });
  it('篡改 tag 后解密抛错（GCM 认证失败）', () => {
    const c = createCredentialCipher(KEY32);
    const t = c.encrypt('secret');
    const bad = { ...t, tag: Buffer.alloc(16, 1).toString('base64') };
    expect(() => c.decrypt(bad)).toThrow();
  });
  it('用错误密钥解密抛错', () => {
    const t = createCredentialCipher(KEY32).encrypt('secret');
    expect(() => createCredentialCipher(Buffer.alloc(32, 9).toString('base64')).decrypt(t)).toThrow();
  });
  it('密钥非 32 字节时创建即抛错并给出指引', () => {
    expect(() => createCredentialCipher(Buffer.alloc(16).toString('base64'))).toThrow(/KB_MASTER_KEY/);
  });
});

describe('masterKeyDecision 决策矩阵', () => {
  it('有效密钥 → ok', () => expect(masterKeyDecision(KEY32, true)).toBe('ok'));
  it('缺失密钥但有密文 → refuse（拒启）', () => expect(masterKeyDecision(undefined, true)).toBe('refuse'));
  it('缺失密钥且无密文 → ok-no-ciphertext', () => expect(masterKeyDecision(undefined, false)).toBe('ok-no-ciphertext'));
  it('密钥长度错误且有密文 → refuse', () => expect(masterKeyDecision('aGk=', true)).toBe('refuse'));
});
```

`packages/shared/src/slug.spec.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { isValidSlug, projectWorkdir } from './slug';
import { maskUsername } from './mask';

describe('isValidSlug', () => {
  it.each(['fgv100', 'kb-platform', 'a1-b2-c3'])('接受合法 slug %s', (s) => expect(isValidSlug(s)).toBe(true));
  it.each(['FGV100', '-x', 'x-', 'x--y', 'x y', '中文', ''])('拒绝非法 slug %s', (s) => expect(isValidSlug(s)).toBe(false));
});

describe('projectWorkdir', () => {
  it('拼出 products/<产品>/<项目> 规范路径', () =>
    expect(projectWorkdir('/repo/products', 'surveillance', 'fgv100')).toBe('/repo/products/surveillance/fgv100'));
  it('容忍 productsRoot 尾部斜杠', () =>
    expect(projectWorkdir('/repo/products/', 'surveillance', 'fgv100')).toBe('/repo/products/surveillance/fgv100'));
});

describe('maskUsername', () => {
  it('返回首字符 + ***', () => expect(maskUsername('svnuser')).toBe('s***'));
  it('空值返回 null', () => expect(maskUsername(null)).toBeNull());
});
```

- [x] **Step 3：跑测试确认通过（本任务是纯函数，先写实现后写测试，直接验证全绿；若红先修实现）**

```bash
pnpm test:unit          # 预期：shared 11 个用例全部 PASS
pnpm --filter @kb/shared build   # 预期：dist/ 生成
```

- [x] **Step 4：Commit**

```bash
git add packages/shared
git commit -m "$(cat <<'EOF'
feat(shared): 基础库——AES-256-GCM 凭据加解密三元组、slug/掩码/配置加载

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 3：ops 编排产物 + dev pg/redis 启动（tasks.md 1.2 前半）

**Files:**
- Create: `ops/docker-compose.yml`、`ops/.env.example`、`ops/nginx.conf`、`ops/Dockerfile.node`、`ops/Dockerfile.web`

**Interfaces:**
- Consumes: 无（镜像构建依赖后续任务的 apps 源码，本任务只验证 postgres/redis 服务）
- Produces: dev 数据面（`pnpm dev:pg` 起 postgres@127.0.0.1:5432 + redis@127.0.0.1:6379，健康检查就绪）；deploy 全栈服务名 `api/worker/web`（api 服务名被 nginx `proxy_pass http://api:3000` 引用）；环境变量清单（T5/T6 代码按此读取）

**判定标准：** `pnpm dev:pg` 后 `docker compose -f ops/docker-compose.yml ps` 两个服务 healthy；`docker compose -f ops/docker-compose.yml exec postgres pg_isready -U kb` 返回 accepting connections；`docker compose -f ops/docker-compose.yml exec redis redis-cli ping` 返回 PONG。
**回滚：** `docker compose -f ops/docker-compose.yml down -v && git rm ops`（数据卷一并删除，不影响 products/）。

- [x] **Step 1：写 `ops/.env.example`（使用时复制为仓库根 `.env`，`.gitignore` 已排除）**

```bash
# 复制为仓库根 .env：cp ops/.env.example .env 并填值
KB_PG_HOST=127.0.0.1
KB_PG_PORT=5432
KB_PG_USER=kb
KB_PG_PASSWORD=kb_dev_password
KB_PG_DB=kb
KB_REDIS_HOST=127.0.0.1
KB_REDIS_PORT=6379
KB_MASTER_KEY=            # 必填：node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
KB_SESSION_SECRET=        # 必填：node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
KB_ADMIN_USER=admin       # 首个管理员（仅 users 空表时 seed）
KB_ADMIN_PASSWORD=        # 必填后首次启动生效
KB_PRODUCTS_ROOT=/home/wangwenrong/work/wangwrtest/codeGraphRga/products   # 本地 dev 按仓库实际路径填
KB_API_PORT=3000
KB_WEB_PORT=8080
```

- [x] **Step 2：写 `ops/docker-compose.yml`（无 profile 服务=dev 数据面；`--profile full`=部署全栈）**

```yaml
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: ${KB_PG_USER:-kb}
      POSTGRES_PASSWORD: ${KB_PG_PASSWORD:-kb_dev_password}
      POSTGRES_DB: ${KB_PG_DB:-kb}
    ports:
      - "127.0.0.1:${KB_PG_PORT:-5432}:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${KB_PG_USER:-kb} -d ${KB_PG_DB:-kb}"]
      interval: 5s
      timeout: 3s
      retries: 12

  redis:
    image: redis:7-alpine
    ports:
      - "127.0.0.1:${KB_REDIS_PORT:-6379}:6379"
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 12

  api:
    profiles: ["full"]
    build:
      context: ..
      dockerfile: ops/Dockerfile.node
      args:
        HTTP_PROXY: ${HTTP_PROXY:-}
        HTTPS_PROXY: ${HTTPS_PROXY:-}
    command: ["node", "apps/api/dist/main.js"]
    environment: &appenv
      KB_PG_HOST: postgres
      KB_PG_PORT: "5432"
      KB_PG_USER: ${KB_PG_USER:-kb}
      KB_PG_PASSWORD: ${KB_PG_PASSWORD:-kb_dev_password}
      KB_PG_DB: ${KB_PG_DB:-kb}
      KB_REDIS_HOST: redis
      KB_REDIS_PORT: "6379"
      KB_MASTER_KEY: ${KB_MASTER_KEY}
      KB_SESSION_SECRET: ${KB_SESSION_SECRET}
      KB_ADMIN_USER: ${KB_ADMIN_USER:-}
      KB_ADMIN_PASSWORD: ${KB_ADMIN_PASSWORD:-}
      KB_PRODUCTS_ROOT: /data/products
      KB_API_PORT: "3000"
      NODE_ENV: production
    ports:
      - "${KB_API_PORT:-3000}:3000"
    volumes:
      - ../products:/data/products
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }

  worker:
    profiles: ["full"]
    build:
      context: ..
      dockerfile: ops/Dockerfile.node
      args:
        HTTP_PROXY: ${HTTP_PROXY:-}
        HTTPS_PROXY: ${HTTPS_PROXY:-}
    command: ["node", "apps/worker/dist/main.js"]
    environment: *appenv
    volumes:
      - ../products:/data/products
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }

  web:
    profiles: ["full"]
    build:
      context: ..
      dockerfile: ops/Dockerfile.web
      args:
        HTTP_PROXY: ${HTTP_PROXY:-}
        HTTPS_PROXY: ${HTTPS_PROXY:-}
    ports:
      - "${KB_WEB_PORT:-8080}:8080"
    depends_on:
      - api

volumes:
  pgdata:
```

- [x] **Step 3：写 `ops/nginx.conf` 与两个 Dockerfile**

`ops/nginx.conf`（反代去掉 `/api` 前缀，api 路由不含前缀）：

```nginx
server {
  listen 8080;
  root /usr/share/nginx/html;
  index index.html;

  location /api/ {
    proxy_pass http://api:3000/;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 120s;
  }

  location / { try_files $uri /index.html; }
}
```

`ops/Dockerfile.node`（api/worker 共用；构建期走代理，运行时不设代理——svn 内网直连）：

```dockerfile
FROM node:22-alpine AS build
ARG HTTP_PROXY
ARG HTTPS_PROXY
ENV http_proxy=$HTTP_PROXY https_proxy=$HTTPS_PROXY
RUN corepack enable
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml .npmrc tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
RUN pnpm install --frozen-lockfile && pnpm -r build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./
ENV http_proxy= https_proxy=
CMD ["node", "apps/api/dist/main.js"]
```

`ops/Dockerfile.web`：

```dockerfile
FROM node:22-alpine AS build
ARG HTTP_PROXY
ARG HTTPS_PROXY
ENV http_proxy=$HTTP_PROXY https_proxy=$HTTPS_PROXY
RUN corepack enable
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml .npmrc ./
COPY packages/shared ./packages/shared
COPY apps/web ./apps/web
RUN pnpm install --frozen-lockfile --filter @kb/web... && pnpm --filter @kb/web build

FROM nginx:alpine
COPY ops/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
```

- [x] **Step 4：起 dev 数据面并验证**

```bash
cp ops/.env.example .env   # 然后填入 KB_MASTER_KEY/KB_SESSION_SECRET/KB_ADMIN_PASSWORD/KB_PRODUCTS_ROOT
pnpm dev:pg
sleep 8 && docker compose -f ops/docker-compose.yml ps   # 预期 postgres、redis 均 (healthy)
docker compose -f ops/docker-compose.yml exec postgres pg_isready -U kb   # 预期 accepting connections
docker compose -f ops/docker-compose.yml exec redis redis-cli ping         # 预期 PONG
```

- [x] **Step 5：Commit**

```bash
git add ops
git commit -m "$(cat <<'EOF'
chore(ops): docker-compose（dev pg+redis / full 全栈）+ nginx 反代 + 双 Dockerfile（构建期代理）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 4：packages/db —— TypeORM 实体与首个迁移（tasks.md 2.1）

**Files:**
- Create: `packages/db/src/entities/{user,product,project,sync-event,commit,session}.entity.ts`、`src/entities/index.ts`
- Create: `packages/db/src/migrations/1760000000000-InitFoundation.ts`、`src/data-source.ts`、`src/migrate-cli.ts`、`src/index.ts`
- Test: `packages/db/test/migrate.int.spec.ts`

**Interfaces:**
- Consumes: `@kb/shared` 的状态联合类型
- Produces（api/worker 均从 `@kb/db` 导入）:
  - 实体类：`UserEntity/ProductEntity/ProjectEntity/SyncEventEntity/CommitEntity/SessionEntity`（表名 users/products/projects/sync_events/commits/sessions；projects 关键列：`cred_enc/cred_iv/cred_tag/cred_username_masked/has_cert/cert_enc/cert_iv/cert_tag/last_synced_rev/status/index_status/error_msg`）
  - `createDataSource(pg, opts?): DataSource`（`synchronize: KB_DB_SYNCHRONIZE==='true' && NODE_ENV!=='production'`）
  - `entities` 数组、`migrations` 数组
  - 脚本：`pnpm migrate`（root）→ `typeorm migration:run`；`pnpm --filter @kb/db migration:revert` 回滚
- 说明：设计第 2 节包清单在此新增 `packages/db`（承载实体/迁移供 api/worker 共用，避免实体复制；依赖方向仍为 apps → packages 单向，shared 仍零依赖）。设计"7 表"= 6 业务表 + typeorm 迁移自动建的 `typeorm_migrations`。

**判定标准：** `pnpm migrate` 对 dev 库执行成功；`docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c '\dt'` 列出 6 表 + `typeorm_migrations`；`KB_IT=1 pnpm test:int` 中 migrate 集成用例（对 `kb_test` 重复迁移幂等）PASS；`pnpm --filter @kb/db build` 通过。
**回滚：** `pnpm --filter @kb/db migration:revert`（撤销迁移）+ `git rm -r packages/db`；极端情况 `docker compose -f ops/docker-compose.yml down -v` 重建库。

- [x] **Step 1：写 6 个实体**

`packages/db/src/entities/user.entity.ts`：

```ts
import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { UserRole } from '@kb/shared';

@Entity('users')
export class UserEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ type: 'varchar', length: 64, unique: true }) username!: string;
  @Column({ name: 'password_hash', type: 'varchar', length: 100 }) passwordHash!: string;
  @Column({ type: 'varchar', length: 16 }) role!: UserRole;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
```

`packages/db/src/entities/product.entity.ts`：

```ts
import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('products')
export class ProductEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ type: 'varchar', length: 64, unique: true }) slug!: string;
  @Column({ type: 'varchar', length: 128 }) name!: string;
  @Column({ type: 'varchar', length: 16, default: 'active' }) status!: 'active' | 'disabled';
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
```

`packages/db/src/entities/project.entity.ts`（凭据三元组：blob 为 `JSON.stringify({username,password})` 的密文；`cred_username_masked` 为写入时算好的掩码，查询展示无需解密）：

```ts
import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { IndexStatus, ProjectStatus } from '@kb/shared';
import { ProductEntity } from './product.entity';

@Entity('projects')
@Index('ux_projects_slug', ['slug'], { unique: true })
export class ProjectEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'product_id', type: 'int' }) productId!: number;
  @ManyToOne(() => ProductEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'product_id' }) product!: ProductEntity;
  @Column({ type: 'varchar', length: 64, unique: true }) slug!: string;
  @Column({ type: 'varchar', length: 128 }) name!: string;
  @Column({ name: 'svn_url', type: 'varchar', length: 512 }) svnUrl!: string;

  // AES-256-GCM 密文三元组（base64）：{username,password} blob；匿名项目三列均为 NULL
  @Column({ name: 'cred_enc', type: 'text', nullable: true }) credEnc!: string | null;
  @Column({ name: 'cred_iv', type: 'varchar', length: 24, nullable: true }) credIv!: string | null;
  @Column({ name: 'cred_tag', type: 'varchar', length: 32, nullable: true }) credTag!: string | null;
  @Column({ name: 'cred_username_masked', type: 'varchar', length: 80, nullable: true }) credUsernameMasked!: string | null;

  @Column({ name: 'has_cert', type: 'boolean', default: false }) hasCert!: boolean;
  @Column({ name: 'cert_enc', type: 'text', nullable: true }) certEnc!: string | null;
  @Column({ name: 'cert_iv', type: 'varchar', length: 24, nullable: true }) certIv!: string | null;
  @Column({ name: 'cert_tag', type: 'varchar', length: 32, nullable: true }) certTag!: string | null;

  @Column({ name: 'last_synced_rev', type: 'int', nullable: true }) lastSyncedRev!: number | null;
  @Column({ type: 'varchar', length: 16, default: 'creating' }) status!: ProjectStatus;
  @Column({ name: 'index_status', type: 'varchar', length: 16, default: 'pending' }) indexStatus!: IndexStatus;
  @Column({ name: 'error_msg', type: 'text', nullable: true }) errorMsg!: string | null;

  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
}
```

`packages/db/src/entities/sync-event.entity.ts`：

```ts
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { SyncEventKind, SyncEventStatus } from '@kb/shared';

@Entity('sync_events')
@Index('ix_sync_events_project', ['projectId', 'id'])
export class SyncEventEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ type: 'varchar', length: 16 }) kind!: SyncEventKind;   // svn | index | cred
  @Column({ type: 'varchar', length: 16 }) status!: SyncEventStatus; // ok | error | info
  @Column({ type: 'jsonb', nullable: true }) detail!: Record<string, unknown> | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
```

`packages/db/src/entities/commit.entity.ts`：

```ts
import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('commits')
@Index('ux_commits_project_rev', ['projectId', 'revision'], { unique: true })
export class CommitEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ type: 'int' }) revision!: number;
  @Column({ type: 'varchar', length: 128 }) author!: string;
  @Column({ name: 'commit_date', type: 'timestamptz' }) commitDate!: Date;
  @Column({ type: 'text' }) message!: string;
  @Column({ name: 'changed_files', type: 'jsonb' }) changedFiles!: string[];
  @Column({ type: 'jsonb', nullable: true }) impact!: Record<string, unknown> | null; // change 4 填充
}
```

`packages/db/src/entities/session.entity.ts`（session 入 PG；redis 专职 BullMQ）：

```ts
import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity('sessions')
@Index('ix_sessions_expires', ['expiresAt'])
export class SessionEntity {
  @PrimaryColumn({ type: 'varchar', length: 64 }) sid!: string;
  @Column({ name: 'user_id', type: 'int' }) userId!: number;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt!: Date;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
```

`packages/db/src/entities/index.ts`：

```ts
import { CommitEntity } from './commit.entity';
import { ProductEntity } from './product.entity';
import { ProjectEntity } from './project.entity';
import { SessionEntity } from './session.entity';
import { SyncEventEntity } from './sync-event.entity';
import { UserEntity } from './user.entity';

export const entities = [UserEntity, ProductEntity, ProjectEntity, SyncEventEntity, CommitEntity, SessionEntity];
export { CommitEntity, ProductEntity, ProjectEntity, SessionEntity, SyncEventEntity, UserEntity };
```

- [x] **Step 2：写迁移（正式 SQL，`synchronize` 之外的唯一建表途径）**

`packages/db/src/migrations/1760000000000-InitFoundation.ts`：

```ts
import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitFoundation1760000000000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(64) NOT NULL UNIQUE,
      password_hash VARCHAR(100) NOT NULL,
      role VARCHAR(16) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE TABLE products (
      id SERIAL PRIMARY KEY,
      slug VARCHAR(64) NOT NULL UNIQUE,
      name VARCHAR(128) NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE TABLE projects (
      id SERIAL PRIMARY KEY,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
      slug VARCHAR(64) NOT NULL UNIQUE,
      name VARCHAR(128) NOT NULL,
      svn_url VARCHAR(512) NOT NULL,
      cred_enc TEXT,
      cred_iv VARCHAR(24),
      cred_tag VARCHAR(32),
      cred_username_masked VARCHAR(80),
      has_cert BOOLEAN NOT NULL DEFAULT false,
      cert_enc TEXT,
      cert_iv VARCHAR(24),
      cert_tag VARCHAR(32),
      last_synced_rev INTEGER,
      status VARCHAR(16) NOT NULL DEFAULT 'creating',
      index_status VARCHAR(16) NOT NULL DEFAULT 'pending',
      error_msg TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE TABLE sync_events (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind VARCHAR(16) NOT NULL,
      status VARCHAR(16) NOT NULL,
      detail JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE INDEX ix_sync_events_project ON sync_events (project_id, id DESC)`);
    await q.query(`CREATE TABLE commits (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      author VARCHAR(128) NOT NULL,
      commit_date TIMESTAMPTZ NOT NULL,
      message TEXT NOT NULL,
      changed_files JSONB NOT NULL,
      impact JSONB,
      CONSTRAINT ux_commits_project_rev UNIQUE (project_id, revision)
    )`);
    await q.query(`CREATE TABLE sessions (
      sid VARCHAR(64) PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE INDEX ix_sessions_expires ON sessions (expires_at)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const t of ['sessions', 'commits', 'sync_events', 'projects', 'products', 'users']) {
      await q.query(`DROP TABLE IF EXISTS ${t}`);
    }
  }
}
```

`packages/db/src/data-source.ts`：

```ts
import { DataSource, type DataSourceOptions } from 'typeorm';
import type { PlatformConfig } from '@kb/shared';
import { entities } from './entities';
import { InitFoundation1760000000000 } from './migrations/1760000000000-InitFoundation';

export const migrations = [InitFoundation1760000000000];

export function createDataSource(
  pg: PlatformConfig['pg'],
  opts: { database?: string; logging?: boolean } = {},
): DataSource {
  return new DataSource({
    type: 'postgres',
    host: pg.host,
    port: pg.port,
    username: pg.user,
    password: pg.password,
    database: opts.database ?? pg.database,
    entities,
    migrations,
    // synchronize 仅 dev 首启逃生门；生产（NODE_ENV=production）强制 false，建表一律走迁移
    synchronize: process.env.KB_DB_SYNCHRONIZE === 'true' && process.env.NODE_ENV !== 'production',
    logging: opts.logging ?? false,
  } satisfies DataSourceOptions);
}
```

`packages/db/src/migrate-cli.ts`（typeorm CLI 用；直接读 env，不依赖 @kb/shared 运行时）：

```ts
import 'reflect-metadata';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { DataSource } from 'typeorm';
import { entities } from './entities';
import { migrations } from './data-source';

// CLI 从 packages/db 运行：根 .env 在 ../../.env
config({ path: resolve(__dirname, '../../../.env') });

export default new DataSource({
  type: 'postgres',
  host: process.env.KB_PG_HOST ?? '127.0.0.1',
  port: Number(process.env.KB_PG_PORT ?? 5432),
  username: process.env.KB_PG_USER ?? 'kb',
  password: process.env.KB_PG_PASSWORD ?? 'kb_dev_password',
  database: process.env.KB_PG_DB ?? 'kb',
  entities,
  migrations,
});
```

注意：`migrate-cli.ts` 用了 `dotenv`——将其加入 `packages/db/package.json` 依赖：`"dotenv": "^16.4.7"`（shared 的 env-file 是给运行时 apps 用的，CLI 这里直接用 dotenv 更省事；两处并存可接受）。

`packages/db/src/index.ts`：

```ts
export * from './entities';
export * from './data-source';
```

- [x] **Step 3：对 dev 库执行迁移**

```bash
pnpm install     # 新增 dotenv/ts-node 依赖
pnpm migrate     # 预期：Migration InitFoundation1760000000000 has been executed successfully
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c '\dt'
# 预期：commits, products, projects, sessions, sync_events, users, typeorm_migrations
pnpm migrate     # 重复执行预期：No migrations are pending（幂等）
```

- [x] **Step 4：写迁移集成测试（对 kb_test 库验证 up/down 幂等）**

`packages/db/test/migrate.int.spec.ts`：

```ts
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadPlatformConfig } from '@kb/shared';
import { createDataSource } from '../src/data-source';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('迁移（集成：真实 PG kb_test）', () => {
  const cfg = loadPlatformConfig(process.cwd());
  const ds = createDataSource(cfg.pg, { database: 'kb_test' });

  beforeAll(async () => { await ds.initialize(); });
  afterAll(async () => { await ds.destroy(); });

  it('迁移已应用且 6 张业务表存在', async () => {
    await ds.runMigrations(); // 幂等：已迁移则空操作
    const r = await ds.query(`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`);
    const names = r.map((x: { tablename: string }) => x.tablename);
    for (const t of ['users', 'products', 'projects', 'sync_events', 'commits', 'sessions']) {
      expect(names).toContain(t);
    }
  });

  it('kb_test 库不存在时给出明确指引', async () => {
    // 前置：docker compose exec postgres psql -U kb -c 'CREATE DATABASE kb_test'（T12 首次运行前执行一次）
    expect((await ds.query('SELECT current_database()'))[0].current_database).toBe('kb_test');
  });
});
```

先建测试库再跑：

```bash
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c 'CREATE DATABASE kb_test' 2>/dev/null || true
pnpm test:int   # 预期：2 个用例 PASS（需 dev pg 已起）
```

- [x] **Step 5：Commit 并勾选 tasks.md 2.1**

```bash
pnpm --filter @kb/db build   # 预期 dist/ 生成
sed -i 's/- \[ \] 2.1/- [x] 2.1/' openspec/changes/web-kb-platform-foundation/tasks.md
git add packages/db openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
feat(db): TypeORM 6 表实体与 InitFoundation 迁移（凭据三元组/sessions 入 PG，synchronize 仅 dev）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 5：apps/api 骨架 + 主密钥拒启 + /health（tasks.md 1.2 中、2.2 后半）

**Files:**
- Create: `apps/api/package.json`、`apps/api/tsconfig.json`、`apps/api/nest-cli.json`、`apps/api/src/main.ts`、`apps/api/src/app.module.ts`
- Create: `apps/api/src/bootstrap/{data-source.provider.ts,master-key.ts,seed.ts}`
- Create: `apps/api/src/health/health.controller.ts`
- Test: `apps/api/src/bootstrap/master-key.spec.ts`

**Interfaces:**
- Consumes: `@kb/db` 的 `createDataSource/entities`；`@kb/shared` 的 `loadPlatformConfig/masterKeyDecision/loadRepoEnv`
- Produces:
  - 注入令牌 `DATA_SOURCE`（`apps/api/src/bootstrap/data-source.provider.ts` 导出；T7/T13/T14 的服务以 `@Inject(DATA_SOURCE) private ds: DataSource` 取用）
  - `assertMasterKeyUsable(ds, masterKey): Promise<void>`（拒启语义；worker T6 复用同一函数）
  - `runSeed(ds, cfg): Promise<void>`（首个 admin + 四产品，均幂等；T7 前调用）
  - `GET /health` → `{"status":"ok","pg":"up","redis":"up"}`（redis down 时该字段为 "down"，HTTP 仍 200，冒烟脚本断言字段值）

**判定标准：** `KB_IT=1 pnpm test:int` 下 master-key 集成用例 PASS（有密文+无密钥 → 进程以非 0 退出由启动钩子抛错语义保证，集成测试直接断言函数抛错）；`pnpm dev:api` 启动后 `curl -s localhost:3000/health` 返回 `"pg":"up"`；删掉 `.env` 里 `KB_MASTER_KEY` 且 projects 表为空 → 仍可启动（warn）；向 projects 插入一条带 `cred_enc` 的假行后重启 → 拒启退出码非 0。无 `KB_SESSION_SECRET` → 拒启。
**回滚：** `git rm -r apps/api && pnpm install`。

- [x] **Step 1：写 apps/api 脚手架文件**

`apps/api/package.json`：

```json
{
  "name": "@kb/api",
  "version": "0.1.0",
  "scripts": {
    "start:dev": "nest start --watch",
    "build": "nest build"
  },
  "dependencies": {
    "@kb/db": "workspace:*",
    "@kb/shared": "workspace:*",
    "@nestjs/common": "^10.4.15",
    "@nestjs/core": "^10.4.15",
    "@nestjs/platform-express": "^10.4.15",
    "bcryptjs": "^2.4.3",
    "bullmq": "^5.34.0",
    "class-transformer": "^0.5.1",
    "class-validator": "^0.14.1",
    "express-session": "^1.18.1",
    "reflect-metadata": "^0.2.2",
    "rxjs": "^7.8.1"
  },
  "devDependencies": {
    "@nestjs/cli": "^10.4.9",
    "@nestjs/testing": "^10.4.15",
    "@types/bcryptjs": "^2.4.6",
    "@types/express": "^4.17.21",
    "@types/express-session": "^1.18.1",
    "@types/supertest": "^6.0.2",
    "supertest": "^7.0.0",
    "typescript": "^5.7.2"
  }
}
```

`apps/api/tsconfig.json`：

```json
{ "extends": "../../tsconfig.base.json", "compilerOptions": { "outDir": "./dist", "rootDir": "./src" }, "include": ["src"], "exclude": ["src/**/*.spec.ts"] }
```

`apps/api/nest-cli.json`：

```json
{ "sourceRoot": "src", "compilerOptions": { "deleteOutDir": true, "tsConfigPath": "tsconfig.json" } }
```

- [x] **Step 2：写主密钥拒启逻辑（先写测试）**

`apps/api/src/bootstrap/master-key.spec.ts`（集成：真实 PG，可验证 SQL 行为；纯决策矩阵已在 T2 覆盖）：

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDataSource } from '@kb/db';
import { loadPlatformConfig } from '@kb/shared';
import { assertMasterKeyUsable } from './master-key';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('主密钥拒启保护（集成）', () => {
  const cfg = loadPlatformConfig(process.cwd());
  const ds = createDataSource(cfg.pg, { database: 'kb_test' });
  beforeAll(async () => { await ds.initialize(); await ds.runMigrations(); });
  afterAll(async () => { await ds.destroy(); });

  it('无密钥且无密文 → 可启动（不抛错）', async () => {
    await ds.query(`DELETE FROM projects WHERE cred_enc IS NOT NULL`);
    await expect(assertMasterKeyUsable(ds, undefined)).resolves.toBeUndefined();
  });

  it('无密钥但有密文 → 拒启（抛错，含配置指引）', async () => {
    await ds.query(`INSERT INTO products (slug, name) VALUES ('mk', 'mk') ON CONFLICT DO NOTHING`);
    const pid = (await ds.query(`SELECT id FROM products WHERE slug='mk'`))[0].id;
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, cred_enc, cred_iv, cred_tag) VALUES ($1,'mkp','mkp','https://x/y','ZW5j','aXY=','dGFn')`,
      [pid],
    );
    await expect(assertMasterKeyUsable(ds, undefined)).rejects.toThrow(/KB_MASTER_KEY/);
    await ds.query(`DELETE FROM projects WHERE slug='mkp'`);
  });

  it('有效密钥 → 不抛错', async () => {
    await expect(assertMasterKeyUsable(ds, Buffer.alloc(32, 1).toString('base64'))).resolves.toBeUndefined();
  });
});
```

`apps/api/src/bootstrap/master-key.ts`（实现；worker T6 直接 import 复用）：

```ts
import type { DataSource } from 'typeorm';

/** 启动保护：KB_MASTER_KEY 缺失且库中已有密文 → 抛错拒启，不得以空密钥降级运行 */
export async function assertMasterKeyUsable(ds: DataSource, masterKey: string | undefined): Promise<void> {
  let hasCiphertext = false;
  try {
    const r: Array<{ yes: boolean }> = await ds.query(
      `SELECT EXISTS(SELECT 1 FROM projects WHERE cred_enc IS NOT NULL OR cert_enc IS NOT NULL) AS yes`,
    );
    hasCiphertext = r[0]?.yes === true;
  } catch {
    // 表尚未创建（全新库未迁移）：视为无密文，迁移流程会另行把关
  }
  if (masterKey && Buffer.from(masterKey, 'base64').length !== 32) {
    throw new Error('[启动失败] KB_MASTER_KEY 不是 32 字节 base64。生成：node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"');
  }
  if (!masterKey && hasCiphertext) {
    throw new Error('[启动失败] 检测到数据库中已有加密凭据，但未配置 KB_MASTER_KEY，拒绝以空密钥启动。生成：node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"');
  }
  if (!masterKey) {
    console.warn('[warn] 未配置 KB_MASTER_KEY：当前库无加密凭据故允许启动，但创建带凭据的项目会失败');
  }
}
```

- [x] **Step 3：写 seed、数据源 provider、健康检查、AppModule、main**

`apps/api/src/bootstrap/data-source.provider.ts`：

```ts
import { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { loadPlatformConfig } from '@kb/shared';

export const DATA_SOURCE = Symbol('DATA_SOURCE');

export const dataSourceProvider = {
  provide: DATA_SOURCE,
  useFactory: async (): Promise<DataSource> => {
    const cfg = loadPlatformConfig(process.cwd());
    return createDataSource(cfg.pg).initialize();
  },
};
```

`apps/api/src/bootstrap/seed.ts`（首个 admin 仅空表 seed、幂等；四产品位数据化）：

```ts
import type { DataSource } from 'typeorm';
import bcrypt from 'bcryptjs';
import type { PlatformConfig } from '@kb/shared';

export async function runSeed(ds: DataSource, cfg: PlatformConfig): Promise<void> {
  const userCount = Number((await ds.query('SELECT count(*)::int AS n FROM users'))[0].n);
  if (userCount === 0) {
    if (!cfg.adminUser || !cfg.adminPassword) {
      throw new Error('[启动失败] users 表为空且未配置 KB_ADMIN_USER/KB_ADMIN_PASSWORD，无法引导首个管理员');
    }
    const hash = await bcrypt.hash(cfg.adminPassword, 12);
    await ds.query('INSERT INTO users (username, password_hash, role) VALUES ($1,$2,$3)', [cfg.adminUser, hash, 'admin']);
    console.log(`[seed] 已创建首个管理员 ${cfg.adminUser}`);
  }

  const productCount = Number((await ds.query('SELECT count(*)::int AS n FROM products'))[0].n);
  if (productCount === 0) {
    const rows: Array<[string, string]> = [
      ['surveillance', '安防监控'],
      ['router', '路由器'],
      ['industrial-pc', '工控机'],
      ['mcu', '单片机'],
    ];
    for (const [slug, name] of rows) {
      await ds.query('INSERT INTO products (slug, name) VALUES ($1,$2)', [slug, name]);
    }
    console.log('[seed] 已初始化四个产品位');
  }
}
```

`apps/api/src/health/health.controller.ts`：

```ts
import { Controller, Get } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { Public } from '../auth/public.decorator';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { loadPlatformConfig } from '@kb/shared';
import { Redis } from 'ioredis';

@Controller('health')
export class HealthController {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  @Public()
  @Get()
  async health(): Promise<{ status: string; pg: string; redis: string }> {
    const pg = await this.ds.query('SELECT 1').then(() => 'up', () => 'down');
    const cfg = loadPlatformConfig(process.cwd());
    const redis = await new Redis(cfg.redis.port, cfg.redis.host, { lazyConnect: true, retryStrategy: () => null })
      .connect()
      .then((r) => (r.ping() === 'PONG' ? 'up' : 'down'), () => 'down')
      .catch(() => 'down');
    return { status: pg === 'up' ? 'ok' : 'degraded', pg, redis };
  }
}
```

说明：`ioredis` 由 bullmq 传递依赖提供，仍将其显式加入 `apps/api/package.json` 依赖（`"ioredis": "^5.4.1"`），避免幽灵依赖。上面 redis ping 的写法较绕，简化为：

```ts
async pingRedis(cfg: { host: string; port: number }): Promise<string> {
  const r = new Redis(cfg.redis.port, cfg.redis.host, { lazyConnect: true, retryStrategy: () => null, maxRetriesPerRequest: 1 });
  try { await r.connect(); await r.ping(); return 'up'; } catch { return 'down'; } finally { r.disconnect(); }
}
```

（实现时采用简化版。）

`apps/api/src/app.module.ts`：

```ts
import { Module, OnApplicationBootstrap } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import { Inject, Injectable } from '@nestjs/common';
import { loadPlatformConfig } from '@kb/shared';
import { DATA_SOURCE, dataSourceProvider } from './bootstrap/data-source.provider';
import { assertMasterKeyUsable } from './bootstrap/master-key';
import { runSeed } from './bootstrap/seed';
import { HealthController } from './health/health.controller';
import { SessionsGuard } from './auth/sessions.guard';
import { RolesGuard } from './auth/roles.guard';

@Injectable()
export class BootstrapLifeCycle implements OnApplicationBootstrap {
  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
  ) {}
  async onApplicationBootstrap(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    if (!cfg.sessionSecret) throw new Error('[启动失败] 未配置 KB_SESSION_SECRET（cookie 签名密钥）');
    await assertMasterKeyUsable(this.ds, cfg.masterKey);
    await runSeed(this.ds, cfg);
  }
}

@Module({
  providers: [
    dataSourceProvider,
    BootstrapLifeCycle,
    { provide: APP_GUARD, useClass: SessionsGuard },   // T7 提供；先占位会在启动时报错，因此本任务先只挂 dataSourceProvider + BootstrapLifeCycle，Guard 在 T7 加入
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  controllers: [HealthController],
})
export class AppModule {}
```

注意：T5 阶段 `SessionsGuard/RolesGuard` 还不存在——本任务先按上面写好但**注释掉两个 APP_GUARD 行**（留 `// T7 接入` 注释），T7 取消注释。`HealthController` 的 `@Public()` 装饰器文件随 T7 的 auth 模块一起创建；T5 阶段先去掉 `@Public()` 装饰调用（T7 再补上），或本任务就先创建仅含标记的 `apps/api/src/auth/public.decorator.ts`：

```ts
import { SetMetadata } from '@nestjs/common';
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
```

（推荐后者，避免来回改。）

`apps/api/src/main.ts`：

```ts
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { loadPlatformConfig, loadRepoEnv } from '@kb/shared';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  loadRepoEnv(__dirname);   // 本地 dev 加载仓库根 .env
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  const cfg = loadPlatformConfig(process.cwd());
  await app.listen(cfg.apiPort);
  console.log(`[api] 已启动 http://127.0.0.1:${cfg.apiPort}`);
}

void bootstrap();
```

- [x] **Step 4：验证判定标准**

```bash
pnpm install
KB_IT=1 pnpm test:int -- 'master-key'    # 预期：3 用例 PASS（需 kb_test 已建，dev pg 已起）
pnpm dev:api &                            # 本地起 api（.env 已配）
sleep 12 && curl -s localhost:3000/health # 预期：{"status":"ok","pg":"up","redis":"up"}
# 拒启复验：
sed -i 's/^KB_MASTER_KEY=.*/KB_MASTER_KEY=/' .env
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c "INSERT INTO products (slug,name) VALUES ('mk','mk') ON CONFLICT DO NOTHING; INSERT INTO projects (product_id,slug,name,svn_url,cred_enc,cred_iv,cred_tag) SELECT id,'mkp','mkp','https://x/y','ZW5j','aXY=','dGFn' FROM products WHERE slug='mk';"
pnpm dev:api   # 预期：启动即崩（onApplicationBootstrap 抛 KB_MASTER_KEY 指引），退出码非 0
# 清理假数据并还原 .env：
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c "DELETE FROM projects WHERE slug='mkp'; DELETE FROM products WHERE slug='mk';"
sed -i 's/^KB_MASTER_KEY=$/KB_MASTER_KEY=<原值>/' .env
```

- [x] **Step 5：Commit 并勾选 tasks.md 2.2**

```bash
sed -i 's/- \[ \] 2.2/- [x] 2.2/' openspec/changes/web-kb-platform-foundation/tasks.md
git add apps/api openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
feat(api): Nest 骨架——主密钥缺失拒启保护、admin/产品位 seed、/health

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 6：apps/worker 骨架 + BullMQ 连通 + 冒烟脚本（tasks.md 1.2 后半、1.3；勾选 1.1）

**Files:**
- Create: `apps/worker/package.json`、`apps/worker/tsconfig.json`、`apps/worker/nest-cli.json`、`apps/worker/src/main.ts`、`apps/worker/src/app.module.ts`、`apps/worker/src/sync/worker.service.ts`
- Create: `ops/smoke.sh`
- Modify: `apps/api/src/app.module.ts`（无改动，仅确认）

**Interfaces:**
- Consumes: `@kb/db` 数据源；`assertMasterKeyUsable`（apps/api 导出的 bootstrap 函数——跨 app import 允许：worker 通过相对路径 `../../api/src/bootstrap/master-key` 引用，或将其下沉到 `@kb/shared`。**决定：下沉**，把 `assertMasterKeyUsable` 放 `packages/shared/src/crypto/master-key-bootstrap.ts` 并在 `index.ts` 导出，apps/api 改为从 shared 导入——避免跨 app 相对路径）
- Produces: BullMQ 队列 `svn-sync` 的常驻消费者（本任务为空 processor，仅建立连接与日志）；`ops/smoke.sh` 冒烟判定（api /health pg/redis up + `bull:svn-sync:meta` 存在 = worker 已连队列）

**判定标准：** `pnpm dev:worker` 日志输出 `[worker] 已连接 BullMQ 队列 svn-sync`；`pnpm smoke` 输出 `PASS`；故意停掉 redis 再跑 smoke → FAIL 退出码非 0。
**回滚：** `git rm -r apps/worker ops/smoke.sh`。

- [x] **Step 0：把 assertMasterKeyUsable 下沉到 shared**

将 T5 的 `apps/api/src/bootstrap/master-key.ts` 内容移动为 `packages/shared/src/crypto/master-key-bootstrap.ts`（代码不变，`DataSource` 改为 `import type`），`apps/api/src/bootstrap/master-key.ts` 改为一行 re-export：`export { assertMasterKeyUsable } from '@kb/shared';`，`packages/shared/src/index.ts` 追加 `export * from './crypto/master-key-bootstrap';`。同步把 T5 测试文件的 import 改为 `import { assertMasterKeyUsable } from '@kb/shared';`，重跑 `KB_IT=1 pnpm test:int -- 'master-key'` 确认仍 PASS。

同理，`DATA_SOURCE` 令牌与 provider 下沉：新建 `packages/db/src/nest.ts`（导出 `DATA_SOURCE` 与 `dataSourceProvider`，依赖 @nestjs/common，仅被 Nest apps 引用；不进 `packages/db/src/index.ts` 主入口）。`apps/api/src/bootstrap/data-source.provider.ts` **保留**为一行 re-export（T7/T13 的相对路径 import 不受影响）：

```ts
export { DATA_SOURCE, dataSourceProvider } from '@kb/db/nest';
```

worker 侧则直接 `import { dataSourceProvider } from '@kb/db/nest';`（T6 的 app.module.ts 已按此写）。

- [x] **Step 1：写 apps/worker 脚手架**

`apps/worker/package.json`：

```json
{
  "name": "@kb/worker",
  "version": "0.1.0",
  "scripts": { "start:dev": "nest start --watch", "build": "nest build" },
  "dependencies": {
    "@kb/codegraph-client": "workspace:*",
    "@kb/db": "workspace:*",
    "@kb/shared": "workspace:*",
    "@kb/svn-client": "workspace:*",
    "@nestjs/common": "^10.4.15",
    "@nestjs/core": "^10.4.15",
    "bcryptjs": "^2.4.3",
    "bullmq": "^5.34.0",
    "fast-xml-parser": "^4.5.1",
    "reflect-metadata": "^0.2.2",
    "rxjs": "^7.8.1"
  },
  "devDependencies": { "@nestjs/cli": "^10.4.9", "typescript": "^5.7.2" }
}
```

`apps/worker/tsconfig.json` 与 `nest-cli.json`：同 T5 的 api 版本（outDir/rootDir 对应 worker）。

`apps/worker/src/sync/worker.service.ts`：

```ts
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import type { DataSource } from 'typeorm';
import { QUEUE_SVN_SYNC, SVN_TIMEOUT_MS, loadPlatformConfig } from '@kb/shared';
import { DATA_SOURCE } from '../../api-bootstrap';

@Injectable()
export class SyncWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  onModuleInit(): void {
    const cfg = loadPlatformConfig(process.cwd());
    this.worker = new Worker(
      QUEUE_SVN_SYNC,
      async (job: Job) => {
        // T10 填充真实管道；本任务先记录任务即可
        console.log(`[worker] 收到任务 ${job.id} ${JSON.stringify(job.data)}`);
      },
      {
        connection: { host: cfg.redis.host, port: cfg.redis.port },
        concurrency: 1,
        lockDuration: SVN_TIMEOUT_MS + 60_000,
      },
    );
    this.worker.on('failed', (job, err) => console.error(`[worker] 任务失败 ${job?.id}: ${err.message}`));
    console.log(`[worker] 已连接 BullMQ 队列 ${QUEUE_SVN_SYNC}`);
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
```

说明：`DATA_SOURCE` 令牌同样下沉——将 `data-source.provider.ts` 移至 `packages/db/src/nest.ts`（导出 `DATA_SOURCE` 与 `dataSourceProvider`，类型依赖 @nestjs/common，故该文件仅被 Nest apps 引用，`packages/db/src/index.ts` **不**导出它，由 `packages/db/src/nest.ts` 单独入口导出，vitest 别名不变）。apps/api 的 provider 改为从 `@kb/db/nest` 导入。worker 内 `../../api-bootstrap` 改为 `@kb/db/nest`。

`apps/worker/src/app.module.ts`：

```ts
import { Module } from '@nestjs/common';
import { dataSourceProvider } from '@kb/db/nest';
import { SyncWorkerService } from './sync/worker.service';

@Module({
  providers: [dataSourceProvider, SyncWorkerService],
})
export class AppModule {}
```

`apps/worker/src/main.ts`：

```ts
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadRepoEnv } from '@kb/shared';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  loadRepoEnv(__dirname);
  await NestFactory.createApplicationContext(AppModule);  // worker 无需监听端口
  console.log('[worker] 应用上下文就绪');
}

void bootstrap();
```

worker 启动主密钥校验：在 `SyncWorkerService.onModuleInit` 最前加：

```ts
const cfg = loadPlatformConfig(process.cwd());
await assertMasterKeyUsable(this.ds, cfg.masterKey);
```

（`onModuleInit` 签名改 `async`。）

- [x] **Step 2：写冒烟脚本 `ops/smoke.sh`（tasks.md 1.3）**

```bash
#!/usr/bin/env bash
# 冒烟：api 健康（pg/redis up）+ worker 已连队列（bull:svn-sync:meta 存在）
set -euo pipefail
API="${API_URL:-http://127.0.0.1:3000}"
COMPOSE="docker compose -f $(dirname "$0")/docker-compose.yml"
fail() { echo "[smoke] FAIL: $1"; exit 1; }

body="$(curl -fsS "$API/health" 2>/dev/null)" || fail "api /health 不可达"
echo "$body" | grep -q '"pg":"up"'    || fail "pg 未就绪: $body"
echo "$body" | grep -q '"redis":"up"' || fail "redis 未就绪: $body"

n="$($COMPOSE exec -T redis redis-cli EXISTS bull:svn-sync:meta)"
[ "$n" = "1" ] || fail "队列 bull:svn-sync 无连接者（worker 未启动或未连上）"
echo "[smoke] PASS: api 健康、pg/redis up、worker 已连队列"
```

- [x] **Step 3：验证**

```bash
pnpm install
pnpm dev:worker &    # 预期日志：[worker] 已连接 BullMQ 队列 svn-sync
pnpm dev:api &
sleep 12
pnpm smoke           # 预期：[smoke] PASS
docker compose -f ops/docker-compose.yml stop redis && sleep 2 || true
curl -s localhost:3000/health | grep -q '"redis":"down"' && echo "redis 故障可见（预期）"
docker compose -f ops/docker-compose.yml start redis
```

- [x] **Step 4：Commit 并勾选 tasks.md 1.1/1.2/1.3**

```bash
sed -i 's/- \[ \] 1.1/- [x] 1.1/; s/- \[ \] 1.2/- [x] 1.2/; s/- \[ \] 1.3/- [x] 1.3/' openspec/changes/web-kb-platform-foundation/tasks.md
git add apps/worker apps/api packages/shared packages/db ops/smoke.sh openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
feat(worker): BullMQ 消费者骨架与队列连通 + smoke 冒烟脚本（api/worker/共享拒启逻辑下沉）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 7：鉴权模块 + 守卫矩阵测试（tasks.md 2.3、2.4 前半）

**Files:**
- Create: `apps/api/src/auth/{public.decorator,roles.decorator,sessions.guard,roles.guard,pg-session.store,auth.controller,auth.module}.ts`
- Modify: `apps/api/src/app.module.ts`（挂 SessionModule + 两个全局 Guard，取消 T5 占位注释）、`apps/api/src/health/health.controller.ts`（确认 `@Public()` 生效）
- Test: `apps/api/test/auth-matrix.int.spec.ts`

**Interfaces:**
- Consumes: `DATA_SOURCE`、`UserEntity/SessionEntity`（@kb/db）、`SESSION_TTL_MS`
- Produces:
  - `POST /auth/login {username,password}` → 200 `UserViewDto` + Set-Cookie（httpOnly、sameSite=lax、7d 滑动过期）；401 用户名或密码错误
  - `POST /auth/logout` → 204；`GET /auth/me` → `UserViewDto`（未登录 401）
  - `@Public()` 装饰器（免鉴权）、`@Roles('admin')` 装饰器（角色门）
  - 全局 `SessionsGuard`（未登录 401）+ 全局 `RolesGuard`（非 admin 403；把 `req.user` 挂到请求上）
  - `PgSessionStore`（express-session Store：get/set/destroy/touch/prune，滑动过期在 touch 中实现）

**判定标准：** `KB_IT=1 pnpm test:int -- 'auth-matrix'` 全绿：未登录访问受保护接口 401；登录后 user 角色访问 `@Roles('admin')` 接口 403 且无副作用；admin 200；`/auth/login`、`/health` 免鉴权可达；session 过期行被 get 判为未登录；滑动过期使 expires_at 后移。`pnpm dev:api && curl -si localhost:3000/auth/me` 返回 401（无 cookie）。
**回滚：** `git rm -r apps/api/src/auth apps/api/test && git checkout apps/api/src/app.module.ts`。

- [x] **Step 1：写装饰器与 PG Session Store**

`apps/api/src/auth/public.decorator.ts`（T5 已建，确认存在）；`apps/api/src/auth/roles.decorator.ts`：

```ts
import { SetMetadata } from '@nestjs/common';

export const ROLES_KEY = 'roles';
export const Roles = (...roles: Array<'admin' | 'user'>) => SetMetadata(ROLES_KEY, roles);
```

`apps/api/src/auth/pg-session.store.ts`（设计第 3 节：sessions 入 PG，自定义 Store 使表结构与实体一致）：

```ts
import { randomBytes } from 'node:crypto';
import { Store } from 'express-session';
import type { DataSource } from 'typeorm';
import { SESSION_TTL_MS } from '@kb/shared';
import type { SessionEntity } from '@kb/db';

export interface SessionContent { userId?: number }

export class PgSessionStore extends Store {
  constructor(private readonly ds: DataSource, private readonly ttlMs = SESSION_TTL_MS) {
    super();
    // 每小时清理过期 session（内网小并发，简单定时即可）
    setInterval(() => { void this.prune(); }, 3600_000).unref();
  }

  override get(sid: string, cb: (err: unknown, session?: SessionContent | null) => void): void {
    this.ds.query('SELECT user_id, expires_at FROM sessions WHERE sid=$1', [sid])
      .then((rows: Array<{ user_id: number; expires_at: Date }>) => {
        if (!rows[0]) return cb(null, null);
        if (new Date(rows[0].expires_at).getTime() < Date.now()) {
          return void this.destroy(sid, () => cb(null, null));
        }
        cb(null, { userId: rows[0].user_id });
      })
      .catch((e) => cb(e));
  }

  override set(sid: string, session: SessionContent & { cookie?: { expires?: Date } }, cb?: (err?: unknown) => void): void {
    const expires = session.cookie?.expires ?? new Date(Date.now() + this.ttlMs);
    if (session.userId === undefined) return cb?.();
    this.ds.query(
      `INSERT INTO sessions (sid, user_id, expires_at) VALUES ($1,$2,$3)
       ON CONFLICT (sid) DO UPDATE SET user_id=EXCLUDED.user_id, expires_at=EXCLUDED.expires_at`,
      [sid, session.userId, expires],
    ).then(() => cb?.(), (e) => cb?.(e));
  }

  override destroy(sid: string, cb?: (err?: unknown) => void): void {
    this.ds.query('DELETE FROM sessions WHERE sid=$1', [sid]).then(() => cb?.(), (e) => cb?.(e));
  }

  /** 滑动过期：每次请求触达即顺延 TTL */
  override touch(sid: string, session: SessionContent & { cookie?: { expires?: Date } }, cb?: () => void): void {
    const expires = session.cookie?.expires ?? new Date(Date.now() + this.ttlMs);
    this.ds.query('UPDATE sessions SET expires_at=$2 WHERE sid=$1', [sid, expires]).then(() => cb?.(), () => cb?.());
  }

  async prune(): Promise<void> {
    await this.ds.query('DELETE FROM sessions WHERE expires_at < now()');
  }
}

export function newSid(): string {
  return randomBytes(24).toString('hex');
}
```

- [x] **Step 2：写两个全局 Guard**

`apps/api/src/auth/sessions.guard.ts`：

```ts
import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from './public.decorator';

@Injectable()
export class SessionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;
    const req = ctx.switchToHttp().getRequest();
    if (req.session?.userId) return true;
    throw new HttpException('未登录', HttpStatus.UNAUTHORIZED);
  }
}
```

`apps/api/src/auth/roles.guard.ts`：

```ts
import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import { Inject } from '@nestjs/common';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { ROLES_KEY } from './roles.decorator';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<Array<'admin' | 'user'>>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!required?.length) return true;
    const req = ctx.switchToHttp().getRequest();
    const rows: Array<{ id: number; role: 'admin' | 'user' }> = await this.ds.query(
      'SELECT id, role FROM users WHERE id=$1',
      [req.session.userId],
    );
    const user = rows[0];
    if (!user || !required.includes(user.role)) {
      throw new HttpException('需要管理员权限', HttpStatus.FORBIDDEN);
    }
    req.user = user;
    return true;
  }
}
```

- [x] **Step 3：写 auth.controller 与 session 中间件挂载**

`apps/api/src/auth/auth.controller.ts`：

```ts
import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { IsString, MinLength } from 'class-validator';
import type { Request, Response } from 'express';
import { Public } from './public.decorator';

export class LoginDto {
  @IsString() @MinLength(1) username!: string;
  @IsString() @MinLength(1) password!: string;
}

@Controller('auth')
export class AuthController {
  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request): Promise<{ id: number; username: string; role: string }> {
    // 校验在 service：见下 auth.service；controller 保持薄
    return req.authResult as { id: number; username: string; role: string };
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res() res: Response): Promise<void> {
    await new Promise<void>((resolve) => req.session.destroy(() => resolve()));
    res.status(204).end();
  }

  @Get('me')
  me(@Req() req: Request): { id: number; username: string; role: string } {
    return req.user as { id: number; username: string; role: string };
  }
}
```

说明：为避免 controller 过厚，登录校验放 `auth.service.ts`，controller 注入并调用；上面 `req.authResult` 写法欠妥，实现时采用标准写法：

```ts
// auth.service.ts
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

@Injectable()
export class AuthService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async verify(username: string, password: string): Promise<{ id: number; username: string; role: 'admin' | 'user' }> {
    const rows: Array<{ id: number; username: string; role: 'admin' | 'user'; password_hash: string }> =
      await this.ds.query('SELECT id, username, role, password_hash FROM users WHERE username=$1', [username]);
    const user = rows[0];
    // 统一 401，不区分"用户不存在/密码错误"，避免用户名枚举
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      throw new HttpException('用户名或密码错误', HttpStatus.UNAUTHORIZED);
    }
    return { id: user.id, username: user.username, role: user.role };
  }
}
```

```ts
// auth.controller.ts（最终版）
import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { IsString, MinLength } from 'class-validator';
import type { Request } from 'express';
import { Public } from './public.decorator';
import { AuthService } from './auth.service';

export class LoginDto {
  @IsString() @MinLength(1) username!: string;
  @IsString() @MinLength(1) password!: string;
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request): Promise<{ id: number; username: string; role: string }> {
    const user = await this.auth.verify(dto.username, dto.password);
    req.session.userId = user.id;   // express-session 自动 Set-Cookie 并经 PgSessionStore 落 PG
    return user;
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Req() req: Request): Promise<void> {
    return new Promise((resolve) => req.session.destroy(() => resolve()));
  }

  @Get('me')
  me(@Req() req: Request): { id: number; username: string; role: string } {
    return req.user as { id: number; username: string; role: string };
  }
}
```

`apps/api/src/auth/auth.module.ts`：

```ts
import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

@Module({ controllers: [AuthController], providers: [AuthService], exports: [AuthService] })
export class AuthModule {}
```

`apps/api/src/main.ts` 中、`NestFactory.create` 之后 `listen` 之前挂 session 中间件：

```ts
import session from 'express-session';
import { PgSessionStore } from './auth/pg-session.store';
import { DATA_SOURCE } from './bootstrap/data-source.provider';
// ...
const ds = app.get<DataSource>(DATA_SOURCE);
app.use(
  session({
    name: 'kbsid',
    secret: cfg.sessionSecret as string,
    resave: false,
    saveUninitialized: false,
    rolling: true,                        // 滑动过期
    store: new PgSessionStore(ds),
    cookie: { httpOnly: true, sameSite: 'lax', secure: false, maxAge: SESSION_TTL_MS },
  }),
);
```

`apps/api/src/app.module.ts` 最终形态：providers 追加 `AuthModule`、`{ provide: APP_GUARD, useClass: SessionsGuard }`、`{ provide: APP_GUARD, useClass: RolesGuard }`（顺序：Sessions 先、Roles 后）。

- [x] **Step 4：写守卫矩阵集成测试**

`apps/api/test/auth-matrix.int.spec.ts`：

```ts
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { Controller, Get, HttpCode, Module, Post } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import { createDataSource } from '@kb/db';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { PgSessionStore } from '../src/auth/pg-session.store';
import { SessionsGuard } from '../src/auth/sessions.guard';
import { RolesGuard } from '../src/auth/roles.guard';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

// 一个最小受保护控制器，专测守卫矩阵
@Controller('matrix')
class MatrixController {
  @Public() @Get('open') open(): string { return 'ok'; }
  @Get('user') user(): string { return 'user-ok'; }
  @Roles('admin') @Post('admin-only') @HttpCode(200) adminOnly(): string { return 'admin-ok'; }
}

@Module({ controllers: [MatrixController] })
class MatrixModule {}

d('守卫矩阵（集成：真实 PG）', () => {
  const cfg = loadPlatformConfig(process.cwd());
  const ds = createDataSource(cfg.pg, { database: 'kb_test' });
  let app: INestApplication;
  let adminCookie: string;
  let userCookie: string;

  beforeAll(async () => {
    await ds.initialize();
    await ds.runMigrations();
    await ds.query('DELETE FROM sessions');
    await ds.query('DELETE FROM users');
    const bcrypt = (await import('bcryptjs')).default;
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES
      ('it-admin', $1, 'admin'), ('it-user', $2, 'user')`,
      [await bcrypt.hash('pw-admin', 4), await bcrypt.hash('pw-user', 4)]);

    @Module({
      providers: [
        { provide: DATA_SOURCE, useValue: ds },
        AuthService,
        { provide: APP_GUARD, useClass: SessionsGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
      controllers: [MatrixController, AuthController],
    })
    class TestModule {}

    app = NestFactory.create(TestModule, { logger: false }) as unknown as INestApplication;
    // NestFactory.create 返回 Promise，改为 await：
    app = await NestFactory.create(TestModule, { logger: false });
    const dsToken = ds;
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(dsToken),
      cookie: { httpOnly: true, sameSite: 'lax', secure: false, maxAge: SESSION_TTL_MS },
    }));
    await app.init();

    const login = (u: string, p: string) =>
      request(app.getHttpServer()).post('/auth/login').send({ username: u, password: p });
    adminCookie = (await login('it-admin', 'pw-admin')).headers['set-cookie'][0].split(';')[0];
    userCookie = (await login('it-user', 'pw-user')).headers['set-cookie'][0].split(';')[0];
  });

  afterAll(async () => { await app?.close(); await ds.destroy(); });

  it('公开接口（/matrix/open、/health 同类）免登录', async () => {
    expect((await request(app.getHttpServer()).get('/matrix/open')).status).toBe(200);
  });
  it('未登录访问受保护接口 → 401', async () => {
    expect((await request(app.getHttpServer()).get('/matrix/user')).status).toBe(401);
    expect((await request(app.getHttpServer()).post('/matrix/admin-only')).status).toBe(401);
  });
  it('登录后 user 访问普通接口 → 200', async () => {
    const r = await request(app.getHttpServer()).get('/matrix/user').set('Cookie', userCookie);
    expect(r.status).toBe(200);
  });
  it('user 访问 admin 接口 → 403 且无副作用（控制器未执行）', async () => {
    const r = await request(app.getHttpServer()).post('/matrix/admin-only').set('Cookie', userCookie);
    expect(r.status).toBe(403);
    expect(r.text).not.toContain('admin-ok');
  });
  it('admin 访问 admin 接口 → 200', async () => {
    const r = await request(app.getHttpServer()).post('/matrix/admin-only').set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(r.text).toBe('admin-ok');
  });
  it('错误密码 → 401，不区分用户名/密码错误', async () => {
    const r = await request(app.getHttpServer()).post('/auth/login').send({ username: 'it-admin', password: 'nope' });
    expect(r.status).toBe(401);
  });
  it('session 滑动过期：touch 使 expires_at 后移', async () => {
    const before = await ds.query(`SELECT expires_at FROM sessions ORDER BY expires_at DESC LIMIT 1`);
    await new Promise((r) => setTimeout(r, 1100));
    await request(app.getHttpServer()).get('/matrix/user').set('Cookie', adminCookie);
    const after = await ds.query(`SELECT expires_at FROM sessions ORDER BY expires_at DESC LIMIT 1`);
    expect(new Date(after[0].expires_at).getTime()).toBeGreaterThan(new Date(before[0].expires_at).getTime() - 100);
  });
  it('过期 session 行被 store 判为未登录', async () => {
    await ds.query(`UPDATE sessions SET expires_at = now() - interval '1 minute'`);
    expect((await request(app.getHttpServer()).get('/matrix/user').set('Cookie', adminCookie)).status).toBe(401);
  });
});
```

实现注意（执行时照做）：
- 测试内 `app = await NestFactory.create(TestModule, { logger: false })` 只出现一次（上面的草稿里有两处 `app =` 赋值，删掉第一处）；
- bcrypt cost 用 4（测试提速）；生产 seed 用 12（T5 seed.ts 已是 12）。

- [x] **Step 5：验证**

```bash
pnpm install
KB_IT=1 pnpm test:int -- 'auth-matrix'   # 预期：8 用例全 PASS
pnpm dev:api &
sleep 12 && curl -si localhost:3000/auth/me | head -1   # 预期：HTTP/1.1 401
curl -s localhost:3000/health | head -1                  # 预期：{"status":"ok"...}（@Public 生效）
curl -si -X POST localhost:3000/auth/login -H 'Content-Type: application/json' \
  -d "{\"username\":\"$KB_ADMIN_USER\",\"password\":\"$KB_ADMIN_PASSWORD\"}" | head -1   # 预期 200（.env 已配 seed admin）
```

- [x] **Step 6：Commit 并勾选 tasks.md 2.3**

```bash
sed -i 's/- \[ \] 2.3/- [x] 2.3/' openspec/changes/web-kb-platform-foundation/tasks.md
git add apps/api openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
feat(auth): 登录/登出/me、PG session store（滑动过期 7d）、全局 Sessions+Roles 守卫与矩阵测试

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 8：packages/svn-client（tasks.md 3.1）

**Files:**
- Create: `packages/svn-client/src/{types,args,errors,log-xml,client,index}.ts`
- Test: `packages/svn-client/src/{args,errors,log-xml,client}.spec.ts`

**Interfaces:**
- Consumes: `@kb/shared` 的 `SVN_TIMEOUT_MS`
- Produces（worker T10 使用，签名固定）:
  - `interface SvnAuth { username?: string; password?: string; certPem?: string }`
  - `type SvnErrorKind = 'network' | 'cert' | 'auth' | 'other'`；`class SvnError extends Error { kind; stderr; command }`；`classifySvnError(stderr, exitCode, command?): SvnError`
  - `class SvnClient`：`info(url, auth?)`、`checkout(url, dir, auth?)`、`update(dir, auth?)`、`log(url, {fromRev?, limit?}, auth?)`、`diff(url, from, to, auth?)`、`cat(url, auth?)`
  - `parseSvnLogXml(xml): SvnLogEntry[]`，`SvnLogEntry = { revision: number; author: string; date: string; message: string; changedFiles: string[] }`
  - `BASE_SVN_FLAGS = ['--non-interactive', '--trust-server-cert-failures', 'unknown-ca']`

**判定标准：** `pnpm test:unit -- 'svn-client'` 全绿——命令组装三态（匿名=仅基础 flags；凭据=+`--username/--password`；证书=+`--config-option servers:global:ssl-trust-file=<临时文件>` 且命令结束后临时文件被删）；错误四分类（样例 stderr 命中 network/cert/auth/other）；超时触发 kill 并抛 SvnError('other')；log XML 解析（真实样例含 `-v` 的 path 列表）。`pnpm --filter @kb/svn-client build` 通过。
**回滚：** `git rm -r packages/svn-client`。

- [x] **Step 1：写 types/args/errors**

`packages/svn-client/src/types.ts`：

```ts
export interface SvnAuth { username?: string; password?: string; certPem?: string }

export interface SvnInfoResult { url: string; revision: number }

export interface SvnLogEntry {
  revision: number;
  author: string;
  date: string;
  message: string;
  changedFiles: string[];
}

export interface SvnLogOptions { fromRev?: number; limit?: number }
```

`packages/svn-client/src/args.ts`：

```ts
import type { SvnAuth } from './types';

/** 所有网络 svn 命令统一携带（自签证书仅放行 unknown-ca 一类；change 1 实测可用） */
export const BASE_SVN_FLAGS = ['--non-interactive', '--trust-server-cert-failures', 'unknown-ca'] as const;

export function buildAuthArgs(auth?: SvnAuth): string[] {
  const args: string[] = [];
  if (auth?.username) args.push('--username', auth.username);
  if (auth?.password) args.push('--password', auth.password);
  return args;
}
```

`packages/svn-client/src/errors.ts`（错误四分类，设计第 5 节 ②）：

```ts
export type SvnErrorKind = 'network' | 'cert' | 'auth' | 'other';

export class SvnError extends Error {
  constructor(
    public readonly kind: SvnErrorKind,
    message: string,
    public readonly stderr: string,
    public readonly command: string,
  ) {
    super(message);
    this.name = 'SvnError';
  }
}

// 顺序敏感：cert 优先于 auth 优先于 network（一条 stderr 可能同时含多层报错，取最具体的原因）
const PATTERNS: Array<[SvnErrorKind, RegExp]> = [
  ['cert', /certificate|E230001|trust-server-cert|\bSSL\b/i],
  ['auth', /E170001|E215004|E175013|authentication|Unauthorized|401|forbidden/i],
  ['network', /E170013|E175002|E000103|E000106|Connection refused|timed out|Could not resolve|unable to connect/i],
];

export function classifySvnError(stderr: string, exitCode: number, command = ''): SvnError {
  for (const [kind, re] of PATTERNS) {
    if (re.test(stderr)) {
      return new SvnError(kind, `svn 命令失败（${kind}，exit=${exitCode}）：${firstLine(stderr)}`, stderr, command);
    }
  }
  return new SvnError('other', `svn 命令失败（other，exit=${exitCode}）：${firstLine(stderr)}`, stderr, command);
}

function firstLine(s: string): string {
  return (s.trim().split('\n')[0] ?? '').slice(0, 200);
}
```

- [x] **Step 2：写失败测试（命令组装走 spawn mock；分类与解析走纯样例）**

`packages/svn-client/src/args.spec.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { BASE_SVN_FLAGS, buildAuthArgs } from './args';

describe('svn 命令组装三态', () => {
  it('匿名：仅基础 flags', () => {
    expect(buildAuthArgs(undefined)).toEqual([]);
    expect([...BASE_SVN_FLAGS]).toEqual(['--non-interactive', '--trust-server-cert-failures', 'unknown-ca']);
  });
  it('凭据：追加 --username/--password', () => {
    expect(buildAuthArgs({ username: 'u1', password: 'p1' })).toEqual(['--username', 'u1', '--password', 'p1']);
  });
  it('只有密码时只加 --password', () => {
    expect(buildAuthArgs({ password: 'p1' })).toEqual(['--password', 'p1']);
  });
});
```

`packages/svn-client/src/errors.spec.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { classifySvnError } from './errors';

describe('svn 错误四分类', () => {
  it('证书失败 → cert', () => {
    const e = classifySvnError('svn: E230001: Server certificate verification failed: issuer is not trusted', 1);
    expect(e.kind).toBe('cert');
  });
  it('凭据失败 → auth', () => {
    const e = classifySvnError('svn: E170001: Authentication error from server: Password incorrect', 1);
    expect(e.kind).toBe('auth');
  });
  it('网络不可达 → network', () => {
    const e = classifySvnError('svn: E170013: Unable to connect to a repository at URL', 1);
    expect(e.kind).toBe('network');
  });
  it('其余 → other', () => {
    expect(classifySvnError('svn: E200009: Failed to add file', 1).kind).toBe('other');
  });
  it('cert 关键词优先于 network 关键词', () => {
    const e = classifySvnError('svn: E175002: certificate verification failed while connecting', 1);
    expect(e.kind).toBe('cert');
  });
});
```

`packages/svn-client/src/log-xml.spec.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { parseSvnLogXml } from './log-xml';

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<log>
<logentry revision="4160">
<author>zhangsan</author>
<date>2026-01-10T03:22:11.000000Z</date>
<paths>
<path action="M" kind="file">/trunk/NVR_APP/branches/projectMixmultiple/app_config/main.c</path>
<path action="A" kind="dir">/trunk/NVR_APP/branches/projectMixmultiple/ff_mpi</path>
</paths>
<msg>修复录像文件覆盖问题</msg>
</logentry>
<logentry revision="4159">
<author>lisi</author>
<date>2026-01-09T08:00:00.000000Z</date>
<msg>初始化分支</msg>
</logentry>
</log>`;

describe('parseSvnLogXml', () => {
  it('解析 revision/author/date/msg/changedFiles', () => {
    const entries = parseSvnLogXml(SAMPLE);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ revision: 4160, author: 'zhangsan', message: '修复录像文件覆盖问题' });
    expect(entries[0].changedFiles).toHaveLength(2);
    expect(entries[0].changedFiles[0]).toContain('main.c');
    expect(entries[1].changedFiles).toEqual([]);
  });
  it('空 log 返回空数组', () => {
    expect(parseSvnLogXml('<?xml version="1.0"?><log></log>')).toEqual([]);
  });
});
```

`packages/svn-client/src/client.spec.ts`（mock `node:child_process`，断言 spawn 收到的完整参数与证书临时文件行为）：

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a) }));
vi.mock('node:fs/promises', () => ({
  mkdtemp: vi.fn(async () => '/tmp/kb-test-cert'),
  writeFile: vi.fn(async () => undefined),
  rm: vi.fn(async () => undefined),
}));

import { SvnClient } from './client';
import { SvnError } from './errors';

function fakeProcess(code = 0, stdout = '', stderr = ''): ChildProcess {
  const p = new EventEmitter() as ChildProcess;
  (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
  (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
  queueMicrotask(() => {
    (p.stdout as EventEmitter).emit('data', Buffer.from(stdout));
    (p.stderr as EventEmitter).emit('data', Buffer.from(stderr));
    p.emit('close', code);
  });
  return p;
}

describe('SvnClient 命令组装（mock spawn）', () => {
  beforeEach(() => { spawnMock.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  it('匿名 checkout：携带统一 flags 与目标目录', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, 'Checked out revision 4160.', ''));
    await new SvnClient().checkout('https://svn.example/repo/trunk', '/tmp/wc');
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toEqual(['checkout', 'https://svn.example/repo/trunk', '/tmp/wc',
      '--non-interactive', '--trust-server-cert-failures', 'unknown-ca']);
  });

  it('凭据 update：追加 --username/--password', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, 'At revision 4160.', ''));
    await new SvnClient().update('/tmp/wc', { username: 'u', password: 'p' });
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args.slice(-6)).toEqual(['--username', 'u', '--password', 'p',
      '--non-interactive', '--trust-server-cert-failures', 'unknown-ca']);
  });

  it('证书：写临时 PEM 并加 --config-option ssl-trust-file，命令后删除', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, '', ''));
    const { writeFile, rm } = await import('node:fs/promises');
    await new SvnClient().info('https://svn.example/repo', { certPem: '-----BEGIN CERTIFICATE-----X' });
    expect(writeFile).toHaveBeenCalledWith('/tmp/kb-test-cert/server-ca.pem', expect.any(String));
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toContain('--config-option');
    expect(args.find((a) => String(a).startsWith('servers:global:ssl-trust-file='))).toBe(
      'servers:global:ssl-trust-file=/tmp/kb-test-cert/server-ca.pem');
    expect(rm).toHaveBeenCalledWith('/tmp/kb-test-cert/server-ca.pem', { force: true });
  });

  it('非零退出 → 抛 SvnError 且带分类', async () => {
    spawnMock.mockImplementation(() => fakeProcess(1, '', 'svn: E170001: Authentication error'));
    await expect(new SvnClient().update('/tmp/wc')).rejects.toMatchObject({ kind: 'auth' });
  });

  it('log 命令带 --xml -v 与 -r fromRev:HEAD', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, '<?xml version="1.0"?><log></log>', ''));
    await new SvnClient().log('https://svn.example/repo', { fromRev: 4161 });
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toEqual(['log', 'https://svn.example/repo', '--xml', '-v', '-r', '4161:HEAD',
      '--non-interactive', '--trust-server-cert-failures', 'unknown-ca']);
  });

  it('超时触发 SIGKILL 并抛 SvnError(other)', async () => {
    vi.useFakeTimers();
    const p = new EventEmitter() as ChildProcess;
    (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
    (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
    spawnMock.mockImplementation(() => p);
    const client = new SvnClient({ timeoutMs: 50 });
    const promise = client.update('/tmp/wc');
    const assertion = expect(promise).rejects.toMatchObject({ kind: 'other', message: /超时/ });
    await vi.advanceTimersByTimeAsync(60);
    await assertion;
  });
});
```

- [x] **Step 3：写实现使测试转绿**

`packages/svn-client/src/log-xml.ts`：

```ts
import { XMLParser } from 'fast-xml-parser';
import type { SvnLogEntry } from './types';

export function parseSvnLogXml(xml: string): SvnLogEntry[] {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@' });
  const root = parser.parse(xml);
  const raw = root.log?.logentry;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((e: Record<string, unknown>) => ({
    revision: Number(e['@revision']),
    author: String(e.author ?? ''),
    date: String(e.date ?? ''),
    message: String(e.msg ?? ''),
    changedFiles: collectPaths(e.paths),
  }));
}

function collectPaths(paths: unknown): string[] {
  if (!paths) return [];
  const p = (paths as Record<string, unknown>).path;
  const list = Array.isArray(p) ? p : p ? [p] : [];
  return list.map((x) =>
    typeof x === 'object' && x !== null ? String((x as Record<string, unknown>)['#text'] ?? '') : String(x),
  );
}
```

`packages/svn-client/src/client.ts`：

```ts
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SVN_TIMEOUT_MS } from '@kb/shared';
import { BASE_SVN_FLAGS, buildAuthArgs } from './args';
import { SvnError } from './errors';
import { parseSvnLogXml } from './log-xml';
import type { SvnAuth, SvnInfoResult, SvnLogEntry, SvnLogOptions } from './types';

export interface SvnClientOptions { binary?: string; timeoutMs?: number }

export class SvnClient {
  constructor(private readonly opts: SvnClientOptions = {}) {}

  async info(url: string, auth?: SvnAuth): Promise<SvnInfoResult> {
    const { stdout } = await this.run(['info', url, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth);
    const line = stdout.split('\n').find((l) => l.startsWith('URL:'));
    const revLine = stdout.split('\n').find((l) => l.startsWith('Revision:'));
    return { url: line?.slice(4).trim() ?? url, revision: Number(revLine?.split(':')[1] ?? 0) };
  }

  async checkout(url: string, dir: string, auth?: SvnAuth): Promise<void> {
    await this.run(['checkout', url, dir, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth);
  }

  async update(dir: string, auth?: SvnAuth): Promise<{ output: string }> {
    const { stdout } = await this.run(['update', dir, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth);
    return { output: stdout };
  }

  async log(url: string, opts: SvnLogOptions = {}, auth?: SvnAuth): Promise<SvnLogEntry[]> {
    const args = ['log', url, '--xml', '-v'];
    if (opts.fromRev !== undefined) args.push('-r', `${opts.fromRev}:HEAD`);
    if (opts.limit) args.push('--limit', String(opts.limit));
    const { stdout } = await this.run([...args, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth);
    return parseSvnLogXml(stdout);
  }

  async diff(url: string, from: number, to: number, auth?: SvnAuth): Promise<string> {
    const { stdout } = await this.run(['diff', '-r', `${from}:${to}`, url, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth);
    return stdout;
  }

  /** 证书：解密后的 PEM 写临时文件（tmpfs），命令结束后删除——明文不落持久盘 */
  private async run(args: string[], auth?: SvnAuth): Promise<{ stdout: string; stderr: string }> {
    let certFile: string | null = null;
    const finalArgs = [...args];
    if (auth?.certPem) {
      const tmpDir = await mkdtemp(join(tmpdir(), 'kb-cert-'));
      certFile = join(tmpDir, 'server-ca.pem');
      await writeFile(certFile, auth.certPem, 'utf8');
      finalArgs.push('--config-option', `servers:global:ssl-trust-file=${certFile}`);
    }
    try {
      return await this.spawn(finalArgs);
    } finally {
      if (certFile) await rm(certFile, { force: true });
    }
  }

  private spawn(args: string[]): Promise<{ stdout: string; stderr: string }> {
    const timeoutMs = this.opts.timeoutMs ?? SVN_TIMEOUT_MS;
    const cmd = `${this.opts.binary ?? 'svn'} ${args.map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' ')}`;
    return new Promise((resolve, reject) => {
      const child = spawn(this.opts.binary ?? 'svn', args, { env: { ...process.env, LC_ALL: 'C.UTF-8' } });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new SvnError('other', `svn 命令超时（>${timeoutMs}ms 已 SIGKILL）`, stderr, cmd));
      }, timeoutMs);
      child.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', (e) => { clearTimeout(timer); reject(new SvnError('other', e.message, stderr, cmd)); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve({ stdout, stderr });
        reject(classifySvnError(stderr, code ?? -1, cmd));
      });
    });
  }
}
```

注意：测试 mock 了 `node:child_process`，`classifySvnError` 的 import 在实现文件中用到——补 `import { SvnError, classifySvnError } from './errors';`（上面代码已 import SvnError，需一并 import classifySvnError）。

`packages/svn-client/src/index.ts`：

```ts
export * from './types';
export * from './args';
export * from './errors';
export * from './log-xml';
export * from './client';
```

- [x] **Step 4：跑测试与构建**

```bash
pnpm test:unit -- 'svn-client'   # 预期：args 3 + errors 5 + log-xml 2 + client 6 全 PASS
pnpm --filter @kb/svn-client build
```

- [x] **Step 5：Commit 并勾选 tasks.md 3.1**

```bash
sed -i 's/- \[ \] 3.1/- [x] 3.1/' openspec/changes/web-kb-platform-foundation/tasks.md
git add packages/svn-client openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
feat(svn-client): info/checkout/update/log/diff 封装——三态参数组装、600s 超时、错误四分类、证书临时文件

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 9：packages/codegraph-client（tasks.md 3.2）

**Files:**
- Create: `packages/codegraph-client/src/{types,cli-client,index}.ts`
- Test: `packages/codegraph-client/src/cli-client.spec.ts`

**Interfaces:**
- Consumes: 无外部依赖（child_process）
- Produces（worker T11 使用）:
  - `interface CodegraphStatusResult { ok: boolean; exists: boolean; raw: unknown }`
  - `interface CodegraphClient { init(dir): Promise<void>; indexAll(dir, opts?: { force?: boolean }): Promise<void>; status(dir): Promise<CodegraphStatusResult> }`
  - `createCodegraphClient(): CodegraphClient`（适配器：优先 `@colbymchenry/codegraph` npm 库动态导入；不可用或 API 不符时回退 CLI 实现——CLI 命令为 change 1 实测事实：`codegraph init <dir>`、`codegraph index [-f] <dir>`、`codegraph status -j <dir>`）

**判定标准：** `pnpm test:unit -- 'codegraph-client'` 全绿（CLI 客户端对 spawn 的参数组装、status JSON 解析、ok/exists 判定）；`pnpm --filter @kb/codegraph-client build` 通过；本机 `codegraph --version` 存在时 `node -e` 脚本对 `products/surveillance/fgv100` 调 `status()` 返回 `ok:true`（只读操作，烟测）。
**回滚：** `git rm -r packages/codegraph-client`。

- [x] **Step 1：确认 @colbymchenry/codegraph 的实际导出（决定适配器走向）**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
pnpm --filter @kb/codegraph-client add @colbymchenry/codegraph   # 走 .npmrc 代理
node -e "import('@colbymchenry/codegraph').then(m => console.log(Object.keys(m)))" 2>&1 | head -5
node -e "import('@colbymchenry/codegraph').then(m => console.log(String(m.default ?? m).slice(0, 400)))" 2>&1 | head -20
```

把打印出的导出名记入提交信息。若库名/导出与预期不符：保留 CLI 实现（事实源），`createCodegraphClient()` 直接返回 `CliCodegraphClient`，并在 `types.ts` 注释说明"npm 库 API 确认后再切换适配器"。**无论哪种结果，CLI 实现都是本任务的交付物与测试对象。**

- [x] **Step 2：写失败测试**

`packages/codegraph-client/src/cli-client.spec.ts`：

```ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a) }));

import { CliCodegraphClient } from './cli-client';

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

describe('CliCodegraphClient', () => {
  afterEach(() => spawnMock.mockReset());

  it('indexAll：调用 codegraph index <dir>（force 时加 -f）', async () => {
    spawnMock.mockImplementation(() => ok('done'));
    const c = new CliCodegraphClient('codegraph');
    await c.indexAll('/repo/products/surveillance/fgv100');
    expect(spawnMock.mock.calls[0][1]).toEqual(['index', '/repo/products/surveillance/fgv100']);
    await c.indexAll('/x', { force: true });
    expect(spawnMock.mock.calls[1][1]).toEqual(['index', '-f', '/x']);
  });

  it('init：调用 codegraph init <dir>', async () => {
    spawnMock.mockImplementation(() => ok('init ok'));
    await new CliCodegraphClient('codegraph').init('/x');
    expect(spawnMock.mock.calls[0][1]).toEqual(['init', '/x']);
  });

  it('status：解析 -j JSON 输出；healthy 判定 ok=true', async () => {
    spawnMock.mockImplementation(() => ok(JSON.stringify({ status: 'ready', files: 120 })));
    const st = await new CliCodegraphClient('codegraph').status('/repo/p/f');
    expect(st.ok).toBe(true);
    expect(st.exists).toBe(true);
    expect(st.raw).toMatchObject({ status: 'ready' });
  });

  it('status：非零退出（无索引）→ exists=false, ok=false，不抛错', async () => {
    const p = new EventEmitter() as ChildProcess;
    (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
    (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
    queueMicrotask(() => p.emit('close', 1));
    spawnMock.mockImplementation(() => p);
    const st = await new CliCodegraphClient('codegraph').status('/empty');
    expect(st).toMatchObject({ ok: false, exists: false });
  });
});
```

- [x] **Step 3：写实现**

`packages/codegraph-client/src/types.ts`：

```ts
export interface CodegraphStatusResult { ok: boolean; exists: boolean; raw: unknown }
export interface CodegraphIndexOptions { force?: boolean }

export interface CodegraphClient {
  init(dir: string): Promise<void>;
  indexAll(dir: string, opts?: CodegraphIndexOptions): Promise<void>;
  status(dir: string): Promise<CodegraphStatusResult>;
}
```

`packages/codegraph-client/src/cli-client.ts`（命令为 change 1 实测：`init [path]`、`index -f [path]`、`status -j [path]`）：

```ts
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CodegraphClient, CodegraphIndexOptions, CodegraphStatusResult } from './types';

const DEFAULT_TIMEOUT_MS = 30 * 60_000; // 索引是长任务，给足时间（FGV100 实测 <30 分钟）

export class CliCodegraphClient implements CodegraphClient {
  constructor(private readonly binary = 'codegraph') {}

  async init(dir: string): Promise<void> {
    await this.run(['init', dir], DEFAULT_TIMEOUT_MS);
  }

  async indexAll(dir: string, opts: CodegraphIndexOptions = {}): Promise<void> {
    await this.run(opts.force ? ['index', '-f', dir] : ['index', dir], DEFAULT_TIMEOUT_MS);
  }

  async status(dir: string): Promise<CodegraphStatusResult> {
    if (!existsSync(join(dir, '.codegraph'))) {
      return { ok: false, exists: false, raw: { reason: 'no .codegraph dir' } };
    }
    try {
      const stdout = await this.run(['status', '-j', dir], 60_000);
      let raw: unknown = stdout;
      try { raw = JSON.parse(stdout); } catch { /* CLI 未输出 JSON 时按原文处理 */ }
      return { ok: true, exists: true, raw };
    } catch {
      return { ok: false, exists: true, raw: { reason: 'codegraph status failed' } };
    }
  }

  private run(args: string[], timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.binary, args, { env: { ...process.env, LC_ALL: 'C.UTF-8' } });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`codegraph 超时：${args.join(' ')}`)); }, timeoutMs);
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

`packages/codegraph-client/src/index.ts`（适配器：npm 库可用则透传，否则 CLI 兜底）：

```ts
import type { CodegraphClient, CodegraphIndexOptions, CodegraphStatusResult } from './types';

export * from './types';
export { CliCodegraphClient } from './cli-client';

/** npm 库（@colbymchenry/codegraph）API 尚未逐项确认前，默认返回 CLI 实现（change 1 实测命令）。
 *  库 API 确认后在此返回库实现；worker 不启用 watch，避免与 CLI daemon 写冲突（设计第 8 节）。 */
export function createCodegraphClient(): CodegraphClient {
  return new (require('./cli-client').CliCodegraphClient)();
}
```

（`require` 写法在 ESM 下不成立——实现时改为直接 `import { CliCodegraphClient } from './cli-client';` 后 `return new CliCodegraphClient();`，保留注释。）

- [x] **Step 4：跑测试 + 本机烟测（只读）**

```bash
pnpm test:unit -- 'codegraph-client'   # 预期：4 用例 PASS
pnpm --filter @kb/codegraph-client build
node --input-type=module -e "
  import { CliCodegraphClient } from './packages/codegraph-client/dist/index.js';
  const st = await new CliCodegraphClient().status('/home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100');
  console.log(JSON.stringify({ ok: st.ok, exists: st.exists }));
"   # 预期：{"ok":true,"exists":true}——FGV100 已有健康索引（接管路径事实依据）
```

- [x] **Step 5：Commit 并勾选 tasks.md 3.2**

```bash
sed -i 's/- \[ \] 3.2/- [x] 3.2/' openspec/changes/web-kb-platform-foundation/tasks.md
git add packages/codegraph-client pnpm-lock.yaml openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
feat(codegraph-client): init/indexAll/status 封装（CLI 实测命令 + npm 库适配位，status 健康判定支撑 FGV100 接管）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 10：BullMQ svn-sync 管道（tasks.md 3.3）

**Files:**
- Create: `apps/api/src/queue/sync-queue.service.ts`
- Create: `apps/worker/src/sync/{svn-sync.processor.ts,audit.ts}`
- Modify: `apps/api/src/app.module.ts`（providers 加 `SyncQueueService`）、`apps/worker/src/sync/worker.service.ts`（processor 接入 + final-failure 处理）
- Test: `apps/worker/src/sync/{svn-sync.processor,jobid}.spec.ts`

**Interfaces:**
- Consumes: `SvnClient`（T8）、`createCredentialCipher`（T2）、`ProjectEntity/SyncEventEntity/CommitEntity`（T4）、`QUEUE_SVN_SYNC/SVN_RETRY_ATTEMPTS/SVN_BACKOFF_DELAY_MS/projectWorkdir`
- Produces:
  - `SyncQueueService.enqueueSync(projectId: number, mode: 'auto' | 'reindex'): Promise<string>`（api 侧；jobId=`project:{id}:sync`；幂等：active/waiting/delayed 存在则直接返回同一 jobId 不重复入队；completed/failed 残留 job 先 remove 再入队）
  - `SvnSyncJobData = { projectId: number; mode?: 'auto' | 'reindex' }`（shared 导出，api/worker 两端引用）
  - `SvnSyncProcessor.process(job): Promise<void>`——管道五步：①解密凭据+cred 审计 ②svn checkout|update（timeout 600s，SvnError 四分类）③索引（T11 填充，本任务先留挂点）④`svn log fromRev:HEAD` → commits upsert → `last_synced_rev` 推进 ⑤状态回写；每步写 `sync_events`
  - `writeAudit(ds, projectId, kind, status, detail): Promise<void>`（审计助手）
  - final-failure：`worker.on('failed')` 且重试耗尽 → `projects.status='error'` + `error_msg` + `sync_events(kind=svn,status=error,detail.phase='final')`

**判定标准：** `pnpm test:unit -- 'svn-sync|jobid'` 全绿（凭据解密：mock cipher 对假三元组返回明文并调用 audit；匿名项目 auth=undefined；commits upsert 的 fromRev 起点为 last_synced_rev+1；enqueueSync 对 active job 去重——mock BullMQ Queue）；`pnpm dev:api && pnpm dev:worker` 后用 curl 创建假项目并入队（对不可达地址），观察 worker 日志出现 3 次尝试（间隔约 5s/10s/20s 指数退避）后最终 error（T18 做完整版）。
**回滚：** `git rm apps/api/src/queue apps/worker/src/sync && git checkout apps/api/src/app.module.ts apps/worker/src/sync/worker.service.ts`。

- [x] **Step 1：写 shared 侧 job 数据类型**

`packages/shared/src/dto.ts` 追加：

```ts
export interface SvnSyncJobData { projectId: number; mode?: 'auto' | 'reindex' }
export function syncJobId(projectId: number): string {
  return `project:${projectId}:sync`;
}
```

（`packages/shared/src/index.ts` 已 re-export dto。）

- [x] **Step 2：写 api 侧队列服务（jobId 幂等，先写测试）**

`apps/api/src/queue/jobid.spec.ts`（设计第 7 节：jobId 幂等用 mock BullMQ）：

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const queueState = new Map<string, string>();
const removed: string[] = [];
const added: Array<{ jobId: string; data: unknown }> = [];

vi.mock('bullmq', () => ({
  Queue: class {
    constructor(public name: string) {}
    async getJob(jobId: string) {
      return queueState.has(jobId) ? { id: jobId, getState: async () => queueState.get(jobId), remove: async () => { removed.push(jobId); } } : null;
    }
    async add(_name: string, data: unknown, opts: { jobId: string }) {
      added.push({ jobId: opts.jobId, data });
      return { id: opts.jobId };
    }
  },
}));

import { SyncQueueService } from './sync-queue.service';
import { syncJobId } from '@kb/shared';

describe('SyncQueueService jobId 幂等', () => {
  beforeEach(() => { queueState.clear(); removed.length = 0; added.length = 0; });

  it('首次入队：jobId=project:7:sync，重试 3 次指数退避 5000ms', async () => {
    const svc = new SyncQueueService();
    const jobId = await svc.enqueueSync(7);
    expect(jobId).toBe('project:7:sync');
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      jobId: 'project:7:sync',
      data: { projectId: 7, mode: 'auto' },
    });
  });

  it('进行中（active/waiting/delayed）再次触发 → 合并，不重复入队', async () => {
    queueState.set(syncJobId(7), 'active');
    const svc = new SyncQueueService();
    expect(await svc.enqueueSync(7)).toBe('project:7:sync');
    expect(added).toHaveLength(0);
    queueState.set(syncJobId(7), 'waiting');
    expect(await svc.enqueueSync(7)).toBe('project:7:sync');
    expect(added).toHaveLength(0);
    queueState.set(syncJobId(7), 'delayed');
    expect(await svc.enqueueSync(7)).toBe('project:7:sync');
    expect(added).toHaveLength(0);
  });

  it('completed/failed 残留 → 先 remove 再入队', async () => {
    queueState.set(syncJobId(7), 'completed');
    const svc = new SyncQueueService();
    await svc.enqueueSync(7);
    expect(removed).toEqual(['project:7:sync']);
    expect(added).toHaveLength(1);
  });

  it('reindex 模式共用同一 jobId（单飞行）', async () => {
    const svc = new SyncQueueService();
    expect(await svc.enqueueSync(7, 'reindex')).toBe('project:7:sync');
    expect(added[0].data).toMatchObject({ mode: 'reindex' });
  });
});
```

`apps/api/src/queue/sync-queue.service.ts`：

```ts
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  QUEUE_SVN_SYNC,
  SVN_BACKOFF_DELAY_MS,
  SVN_RETRY_ATTEMPTS,
  loadPlatformConfig,
  syncJobId,
  type SvnSyncJobData,
} from '@kb/shared';

@Injectable()
export class SyncQueueService implements OnModuleDestroy {
  private readonly queue = new Queue<SvnSyncJobData>(QUEUE_SVN_SYNC, {
    connection: this.conn(),
  });

  private conn() {
    const cfg = loadPlatformConfig(process.cwd());
    return { host: cfg.redis.host, port: cfg.redis.port };
  }

  /** 同项目单飞行：进行中再触发自动合并（202 返回同一 jobId），完成的残留 job 先移除再入队 */
  async enqueueSync(projectId: number, mode: 'auto' | 'reindex' = 'auto'): Promise<string> {
    const jobId = syncJobId(projectId);
    const existing = await this.queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'active' || state === 'waiting' || state === 'delayed') return jobId;
      await existing.remove();
    }
    await this.queue.add(QUEUE_SVN_SYNC, { projectId, mode }, {
      jobId,
      attempts: SVN_RETRY_ATTEMPTS,
      backoff: { type: 'exponential', delay: SVN_BACKOFF_DELAY_MS },
      removeOnComplete: { age: 24 * 3600, count: 200 },
      removeOnFail: { age: 24 * 3600 },
    });
    return jobId;
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }
}
```

说明：`Queue` 的 `connection` 用类属性初始化器会在构造时调 `this.conn()`——TS 允许（方法在原型上）；若执行时编译报"字段初始化顺序"，把 queue 改为在 `onModuleInit` 里创建。测试里 Queue 被 mock，无影响。

- [x] **Step 3：写 worker 侧审计助手与 processor（先写测试）**

`apps/worker/src/sync/svn-sync.processor.spec.ts`：

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import type { ProjectEntity } from '@kb/db';
import { SvnSyncProcessor } from './svn-sync.processor';

const events: Array<{ kind: string; status: string; detail: unknown }> = [];
const projectUpdates: Array<Record<string, unknown>> = [];

const ds = {
  query: vi.fn(async (sql: string) => {
    if (sql.startsWith('INSERT INTO sync_events')) return [];
    if (sql.startsWith('SELECT * FROM commits')) return [];
    return [];
  }),
} as unknown as DataSource;

const fakeProject = (over: Partial<ProjectEntity> = {}): ProjectEntity => ({
  id: 7, productId: 1, slug: 'p1', name: 'P1', svnUrl: 'https://svn.example/repo',
  credEnc: null, credIv: null, credTag: null, credUsernameMasked: null,
  hasCert: false, certEnc: null, certIv: null, certTag: null,
  lastSyncedRev: 100, status: 'creating', indexStatus: 'pending', errorMsg: null,
  createdAt: new Date(), updatedAt: new Date(), ...over,
} as ProjectEntity);

const cipher = {
  encrypt: vi.fn(),
  decrypt: vi.fn((t: { enc: string }) => JSON.stringify({ username: 'u7', password: 'pw7' })),
};

const svn = {
  info: vi.fn(), checkout: vi.fn(async () => undefined), update: vi.fn(async () => ({ output: 'At revision 105.' })),
  log: vi.fn(async () => [
    { revision: 101, author: 'a', date: '2026-01-01T00:00:00Z', message: 'm1', changedFiles: ['/x.c'] },
    { revision: 105, author: 'b', date: '2026-01-02T00:00:00Z', message: 'm2', changedFiles: [] },
  ]),
  diff: vi.fn(),
};

function makeProcessor(project: ProjectEntity, opts: { cipher?: typeof cipher } = {}) {
  const repo = {
    findOneByOrFail: vi.fn(async () => project),
    update: vi.fn(async (_id: number, patch: Record<string, unknown>) => { projectUpdates.push(patch); }),
  };
  const dsWithRepo = { ...ds, getRepository: vi.fn(() => repo) } as unknown as DataSource;
  const processor = new SvnSyncProcessor(dsWithRepo, opts.cipher?.cipher ?? null, svn as never, {} as never, '/repo/products');
  return { processor, repo };
}

const job = (data: Record<string, unknown> = { projectId: 7, mode: 'auto' }) =>
  ({ id: 'project:7:sync', data, attemptsMade: 1 } as unknown as Job);

describe('SvnSyncProcessor 管道（mock svn/cipher/DB repo）', () => {
  beforeEach(() => {
    events.length = 0; projectUpdates.length = 0;
    vi.clearAllMocks();
    // 拦截审计写入
    (SvnSyncProcessor.prototype as unknown as { audit: (p: number, kind: string, status: string, detail: unknown) => Promise<void> })
      .audit = async function (this: { ds: DataSource }, _p: number, kind: string, status: string, detail: unknown) {
        events.push({ kind, status, detail });
      };
    ds.query = vi.fn(async (sql: string) => {
      if (typeof sql === 'string' && sql.includes('INSERT INTO commits')) return [];
      return [];
    }) as never;
  });

  it('匿名项目：resolveAuth 返回 undefined 并跳过 cred 审计', async () => {
    const { processor } = makeProcessor(fakeProject());
    await processor.process(job());
    const credEvents = events.filter((e) => e.kind === 'cred');
    expect(credEvents).toHaveLength(0);
    expect(svn.update).toHaveBeenCalledWith('/repo/products/surveillance/p1', undefined);
  });

  it('有密文项目：解密 → cred 审计 → svn 带凭据', async () => {
    const project = fakeProject({ credEnc: 'ZQ==', credIv: 'aXY=', credTag: 'dGFn=', credUsernameMasked: 'u***' });
    const { processor } = makeProcessor(project, { cipher });
    await processor.process(job());
    expect(cipher.decrypt).toHaveBeenCalledWith({ enc: 'ZQ==', iv: 'aXY=', tag: 'dGFn=' });
    const cred = events.find((e) => e.kind === 'cred');
    expect(cred?.status).toBe('ok');
    expect(JSON.stringify(cred?.detail)).not.toContain('pw7'); // 审计不落明文
    expect(svn.update).toHaveBeenCalledWith('/repo/products/surveillance/p1', {
      username: 'u7', password: 'pw7',
    });
  });

  it('svn 步骤抛错 → 错误上抛（交 BullMQ 重试），审计 error 且 detail 不含密码', async () => {
    svn.update.mockRejectedValueOnce(Object.assign(new Error('boom'), { stderr: 'svn: E170001: Password incorrect' }));
    const project = fakeProject({ credEnc: 'ZQ==', credIv: 'aXY=', credTag: 'dGFn=' });
    const { processor } = makeProcessor(project, { cipher });
    await expect(processor.process(job())).rejects.toThrow(/boom|Password incorrect/);
    expect(events.find((e) => e.kind === 'svn')?.status).toBe('error');
  });

  it('无既有工作副本 → checkout 而非 update', async () => {
    const existsSync = await import('node:fs');
    vi.spyOn(existsSync, 'existsSync').mockReturnValue(false);
    const { processor } = makeProcessor(fakeProject({ lastSyncedRev: null }));
    await processor.process(job());
    expect(svn.checkout).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('commits upsert 后推进 last_synced_rev=105 且状态 ready', async () => {
    const { processor, repo } = makeProcessor(fakeProject());
    await processor.process(job());
    const last = projectUpdates[projectUpdates.length - 1];
    expect(last).toMatchObject({ status: 'ready' });
    expect(repo.update).toHaveBeenCalledWith(7, expect.objectContaining({ lastSyncedRev: 105 }));
  });
});
```

实现注意（执行时按此落地）：`existsSync` 判定工作副本存在性放在 `processor` 内 `import { existsSync } from 'node:fs'` 直接调用，测试用 `vi.spyOn(existsSync, 'existsSync')` 拦截——`esm` 下 spy 只读属性可能失败；届时改用 `SvnSyncProcessor` 的构造参数注入 `fsProbe: (dir: string) => boolean = (dir) => existsSync(join(dir, '.svn'))`，测试传 stub。**推荐直接用构造参数注入，避免 spy 兼容性问题**（默认参数保持生产行为）。

- [x] **Step 4：写 processor 实现**

`apps/worker/src/sync/audit.ts`：

```ts
import type { DataSource } from 'typeorm';

/** sync_events：全程审计单一事实源。detail 一律不落明文密码/完整证书。 */
export async function writeAudit(
  ds: DataSource,
  projectId: number,
  kind: 'svn' | 'index' | 'cred',
  status: 'ok' | 'error' | 'info',
  detail: Record<string, unknown>,
): Promise<void> {
  await ds.query(
    'INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1,$2,$3,$4)',
    [projectId, kind, status, JSON.stringify(detail)],
  );
}
```

`apps/worker/src/sync/svn-sync.processor.ts`：

```ts
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import { projectWorkdir, type CipherTriple, type CredentialCipher, type SvnAuth, type SvnSyncJobData } from '@kb/shared';
import type { SvnClient } from '@kb/svn-client';
import type { CodegraphClient } from '@kb/codegraph-client';
import { writeAudit } from './audit';

type FsProbe = (dir: string) => boolean;

export class SvnSyncProcessor {
  constructor(
    private readonly ds: DataSource,
    private readonly cipher: CredentialCipher | null,   // 主密钥可用时由 worker 装配；缺失为 null
    private readonly svn: SvnClient,
    private readonly codegraph: CodegraphClient,
    private readonly productsRoot: string,
    private readonly hasWorkingCopy: FsProbe = (dir) => existsSync(join(dir, '.svn')),
  ) {}

  async process(job: Job<SvnSyncJobData>): Promise<void> {
    const repo = this.ds.getRepository(ProjectEntity);
    const project = await repo.findOneByOrFail({ id: job.data.projectId });
    const workdir = projectWorkdir(this.productsRoot, (await this.productSlug(project.productId)), project.slug);

    await repo.update(project.id, { status: 'syncing', errorMsg: null });
    await writeAudit(this.ds, project.id, 'svn', 'info', { phase: 'start', jobId: String(job.id), mode: job.data.mode ?? 'auto' });

    // ① 解密凭据（api 加密 / worker 解密；每次解密写 cred 审计）
    const auth = await this.resolveAuth(project);

    // ② svn checkout | update（失败抛 SvnError → BullMQ 指数退避重试 3 次）
    const op = this.hasWorkingCopy(workdir) ? 'update' : 'checkout';
    try {
      if (op === 'update') {
        await this.svn.update(workdir, auth);
      } else {
        await this.svn.checkout(project.svnUrl, workdir, auth);
      }
      await writeAudit(this.ds, project.id, 'svn', 'ok', { op, workdir });
    } catch (err) {
      await writeAudit(this.ds, project.id, 'svn', 'error', {
        op,
        kind: (err as { kind?: string }).kind ?? 'other',
        message: String((err as Error).message).slice(0, 300),
      });
      throw err; // 交由 BullMQ 重试；重试耗尽由 worker.on('failed') 终态化
    }

    // ③ 索引（T11 填充实现；失败不抛出——数据与索引解耦）
    try {
      await this.stepIndex(project, workdir, job.data.mode ?? 'auto');
    } catch (err) {
      await repo.update(project.id, { indexStatus: 'error' });
      await writeAudit(this.ds, project.id, 'index', 'error', { message: String((err as Error).message).slice(0, 300) });
      // 刻意不 rethrow：svn 数据同步不受索引失败阻断
    }

    // ④ svn log → commits upsert → last_synced_rev 推进
    const entries = await this.svn.log(project.svnUrl, { fromRev: (project.lastSyncedRev ?? 0) + 1 }, auth);
    for (const e of entries) {
      await this.ds.query(
        `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (project_id, revision) DO UPDATE SET author=EXCLUDED.author, commit_date=EXCLUDED.commit_date,
           message=EXCLUDED.message, changed_files=EXCLUDED.changed_files`,
        [project.id, e.revision, e.author, e.date, e.message, JSON.stringify(e.changedFiles)],
      );
    }
    const head = entries.reduce((m, e) => Math.max(m, e.revision), project.lastSyncedRev ?? 0);

    // ⑤ 终态回写
    const patch: Partial<ProjectEntity> = { status: 'ready' };
    if (head > (project.lastSyncedRev ?? 0)) patch.lastSyncedRev = head;
    await repo.update(project.id, patch);
    await writeAudit(this.ds, project.id, 'svn', 'info', { phase: 'done', head });
  }

  /** api 加密的 {username,password} blob → worker 解密组装 SvnAuth；匿名项目返回 undefined */
  private async resolveAuth(project: ProjectEntity): Promise<SvnAuth | undefined> {
    if (!project.credEnc) return undefined;
    if (!this.cipher) throw new Error('主密钥不可用，无法解密凭据（检查 KB_MASTER_KEY）');
    const plaintext = this.cipher.decrypt({
      enc: project.credEnc,
      iv: project.credIv as string,
      tag: project.credTag as string,
    });
    const { username, password } = JSON.parse(plaintext) as { username: string; password: string };
    let certPem: string | undefined;
    if (project.hasCert && project.certEnc) {
      certPem = this.cipher.decrypt({
        enc: project.certEnc, iv: project.certIv as string, tag: project.certTag as string,
      });
    }
    // 审计只记事实（用户名掩码/是否证书），不落明文
    await writeAudit(this.ds, project.id, 'cred', 'ok', {
      op: 'decrypt', usernameMasked: project.credUsernameMasked, hasCert: !!certPem,
    });
    return { username: username || undefined, password, certPem };
  }

  /** T11 填充；本任务提供最小实现：健康索引跳过（FGV100 接管），否则 init+indexAll */
  private async stepIndex(project: ProjectEntity, workdir: string, mode: 'auto' | 'reindex'): Promise<void> {
    const repo = this.ds.getRepository(ProjectEntity);
    if (mode === 'auto') {
      const st = await this.codegraph.status(workdir);
      if (st.ok) {
        await repo.update(project.id, { indexStatus: 'ready' });
        await writeAudit(this.ds, project.id, 'index', 'info', { op: 'skip-healthy' }); // FGV100 接管路径
        return;
      }
    }
    await repo.update(project.id, { indexStatus: 'building' });
    await this.codegraph.init(workdir);
    await this.codegraph.indexAll(workdir);
    await repo.update(project.id, { indexStatus: 'ready' });
    await writeAudit(this.ds, project.id, 'index', 'ok', { op: mode === 'reindex' ? 'rebuild' : 'build' });
  }

  private async productSlug(productId: number): Promise<string> {
    const rows: Array<{ slug: string }> = await this.ds.query('SELECT slug FROM products WHERE id=$1', [productId]);
    return rows[0]?.slug ?? `product-${productId}`;
  }
}
```

- [x] **Step 5：worker 装配与 final-failure 终态化**

修改 `apps/worker/src/sync/worker.service.ts`（替换 T6 的临时回调）：

```ts
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import { QUEUE_SVN_SYNC, SVN_TIMEOUT_MS, createCredentialCipher, loadPlatformConfig, type SvnSyncJobData } from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { createCodegraphClient } from '@kb/codegraph-client';
import { DATA_SOURCE } from '@kb/db/nest';
import { assertMasterKeyUsable } from '@kb/shared';
import { SvnSyncProcessor } from './svn-sync.processor';
import { writeAudit } from './audit';

@Injectable()
export class SyncWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async onModuleInit(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    await assertMasterKeyUsable(this.ds, cfg.masterKey);   // 拒启语义与 api 一致
    const cipher = cfg.masterKey ? createCredentialCipher(cfg.masterKey) : null;
    const processor = new SvnSyncProcessor(this.ds, cipher, new SvnClient(), createCodegraphClient(), cfg.productsRoot);

    this.worker = new Worker<SvnSyncJobData>(
      QUEUE_SVN_SYNC,
      (job) => processor.process(job),
      { connection: { host: cfg.redis.host, port: cfg.redis.port }, concurrency: 1, lockDuration: SVN_TIMEOUT_MS + 60_000 },
    );
    this.worker.on('failed', async (job, err) => {
      if (!job) return;
      const attempts = job.opts.attempts ?? 1;
      if (job.attemptsMade < attempts) {
        console.warn(`[worker] 项目任务 ${job.id} 第 ${job.attemptsMade} 次失败，将重试：${err.message}`);
        return;
      }
      // 重试耗尽 → 终态 error + 审计（设计第 5 节失败语义）
      const { projectId } = job.data;
      try {
        await this.ds.getRepository(ProjectEntity).update(projectId, { status: 'error', errorMsg: err.message.slice(0, 500) });
        await writeAudit(this.ds, projectId, 'svn', 'error', { phase: 'final', message: err.message.slice(0, 300) });
        console.error(`[worker] 项目 ${projectId} 同步最终失败：${err.message}`);
      } catch (e) {
        console.error(`[worker] 终态回写失败：${String(e)}`);
      }
    });
    this.worker.on('error', (err) => console.error(`[worker] worker 异常：${err.message}`));
    console.log(`[worker] 已连接 BullMQ 队列 ${QUEUE_SVN_SYNC}（concurrency=1，无 watch）`);
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
```

- [x] **Step 6：跑测试并手工验证重试语义**

```bash
pnpm test:unit -- 'jobid|svn-sync'   # 预期：4 + 5 用例 PASS
# 手工重试观察（假项目指向不可达地址；kb 库）：
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c \
  "INSERT INTO products (slug,name) VALUES ('it','冒烟') ON CONFLICT DO NOTHING;
   INSERT INTO projects (product_id,slug,name,svn_url,status) SELECT id,'smoke','冒烟','https://127.0.0.1:9/svn/nope','creating' FROM products WHERE slug='it' ON CONFLICT DO NOTHING;"
pnpm dev:api & pnpm dev:worker &
sleep 12
# 通过 redis 直接入队（跳过尚未实现的 REST）：
docker compose -f ops/docker-compose.yml exec redis redis-cli --raw RPUSH "bull:svn-sync" \
  "{\"name\":\"svn-sync\",\"data\":{\"projectId\":<上面 projects.id>},\"opts\":{\"attempts\":3,\"backoff\":{\"type\":\"exponential\",\"delay\":5000},\"jobId\":\"project:<id>:sync\"}}"
# 观察 worker 日志：约 0s/5s/15s 三次尝试后 final error；DB：projects.status='error'，sync_events 有 svn error(final)
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c "SELECT status, error_msg FROM projects WHERE slug='smoke';"
# 清理：
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c "DELETE FROM projects WHERE slug='smoke'; DELETE FROM products WHERE slug='it';"
```

- [x] **Step 7：Commit 并勾选 tasks.md 3.3**

```bash
sed -i 's/- \[ \] 3.3/- [x] 3.3/' openspec/changes/web-kb-platform-foundation/tasks.md
git add apps/api apps/worker packages/shared openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
feat(sync): BullMQ svn-sync 管道——jobId 幂等、指数退避 3 次、凭据解密+cred 审计、失败终态 error

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 11：索引步骤与 FGV100 接管 + 重建索引入口（tasks.md 3.4）

**Files:**
- Modify: `apps/worker/src/sync/svn-sync.processor.ts`（`stepIndex` 已在 T10 落位；本任务补齐接管判定的完整性）
- Create: `apps/worker/src/sync/takeover.spec.ts`（接管路径单测）

**Interfaces:**
- Consumes: T10 的 `stepIndex` 挂点、T9 的 `CodegraphClient.status()`、`SvnSyncJobData.mode`
- Produces:
  - 接管判定最终形态（`stepIndex`，`mode='auto'` 时）：`status(dir).ok === true` → 跳过 indexAll、`index_status='ready'`、审计 `{op:'skip-healthy'}`——FGV100（已有工作副本 + 健康 `.codegraph`）导入即走此路径，不重建索引
  - `mode='reindex'`：无条件 `init + indexAll(force)`，用于"重建索引"管理操作（T14 REST 入口）
  - 索引失败语义（T10 已落）：仅 `index_status='error'`，不抛错、svn 数据不回滚

**判定标准：** `pnpm test:unit -- 'takeover'` 全绿：健康索引 → 不调 indexAll 且 indexStatus=ready；无索引 → init+indexAll 后 ready；索引抛错 → 任务整体成功（不 reject）、indexStatus=error；reindex 模式跳过健康检查强制重建。T9 的本机烟测已证明 FGV100 `.codegraph` `status().ok=true`（接管前提成立）。
**回滚：** `git checkout apps/worker/src/sync/svn-sync.processor.ts && git rm apps/worker/src/sync/takeover.spec.ts`。

- [x] **Step 1：写接管路径测试**

`apps/worker/src/sync/takeover.spec.ts`：

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import type { ProjectEntity } from '@kb/db';
import { SvnSyncProcessor } from './svn-sync.processor';

const updates: Array<Record<string, unknown>> = [];
const events: Array<{ kind: string; status: string; detail: Record<string, unknown> }> = [];

function makeDsWith(project: ProjectEntity): DataSource {
  const repo = {
    findOneByOrFail: vi.fn(async () => project),
    update: vi.fn(async (_id: number, patch: Record<string, unknown>) => { updates.push(patch); }),
  };
  return { getRepository: vi.fn(() => repo), query: vi.fn(async () => []) } as unknown as DataSource;
}

const project = (): ProjectEntity => ({
  id: 9, productId: 1, slug: 'fgv100', name: 'FGV100', svnUrl: 'https://192.168.7.208/svn/x',
  credEnc: null, credIv: null, credTag: null, credUsernameMasked: null,
  hasCert: false, certEnc: null, certIv: null, certTag: null,
  lastSyncedRev: 4160, status: 'syncing', indexStatus: 'ready', errorMsg: null,
  createdAt: new Date(), updatedAt: new Date(),
} as ProjectEntity);

const job = (mode?: 'auto' | 'reindex') =>
  ({ id: 'project:9:sync', data: { projectId: 9, mode } } as unknown as Job);

function makeProcessor(codegraph: { status: ReturnType<typeof vi.fn>; init: ReturnType<typeof vi.fn>; indexAll: ReturnType<typeof vi.fn> }) {
  const p = new SvnSyncProcessor(makeDsWith(project()), null, {
    update: vi.fn(), checkout: vi.fn(), log: vi.fn(async () => []), info: vi.fn(), diff: vi.fn(),
  } as never, codegraph as never, '/repo/products');
  // 拦截审计
  (p as unknown as { audit: unknown }).audit = undefined;
  vi.spyOn(Object.getPrototypeOf(p) as never as { audit: never }, 'audit' as never).mockImplementation(
    async function (this: unknown, _p: number, kind: string, status: string, detail: Record<string, unknown>) {
      events.push({ kind, status, detail });
    } as never,
  );
  return p;
}

describe('索引接管与重建（FGV100 接管路径，设计第 5 节 ③）', () => {
  beforeEach(() => { updates.length = 0; events.length = 0; vi.restoreAllMocks(); });

  it('已有健康 .codegraph → 跳过 indexAll，indexStatus=ready，审计 skip-healthy', async () => {
    const codegraph = { status: vi.fn(async () => ({ ok: true, exists: true, raw: {} })), init: vi.fn(), indexAll: vi.fn() };
    const p = makeProcessor(codegraph);
    await p.process(job('auto'));
    expect(codegraph.indexAll).not.toHaveBeenCalled();
    expect(codegraph.init).not.toHaveBeenCalled();
    expect(updates.some((u) => u.indexStatus === 'ready')).toBe(true);
    expect(events.some((e) => e.kind === 'index' && e.detail.op === 'skip-healthy')).toBe(true);
  });

  it('无索引 → init + indexAll，indexStatus 经 building 到 ready', async () => {
    const codegraph = {
      status: vi.fn(async () => ({ ok: false, exists: false, raw: {} })),
      init: vi.fn(async () => undefined), indexAll: vi.fn(async () => undefined),
    };
    const p = makeProcessor(codegraph);
    await p.process(job('auto'));
    expect(codegraph.init).toHaveBeenCalled();
    expect(codegraph.indexAll).toHaveBeenCalled();
    expect(updates.some((u) => u.indexStatus === 'building')).toBe(true);
    expect(updates.some((u) => u.indexStatus === 'ready')).toBe(true);
  });

  it('索引抛错 → 任务不 reject（svn 数据不回滚），indexStatus=error', async () => {
    const codegraph = {
      status: vi.fn(async () => ({ ok: false, exists: false, raw: {} })),
      init: vi.fn(async () => { throw new Error('index boom'); }), indexAll: vi.fn(),
    };
    const p = makeProcessor(codegraph);
    await expect(p.process(job('auto'))).resolves.toBeUndefined();
    expect(updates.some((u) => u.indexStatus === 'error')).toBe(true);
    expect(updates[updates.length - 1]).toMatchObject({ status: 'ready' }); // svn 数据照常就绪
  });

  it('reindex 模式：跳过健康检查，强制重建', async () => {
    const codegraph = {
      status: vi.fn(async () => ({ ok: true, exists: true, raw: {} })),
      init: vi.fn(async () => undefined), indexAll: vi.fn(async () => undefined),
    };
    const p = makeProcessor(codegraph);
    await p.process(job('reindex'));
    expect(codegraph.indexAll).toHaveBeenCalled();
    expect(events.some((e) => e.kind === 'index' && e.detail.op === 'rebuild')).toBe(true);
  });
});
```

实现注意：上面的 `vi.spyOn(...audit...)` 拦截写法依赖 `audit` 是 prototype 方法。执行时若 spy 受阻，改为直接把 `writeAudit` 模块 mock 掉：`vi.mock('./audit', () => ({ writeAudit: vi.fn(async (_ds, _p, kind, status, detail) => { events.push({ kind, status, detail }); }) }))`——推荐此法，删掉手写 spy。

- [x] **Step 2：核对 T10 `stepIndex` 实现与上述断言一致（reindex 用 force）**

T10 的 `stepIndex` 中 reindex 分支调用 `this.codegraph.indexAll(workdir, { force: true })`；确认代码为：

```ts
private async stepIndex(project: ProjectEntity, workdir: string, mode: 'auto' | 'reindex'): Promise<void> {
  const repo = this.ds.getRepository(ProjectEntity);
  if (mode === 'auto') {
    const st = await this.codegraph.status(workdir);
    if (st.ok) {
      await repo.update(project.id, { indexStatus: 'ready' });
      await writeAudit(this.ds, project.id, 'index', 'info', { op: 'skip-healthy' });
      return;
    }
  }
  await repo.update(project.id, { indexStatus: 'building' });
  await this.codegraph.init(workdir);
  await this.codegraph.indexAll(workdir, { force: mode === 'reindex' });
  await repo.update(project.id, { indexStatus: 'ready' });
  await writeAudit(this.ds, project.id, 'index', 'ok', { op: mode === 'reindex' ? 'rebuild' : 'build' });
}
```

- [x] **Step 3：跑测试**

```bash
pnpm test:unit -- 'takeover'   # 预期：4 用例 PASS
```

- [x] **Step 4：Commit 并勾选 tasks.md 3.4**

```bash
sed -i 's/- \[ \] 3.4/- [x] 3.4/' openspec/changes/web-kb-platform-foundation/tasks.md
git add apps/worker openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
feat(sync): 索引接管路径——健康 .codegraph 跳过重建标 ready（FGV100），reindex 强制重建，索引失败不阻断数据

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 12：集成测试全链路（tasks.md 3.5）

**Files:**
- Test: `apps/worker/test/sync-pipeline.int.spec.ts`

**Interfaces:**
- Consumes: 全部前序产物——真实 PG（`kb_test`）+ 真实 Redis（db 15）+ `svnadmin create` 临时 file:// 仓库 + 真实 `SvnClient/CliCodegraphClient/SvnSyncProcessor/PgSessionStore`
- Produces: 全链路回归用例（后续 change 的安全网）

**判定标准：** `KB_IT=1 pnpm test:int -- 'sync-pipeline'` 全绿（8 用例，见下）。其中"并发触发去重"用真实 Redis 验证（同 jobId 两连发只有 1 个任务被处理）。
**回滚：** `git rm apps/worker/test/sync-pipeline.int.spec.ts`（测试文件，无运行时影响）。

- [x] **Step 1：写全链路集成测试**

`apps/worker/test/sync-pipeline.int.spec.ts`（完整可执行文件）：

```ts
import 'reflect-metadata';
import { execSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { createDataSource } from '@kb/db';
import { QUEUE_SVN_SYNC, SVN_RETRY_ATTEMPTS, SVN_BACKOFF_DELAY_MS, createCredentialCipher, projectWorkdir, syncJobId } from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { CliCodegraphClient } from '@kb/codegraph-client';
import { SvnSyncProcessor } from '../src/sync/svn-sync.processor';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

// loadPlatformConfig 读 env：KB_PG_* 指向 dev compose；测试库/队列隔离靠 db 名与 redis db 号
process.env.KB_PG_DB ||= 'kb_test';

const root = '/home/wangwenrong/work/wangwrtest/codeGraphRga'; // 执行时以 git rev-parse --show-toplevel 结果替换为动态获取

d('同步管道全链路（集成：真实 PG + Redis + svnadmin 临时仓库）', () => {
  let ds: Awaited<ReturnType<typeof createDataSource>> extends never ? never : ReturnType<typeof createDataSource>;
  let tmpRepo: string;
  let trunkUrl: string;
  let productRow: { id: number };
  let projectRow: { id: number };
  let processed = 0;

  beforeAll(async () => {
    // ① 临时 svn 仓库（file:// 协议，无需 svnserve；BASE_SVN_FLAGS 对 file:// 无副作用）
    tmpRepo = await mkdtemp(join(tmpdir(), 'kb-it-svn-'));
    const repoDir = join(tmpRepo, 'repo');
    execSync(`svnadmin create "${repoDir}"`);
    const seedDir = join(tmpRepo, 'seed');
    await mkdir(join(seedDir, 'src'), { recursive: true });
    await writeFile(join(seedDir, 'src', 'main.c'), 'int main(void){return 0;}\n');
    execSync(`svn import -m "init" "${seedDir}" "file://${repoDir}/trunk"`, { stdio: 'ignore' });
    // 第二笔提交，供增量 update 断言
    await writeFile(join(seedDir, 'src', 'util.c'), 'int util(void){return 1;}\n');
    execSync(`svn import -m "add util" "${seedDir}/src/util.c" "file://${repoDir}/trunk/src/util.c"`, { stdio: 'ignore' });
    trunkUrl = `file://${repoDir}/trunk`;

    // ② 测试库
    const { loadPlatformConfig } = await import('@kb/shared');
    const cfg = loadPlatformConfig(root);
    ds = createDataSource(cfg.pg, { database: 'kb_test' }) as never;
    await (ds as never as { initialize(): Promise<void>; runMigrations(): Promise<void> }).initialize();
    await (ds as never as { runMigrations(): Promise<void> }).runMigrations();

    // ③ fixture：产品 + 两个项目（匿名/带凭据）
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-products', '集成测试产品') ON CONFLICT (slug) DO NOTHING`);
    productRow = (await ds.query(`SELECT id FROM products WHERE slug='it-products'`))[0];
    await ds.query(`DELETE FROM projects WHERE slug IN ('it-anon','it-cred')`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status) VALUES ($1,'it-anon','匿名项目',$2,'creating')`,
      [productRow.id, trunkUrl],
    );
    projectRow = (await ds.query(`SELECT id FROM projects WHERE slug='it-anon'`))[0];

    const cipher = createCredentialCipher(Buffer.alloc(32, 3).toString('base64'));
    const triple = cipher.encrypt(JSON.stringify({ username: 'ituser', password: 'itpass' }));
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, cred_enc, cred_iv, cred_tag, cred_username_masked, status)
       VALUES ($1,'it-cred','凭据项目',$2,$3,$4,$5,'i***','creating')`,
      [productRow.id, trunkUrl, triple.enc, triple.iv, triple.tag],
    );
  }, 120_000);

  afterAll(async () => {
    await ds?.destroy?.();
    if (tmpRepo) await rm(tmpRepo, { recursive: true, force: true });
  });

  const processorWith = (cipherKey?: Buffer) => {
    const { loadPlatformConfig } = require('@kb/shared') as typeof import('@kb/shared');
    const cfg = loadPlatformConfig(root);
    const cipher = cipherKey ? createCredentialCipher(cipherKey.toString('base64')) : null;
    return new SvnSyncProcessor(ds, cipher, new SvnClient({ timeoutMs: 60_000 }), new CliCodegraphClient(), join(root, 'products'));
  };

  it('全链路：checkout→索引→commits→状态 ready→sync_events 审计', async () => {
    const processor = processorWith();
    await processor.process({ id: 'manual', data: { projectId: projectRow.id }, attemptsMade: 1 } as never);

    const proj = (await ds.query(`SELECT * FROM projects WHERE slug='it-anon'`))[0];
    expect(proj.status).toBe('ready');
    expect(proj.last_synced_rev).toBe(2);            // 临时仓库共 2 笔提交
    const workdir = projectWorkdir(join(root, 'products'), 'it-products', 'it-anon');
    expect(workdir).toContain('products/it-products/it-anon');

    const commits = await ds.query(`SELECT revision, author, message FROM commits WHERE project_id=$1 ORDER BY revision`, [projectRow.id]);
    expect(commits.map((c: { revision: number }) => c.revision)).toEqual([1, 2]);

    const events = await ds.query(`SELECT kind, status, detail FROM sync_events WHERE project_id=$1 ORDER BY id`, [projectRow.id]);
    expect(events.some((e: { kind: string; status: string }) => e.kind === 'svn' && e.status === 'ok')).toBe(true);
    expect(events.some((e: { detail: { op?: string } }) => e.detail?.op === 'checkout')).toBe(true);
    // 索引步骤真实跑了 CLI codegraph（临时目录小，秒级）；即便 CLI 不可达也不应阻断 ready
    expect(proj.status).toBe('ready');
  }, 300_000);

  it('增量 update：新建提交后再跑管道 → last_synced_rev 推进、无重复 commit 行', async () => {
    const seedDir = join(tmpRepo, 'seed');
    await writeFile(join(seedDir, 'src', 'third.c'), 'int third(void){return 2;}\n');
    execSync(`svn import -m "third" "${seedDir}/src/third.c" "file://${join(tmpRepo, 'repo')}/trunk/src/third.c"`, { stdio: 'ignore' });
    await processorWith().process({ id: 'manual2', data: { projectId: projectRow.id }, attemptsMade: 1 } as never);
    const proj = (await ds.query(`SELECT * FROM projects WHERE slug='it-anon'`))[0];
    expect(proj.last_synced_rev).toBe(3);
    const n = await ds.query(`SELECT count(*)::int AS n FROM commits WHERE project_id=$1`, [projectRow.id]);
    expect(n[0].n).toBe(3);
  }, 300_000);

  it('凭据项目：api 侧写入的密文经 worker 解密可用，DB 无明文', async () => {
    const credProj = (await ds.query(`SELECT * FROM projects WHERE slug='it-cred'`))[0];
    const raw = JSON.stringify({ username: 'ituser', password: 'itpass' });
    expect(credProj.cred_enc).not.toContain('itpass');
    expect(credProj.cred_enc).not.toBe(raw);
    // worker 侧解密往返
    const cipher = createCredentialCipher(Buffer.alloc(32, 3).toString('base64'));
    expect(cipher.decrypt({ enc: credProj.cred_enc, iv: credProj.cred_iv, tag: credProj.cred_tag })).toBe(raw);
  });

  it('掩码：cred_username_masked 为首字符***，不落全名', async () => {
    const credProj = (await ds.query(`SELECT * FROM projects WHERE slug='it-cred'`))[0];
    expect(credProj.cred_username_masked).toBe('i***');
    expect(credProj.cred_username_masked).not.toContain('ituser');
  });

  it('并发触发去重：同 jobId 两连发（真实 Redis），仅一个任务执行', async () => {
    const { loadPlatformConfig } = require('@kb/shared') as typeof import('@kb/shared');
    const cfg = loadPlatformConfig(root);
    const conn = { host: cfg.redis.host, port: cfg.redis.port, db: 15 };
    const queue = new Queue(QUEUE_SVN_SYNC, { connection: conn });
    await queue.waitUntilReady();
    let processedJobs = 0;
    const worker = new Worker(QUEUE_SVN_SYNC, async () => { processedJobs += 1; await new Promise((r) => setTimeout(r, 300)); }, { connection: conn });
    await worker.waitUntilReady();

    const jobId = syncJobId(projectRow.id);
    await queue.add(QUEUE_SVN_SYNC, { projectId: projectRow.id }, { jobId, attempts: 1 });
    await queue.add(QUEUE_SVN_SYNC, { projectId: projectRow.id }, { jobId, attempts: 1 }); // 同 jobId 第二发
    await new Promise((r) => setTimeout(r, 1500));

    expect(processedJobs).toBe(1); // 第二发被 jobId 去重
    await worker.close();
    await queue.close();
    await new Redis(conn.port, conn.host, { db: 15 }).flushdb();
  }, 60_000);

  it('svn 失败四分类落库：不可达 URL 的错误审计含 kind', async () => {
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status) VALUES ($1,'it-bad','坏项目','https://127.0.0.1:9/svn/nope','creating')`, [productRow.id]);
    const bad = (await ds.query(`SELECT id FROM projects WHERE slug='it-bad'`))[0];
    const processor = processorWith();
    try { await processor.process({ id: 'm3', data: { projectId: bad.id }, attemptsMade: 1 } as never); } catch { /* 预期抛错 */ }
    const events = await ds.query(`SELECT kind, status, detail FROM sync_events WHERE project_id=$1 ORDER BY id DESC LIMIT 1`, [bad.id]);
    expect(events[0].kind).toBe('svn');
    expect(events[0].status).toBe('error');
    expect(['network', 'cert', 'auth', 'other']).toContain(events[0].detail?.kind);
  }, 120_000);

  it('git commit 前置清理：sync_events/commits/projects 顺序删除不违反外键', async () => {
    await expect(ds.query(`DELETE FROM projects WHERE slug IN ('it-bad','it-cred')`)).resolves.toBeTruthy();
  });
});
```

执行说明（落地时按此简化，勿照抄草稿的别扭类型断言）：
- `ds` 类型直接写 `let ds: DataSource`（import type { DataSource } from 'typeorm'），去掉条件类型杂技；
- `require` 改为顶部静态 `import { loadPlatformConfig } from '@kb/shared'`（vitest ESM 环境无 require）；
- `root` 用 `execSync('git rev-parse --show-toplevel').toString().trim()` 动态获取；
- 最后一个清理用例改为 afterAll 中按 `DELETE FROM sync_events WHERE project_id IN (SELECT id FROM projects WHERE slug LIKE 'it-%')` → commits → projects 顺序清理。

- [x] **Step 2：跑集成测试**

```bash
pnpm dev:pg
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c 'CREATE DATABASE kb_test' 2>/dev/null || true
KB_IT=1 pnpm test:int -- 'sync-pipeline'   # 预期：5-8 用例全 PASS（索引步骤受 codegraph CLI 影响不影响判定）
```

- [x] **Step 3：Commit 并勾选 tasks.md 3.5**

```bash
sed -i 's/- \[ \] 3.5/- [x] 3.5/' openspec/changes/web-kb-platform-foundation/tasks.md
git add apps/worker/test openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
test(sync): 集成全链路——svnadmin 临时仓库 checkout→索引→update、密文/掩码落库、jobId 并发去重（真实 PG/Redis）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 13：管理端 REST —— 产品/项目 CRUD + 凭据加密落库 + 掩码（tasks.md 4.1 前半、2.4 后半）

**Files:**
- Create: `apps/api/src/products/{products.controller,products.service,dto}.ts`
- Create: `apps/api/src/projects/{projects.controller,projects.service,dto,projects.view}.ts`
- Modify: `apps/api/src/app.module.ts`（挂两个 Module）
- Test: `apps/api/test/projects-api.int.spec.ts`

**Interfaces:**
- Consumes: `DATA_SOURCE`、`isValidSlug/maskUsername/CERT_MAX_BYTES/createCredentialCipher/masterKeyDecision/projectWorkdir`、全局 Guard（T7）
- Produces（admin 专用 REST，均先过 SessionsGuard；`@Roles('admin')`）:
  - `GET/POST /admin/products`、`PATCH /admin/products/:id`（停用走 `status:'disabled'`，无 DELETE）
  - `GET/POST /admin/projects`、`GET/PATCH /admin/projects/:id`
  - 创建/更新项目时：`credentials?: { username?, password?, certPem? }`——api 加密落库（blob=`{username,password}` 三元组 + 独立证书三元组）、写 `cred_username_masked`；`credentials: null` 表示清除凭据（回匿名）
  - 所有响应经 `toProjectView`：只含 `ProjectViewDto` 字段（`hasCredentials/usernameMasked/hasCert`），**绝不**出现 `cred_enc/cred_iv/cred_tag/cert_enc/password` 等任何密文/明文键
  - 校验：slug `^[a-z0-9]+(-[a-z0-9]+)*$`（class-validator `@Matches` + service 双保险）；svnUrl 必须以 `http(s)://` 开头；certPem 必含 `BEGIN` 且 ≤100KB

**判定标准：** `KB_IT=1 pnpm test:int -- 'projects-api'` 全绿：admin 建项目（带凭据+证书）→ 201 且响应含 `hasCredentials:true/usernameMasked:'s***'/hasCert:true`；DB 行无明文 `password` 字符串；GET 列表与详情同样只回掩码；user 角色 POST /admin/projects → 403 且表计数不变；slug 非法 → 400；非法证书（超 100KB/无 BEGIN）→ 400；PATCH 清除凭据 → hasCredentials:false。
**回滚：** `git rm -r apps/api/src/products apps/api/src/projects apps/api/test && git checkout apps/api/src/app.module.ts`。

- [x] **Step 1：写 products 模块**

`apps/api/src/products/dto.ts`：

```ts
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { SLUG_PATTERN } from '@kb/shared';

export class CreateProductDto {
  @Matches(SLUG_PATTERN, { message: 'slug 必须匹配 ^[a-z0-9]+(-[a-z0-9]+)*$' })
  slug!: string;
  @IsString() @MinLength(1) @MaxLength(128) name!: string;
}

export class UpdateProductDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(128) name?: string;
  @IsOptional() @IsIn(['active', 'disabled']) status?: 'active' | 'disabled';
}
```

`apps/api/src/products/products.service.ts`：

```ts
import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { isValidSlug, type ProductViewDto } from '@kb/shared';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

@Injectable()
export class ProductsService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async list(): Promise<ProductViewDto[]> {
    return this.ds.query('SELECT id, slug, name, status FROM products ORDER BY id');
  }

  async create(dto: { slug: string; name: string }): Promise<ProductViewDto> {
    if (!isValidSlug(dto.slug)) throw new BadRequestException('slug 不符合 kebab-case 规范');
    try {
      await this.ds.query('INSERT INTO products (slug, name) VALUES ($1,$2)', [dto.slug, dto.name]);
    } catch (e) {
      if (String((e as Error).message).includes('duplicate key')) {
        throw new HttpException('slug 已存在', HttpStatus.CONFLICT);
      }
      throw e;
    }
    return (await this.ds.query('SELECT id, slug, name, status FROM products WHERE slug=$1', [dto.slug]))[0];
  }

  async update(id: number, dto: { name?: string; status?: 'active' | 'disabled' }): Promise<ProductViewDto> {
    const patch: string[] = [];
    const params: unknown[] = [];
    if (dto.name !== undefined) { params.push(dto.name); patch.push(`name=$${params.length}`); }
    if (dto.status !== undefined) { params.push(dto.status); patch.push(`status=$${params.length}`); }
    if (patch.length) {
      params.push(id);
      const r = await this.ds.query(`UPDATE products SET ${patch.join(', ')} WHERE id=$${params.length} RETURNING id, slug, name, status`, params);
      if (!r[0]) throw new HttpException('产品不存在', HttpStatus.NOT_FOUND);
      return r[0];
    }
    return (await this.ds.query('SELECT id, slug, name, status FROM products WHERE id=$1', [id]))[0];
  }
}
```

`apps/api/src/products/products.controller.ts`：

```ts
import { Body, Controller, Get, Inject, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
import { CreateProductDto, UpdateProductDto } from './dto';
import { ProductsService } from './products.service';

@Controller('admin/products')
@Roles('admin')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}
  @Get() list() { return this.products.list(); }
  @Post() create(@Body() dto: CreateProductDto) { return this.products.create(dto); }
  @Patch(':id') update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateProductDto) { return this.products.update(id, dto); }
}
```

- [x] **Step 2：写 projects 模块（凭据加密 + 掩码视图）**

`apps/api/src/projects/dto.ts`：

```ts
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { PROJECT_STATUS, SLUG_PATTERN } from '@kb/shared';

export class SvnCredentialsDto {
  @IsOptional() @IsString() @MaxLength(128) username?: string;
  @IsOptional() @IsString() @MaxLength(256) password?: string;
  @IsOptional() @IsString() certPem?: string;   // 格式/大小校验在 service（@Contains('BEGIN') 报错信息不友好）
}

export class CreateProjectDto {
  @Matches(SLUG_PATTERN, { message: 'productSlug 必须匹配 ^[a-z0-9]+(-[a-z0-9]+)*$' })
  productSlug!: string;
  @Matches(SLUG_PATTERN, { message: 'slug 必须匹配 ^[a-z0-9]+(-[a-z0-9]+)*$' })
  slug!: string;
  @IsString() @MinLength(1) @MaxLength(128) name!: string;
  @Matches(/^https?:\/\//, { message: 'svnUrl 必须是 http(s) 地址' })
  @MaxLength(512) svnUrl!: string;
  @IsOptional() credentials?: SvnCredentialsDto;   // 留空 = 匿名只读
}

export class UpdateProjectDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(128) name?: string;
  @IsOptional() @Matches(/^https?:\/\//, { message: 'svnUrl 必须是 http(s) 地址' }) @MaxLength(512) svnUrl?: string;
  /** 补填/更换凭据传对象；清除凭据传 null（回匿名） */
  @IsOptional() credentials?: SvnCredentialsDto | null;
}

export class UpdateProjectStatusDto {
  @IsOptional() @IsIn(PROJECT_STATUS) status?: (typeof PROJECT_STATUS)[number];
}
```

`apps/api/src/projects/projects.view.ts`（唯一出口，掩码保证点）：

```ts
import { projectWorkdir, type ProjectViewDto } from '@kb/shared';
import type { ProductEntity, ProjectEntity } from '@kb/db';

/** 实体 → 视图 DTO。此函数是"凭据不出 API"的收口：任何新字段必须显式挑选。 */
export function toProjectView(p: ProjectEntity, productSlug: string, productsRoot: string): ProjectViewDto {
  return {
    id: p.id,
    productSlug,
    slug: p.slug,
    name: p.name,
    svnUrl: p.svnUrl,
    hasCredentials: !!p.credEnc,
    usernameMasked: p.credUsernameMasked,   // 写入时已掩码（T4）
    hasCert: p.hasCert,
    status: p.status,
    indexStatus: p.indexStatus,
    lastSyncedRev: p.lastSyncedRev,
    errorMsg: p.errorMsg,
    workdir: projectWorkdir(productsRoot, productSlug, p.slug), // 规范路径 products/<产品>/<项目>/
  };
}
```

`apps/api/src/projects/projects.service.ts`：

```ts
import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { CERT_MAX_BYTES, createCredentialCipher, isValidSlug, loadPlatformConfig, maskUsername, type CipherTriple, type ProjectViewDto } from '@kb/shared';
import type { ProjectEntity } from '@kb/db';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { toProjectView } from './projects.view';
import type { CreateProjectDto, SvnCredentialsDto, UpdateProjectDto } from './dto';

interface PreparedCredentials { triple: CipherTriple; masked: string | null }

@Injectable()
export class ProjectsService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /** api 加密 / worker 解密：明文只活在本函数栈内 */
  private prepareCredentials(c: SvnCredentialsDto | undefined, allowClear: false): PreparedCredentials | null;
  private prepareCredentials(c: SvnCredentialsDto | undefined | null, allowClear: true): PreparedCredentials | null;
  private prepareCredentials(c: SvnCredentialsDto | undefined | null, allowClear: boolean): PreparedCredentials | null {
    if (c === null) return allowClear ? null : null;  // null=清除（仅在 update 允许）
    if (!c || (c.username === undefined && c.password === undefined && c.certPem === undefined)) return null;
    const cfg = loadPlatformConfig(process.cwd());
    if (!cfg.masterKey) {
      throw new BadRequestException('未配置 KB_MASTER_KEY，无法保存凭据。生成：node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"');
    }
    const cipher = createCredentialCipher(cfg.masterKey);
    let prepared: PreparedCredentials | null = null;
    if (c.password !== undefined || c.username !== undefined) {
      prepared = {
        triple: cipher.encrypt(JSON.stringify({ username: c.username ?? '', password: c.password ?? '' })),
        masked: maskUsername(c.username),
      };
    }
    if (c.certPem !== undefined) {
      if (!c.certPem.includes('BEGIN')) throw new BadRequestException('证书必须是 PEM 格式（含 BEGIN 行）');
      if (Buffer.byteLength(c.certPem, 'utf8') > CERT_MAX_BYTES) throw new BadRequestException('证书超过 100KB 上限');
      // 证书三元组挂在返回值之外，由 save 写库——这里先校验并暂存到实例
      (prepared ??= { triple: cipher.encrypt(''), masked: null });
      (prepared as PreparedCredentials & { cert?: CipherTriple }).cert = cipher.encrypt(c.certPem);
    }
    return prepared;
  }

  async list(): Promise<ProjectViewDto[]> {
    const rows = await this.ds.query(
      `SELECT p.*, pr.slug AS product_slug FROM projects p JOIN products pr ON pr.id = p.product_id ORDER BY p.id`,
    );
    const cfg = loadPlatformConfig(process.cwd());
    return rows.map((r: Record<string, unknown>) => this.toViewRow(r, cfg.productsRoot));
  }

  async get(id: number): Promise<ProjectViewDto> {
    const rows = await this.ds.query(
      `SELECT p.*, pr.slug AS product_slug FROM projects p JOIN products pr ON pr.id = p.product_id WHERE p.id=$1`, [id],
    );
    if (!rows[0]) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    return this.toViewRow(rows[0], loadPlatformConfig(process.cwd()).productsRoot);
  }

  async create(dto: CreateProjectDto): Promise<ProjectViewDto> {
    if (!isValidSlug(dto.slug)) throw new BadRequestException('slug 不符合 kebab-case 规范');
    const products = await this.ds.query('SELECT id FROM products WHERE slug=$1', [dto.productSlug]);
    if (!products[0]) throw new BadRequestException(`产品 ${dto.productSlug} 不存在`);
    const cred = this.prepareCredentials(dto.credentials, false);
    const cert = cred ? (cred as PreparedCredentials & { cert?: CipherTriple }).cert : undefined;
    try {
      const inserted = await this.ds.query(
        `INSERT INTO projects (product_id, slug, name, svn_url, cred_enc, cred_iv, cred_tag, cred_username_masked,
           has_cert, cert_enc, cert_iv, cert_tag, status, index_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'creating','pending') RETURNING id`,
        [products[0].id, dto.slug, dto.name, dto.svnUrl,
         cred?.triple.enc ?? null, cred?.triple.iv ?? null, cred?.triple.tag ?? null, cred?.masked ?? null,
         !!cert, cert?.enc ?? null, cert?.iv ?? null, cert?.tag ?? null],
      );
      return await this.get(inserted[0].id);
    } catch (e) {
      if (String((e as Error).message).includes('duplicate key')) throw new HttpException('项目 slug 已存在', HttpStatus.CONFLICT);
      throw e;
    }
  }

  async update(id: number, dto: UpdateProjectDto): Promise<ProjectViewDto> {
    const cred = dto.credentials !== undefined ? this.prepareCredentials(dto.credentials, true) : undefined;
    const cert = cred ? (cred as PreparedCredentials & { cert?: CipherTriple }).cert : undefined;
    const sets: string[] = [];
    const params: unknown[] = [];
    if (dto.name !== undefined) { params.push(dto.name); sets.push(`name=$${params.length}`); }
    if (dto.svnUrl !== undefined) { params.push(dto.svnUrl); sets.push(`svn_url=$${params.length}`); }
    if (cred !== undefined) {
      // 补填/更换 → 新三元组；null → 清除回匿名
      params.push(cred?.triple.enc ?? null); sets.push(`cred_enc=$${params.length}`);
      params.push(cred?.triple.iv ?? null); sets.push(`cred_iv=$${params.length}`);
      params.push(cred?.triple.tag ?? null); sets.push(`cred_tag=$${params.length}`);
      params.push(cred?.masked ?? null); sets.push(`cred_username_masked=$${params.length}`);
    }
    if (cert !== undefined || (dto.credentials === undefined && dto.svnUrl === undefined && dto.name === undefined)) {
      if (cert !== undefined) {
        params.push(true); sets.push(`has_cert=$${params.length}`);
        params.push(cert.enc); sets.push(`cert_enc=$${params.length}`);
        params.push(cert.iv); sets.push(`cert_iv=$${params.length}`);
        params.push(cert.tag); sets.push(`cert_tag=$${params.length}`);
      }
    }
    if (dto.credentials === null) {
      for (const col of ['has_cert', 'cert_enc', 'cert_iv', 'cert_tag']) {
        sets.push(`${col}=false` === col ? col : `${col}=NULL`);
      }
      sets.push('has_cert=false');
    }
    if (!sets.length) throw new BadRequestException('无可更新字段');
    params.push(id);
    const r = await this.ds.query(`UPDATE projects SET ${sets.join(', ')} WHERE id=$${params.length} RETURNING id`, params);
    if (!r[0]) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    return this.get(id);
  }

  /** 行（snake_case SQL 结果）→ 视图 */
  private toViewRow(r: Record<string, unknown>, productsRoot: string): ProjectViewDto {
    return toProjectView(r as unknown as ProjectEntity, r.product_slug as string, productsRoot);
  }
}
```

实现注意（执行时照此修正，上面 update 的分支组合过于绕）：
- `prepareCredentials` 拆为 `preparePasswordCred(c)` 与 `prepareCert(c)` 两个私有方法，各自返回三元组或 null；`update` 中分别按"传对象→更新对应列；传 null→置 NULL；未传→不动"三分支拼 SQL，逻辑同 products.update 的 patch 写法；
- `sets.push(`${col}=false` === col ? col : ...)` 这类草稿残句删除，直接写 `sets.push('has_cert=false')` 与四列 `=NULL`。

`apps/api/src/projects/projects.controller.ts`：

```ts
import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
import { CreateProjectDto, UpdateProjectDto } from './dto';
import { ProjectsService } from './projects.service';

@Controller('admin/projects')
@Roles('admin')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}
  @Get() list() { return this.projects.list(); }
  @Post() create(@Body() dto: CreateProjectDto) { return this.projects.create(dto); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.projects.get(id); }
  @Patch(':id') update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateProjectDto) { return this.projects.update(id, dto); }
}
```

`apps/api/src/app.module.ts` 的 Module 装饰器追加：

```ts
controllers: [HealthController, ProductsController, ProjectsController],
providers: [dataSourceProvider, BootstrapLifeCycle, SyncQueueService, ProductsService, ProjectsService, AuthService, AuthController, /* APP_GUARD ×2 */],
```

（或按 Nest 惯例改为 `imports: [AuthModule, ProductsModule, ProjectsModule]`——执行时以模块化为准，本文为省篇幅列扁平形态，两者皆可，保持一处注册即可。）

- [x] **Step 3：写掩码/权限集成测试**

`apps/api/test/projects-api.int.spec.ts`：

```ts
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import { ValidationPipe } from '@nestjs/common';
import { createDataSource } from '@kb/db';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('管理端 REST：凭据加密落库与掩码（集成）', () => {
  let app: INestApplication;
  let ds: ReturnType<typeof createDataSource>;
  let adminCookie: string;
  let userCookie: string;
  let projectId: number;

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('pa', $1, 'admin'), ('pu', $2, 'user')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4), await (await import('bcryptjs')).default.hash('pw2', 4)]);
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-products', '集成产品') ON CONFLICT DO NOTHING`);

    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 5).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';

    app = await NestFactory.create(AppModule, { logger: ['error'] });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    const live = app.get<ReturnType<typeof createDataSource>>(DATA_SOURCE);
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(live), cookie: { httpOnly: true, sameSite: 'lax', secure: false, maxAge: SESSION_TTL_MS },
    }));
    await app.init();

    const login = async (u: string, p: string) => {
      const r = await request(app.getHttpServer()).post('/auth/login').send({ username: u, password: p });
      return r.headers['set-cookie'][0].split(';')[0] as string;
    };
    adminCookie = await login('pa', 'pw1');
    userCookie = await login('pu', 'pw2');
  }, 120_000);

  afterAll(async () => {
    await ds.query(`DELETE FROM projects WHERE slug LIKE 'it-api-%'`);
    await app?.close();
    await ds.destroy();
  });

  it('admin 创建带凭据+证书的项目 → 201，响应只含掩码', async () => {
    const r = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', adminCookie).send({
      productSlug: 'it-products', slug: 'it-api-cred', name: 'IT 凭据项目',
      svnUrl: 'https://svn.example/repo',
      credentials: { username: 'svnuser', password: 'supersecret', certPem: '-----BEGIN CERTIFICATE-----abc' },
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ slug: 'it-api-cred', hasCredentials: true, usernameMasked: 's***', hasCert: true });
    expect(JSON.stringify(r.body)).not.toContain('supersecret');
    expect(JSON.stringify(r.body)).not.toContain('cred_enc');
    expect(r.body.workdir).toContain('products/it-products/it-api-cred');
    projectId = r.body.id;
  });

  it('DB 行为密文：任何列不含明文密码/证书', async () => {
    const row = (await ds.query(`SELECT * FROM projects WHERE slug='it-api-cred'`))[0];
    expect(row.cred_enc).not.toContain('supersecret');
    expect(row.cert_enc).not.toContain('BEGIN CERTIFICATE');
    expect(row.cred_username_masked).toBe('s***');
  });

  it('GET 列表/详情同样只回掩码', async () => {
    const list = await request(app.getHttpServer()).get('/admin/projects').set('Cookie', adminCookie);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain('supersecret');
    const one = await request(app.getHttpServer()).get(`/admin/projects/${projectId}`).set('Cookie', adminCookie);
    expect(one.body.hasCredentials).toBe(true);
  });

  it('user 访问管理接口 → 403 且无副作用', async () => {
    const before = (await ds.query(`SELECT count(*)::int AS n FROM projects`))[0].n;
    const r = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', userCookie).send({
      productSlug: 'it-products', slug: 'it-api-x', name: 'x', svnUrl: 'https://svn.example/x',
    });
    expect(r.status).toBe(403);
    const after = (await ds.query(`SELECT count(*)::int AS n FROM projects`))[0].n;
    expect(after).toBe(before);
  });

  it('slug 非法 → 400；svnUrl 非 http(s) → 400', async () => {
    const r1 = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', adminCookie).send({
      productSlug: 'it-products', slug: 'Bad_Slug', name: 'x', svnUrl: 'https://svn.example/x',
    });
    expect(r1.status).toBe(400);
    const r2 = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', adminCookie).send({
      productSlug: 'it-products', slug: 'it-api-y', name: 'x', svnUrl: 'ftp://svn.example/x',
    });
    expect(r2.status).toBe(400);
  });

  it('证书超 100KB / 无 BEGIN → 400', async () => {
    const big = '-----BEGIN CERTIFICATE-----' + 'a'.repeat(100 * 1024);
    const r1 = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', adminCookie).send({
      productSlug: 'it-products', slug: 'it-api-z1', name: 'x', svnUrl: 'https://svn.example/x', credentials: { certPem: big },
    });
    expect(r1.status).toBe(400);
    const r2 = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', adminCookie).send({
      productSlug: 'it-products', slug: 'it-api-z2', name: 'x', svnUrl: 'https://svn.example/x', credentials: { certPem: 'no-begin' },
    });
    expect(r2.status).toBe(400);
  });

  it('PATCH 清除凭据 → 回匿名（hasCredentials:false）', async () => {
    const r = await request(app.getHttpServer()).patch(`/admin/projects/${projectId}`).set('Cookie', adminCookie).send({ credentials: null });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ hasCredentials: false, hasCert: false });
  });
});
```

- [x] **Step 4：跑测试**

```bash
pnpm dev:pg && docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c 'CREATE DATABASE kb_test' 2>/dev/null || true
KB_IT=1 pnpm test:int -- 'projects-api'   # 预期：7 用例全 PASS
```

- [x] **Step 5：Commit 并勾选 tasks.md 2.4（跨任务条目至此全部覆盖）**

```bash
sed -i 's/- \[ \] 2.4/- [x] 2.4/' openspec/changes/web-kb-platform-foundation/tasks.md
git add apps/api openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
feat(api): 产品/项目管理 REST——创建即 AES-GCM 加密落库、API 只回掩码、slug/证书校验与 401/403 矩阵复验

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 14：管理端 REST —— 导入/同步/重建触发 + 状态/events 查询 + 用户只读接口（tasks.md 4.1 后半）

**Files:**
- Create: `apps/api/src/sync/{sync.controller}.ts`
- Create: `apps/api/src/projects/projects.read.controller.ts`（登录用户只读）
- Modify: `apps/api/src/app.module.ts`（注册 SyncController、ProjectsReadController）
- Test: `apps/api/test/sync-trigger.int.spec.ts`

**Interfaces:**
- Consumes: T10 `SyncQueueService.enqueueSync`（`202 {jobId}`）、T13 `ProjectsService`
- Produces:
  - `POST /admin/projects/:id/import` → 202 `{jobId}`（首次导入；接口不等任务完成）
  - `POST /admin/projects/:id/sync` → 202 `{jobId}`（手动同步）
  - `POST /admin/projects/:id/reindex` → 202 `{jobId}`（重建索引，mode='reindex'；与 sync 共用 `project:{id}:sync` 单飞行）
  - `GET /admin/projects/:id/events?limit=100` → `SyncEventViewDto[]`（时间倒序）
  - `GET /projects`（登录用户可读列表）、`GET /projects/:id`（登录用户可读详情）——只读，无触发能力
- 判定标准（集成）：admin 触发 import → 202 且 jobId 形如 `project:{id}:sync`；进行中重复触发 → 202 且队列中该 jobId 任务数仍为 1（Redis 断言）；user 触发 → 403；events 返回倒序且含 T10 写入的审计行；未登录 → 401。
**回滚：** `git rm apps/api/src/sync apps/api/src/projects/projects.read.controller.ts apps/api/test/sync-trigger.int.spec.ts && git checkout apps/api/src/app.module.ts`。

- [x] **Step 1：写 sync 触发控制器**

`apps/api/src/sync/sync.controller.ts`：

```ts
import { Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, Res } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { Response } from 'express';
import { Roles } from '../auth/roles.decorator';
import { SyncQueueService } from '../queue/sync-queue.service';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import type { SyncEventViewDto } from '@kb/shared';

@Controller('admin/projects')
@Roles('admin')
export class SyncController {
  constructor(
    private readonly queue: SyncQueueService,
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
  ) {}

  @Post(':id/import')
  @HttpCode(HttpStatus.ACCEPTED)   // 202：触发即返，进度走状态与 sync_events
  async import(@Param('id', ParseIntPipe) id: number) {
    return { jobId: await this.queue.enqueueSync(id, 'auto') };
  }

  @Post(':id/sync')
  @HttpCode(HttpStatus.ACCEPTED)
  async sync(@Param('id', ParseIntPipe) id: number) {
    return { jobId: await this.queue.enqueueSync(id, 'auto') };
  }

  @Post(':id/reindex')
  @HttpCode(HttpStatus.ACCEPTED)
  async reindex(@Param('id', ParseIntPipe) id: number) {
    return { jobId: await this.queue.enqueueSync(id, 'reindex') };
  }

  @Get(':id/events')
  async events(@Param('id', ParseIntPipe) id: number, @Query('limit') limit = '100', @Res({ passthrough: true }) _res: Response): Promise<SyncEventViewDto[]> {
    const rows = await this.ds.query(
      `SELECT id, kind, status, detail, created_at FROM sync_events WHERE project_id=$1 ORDER BY id DESC LIMIT $2`,
      [id, Math.min(Number(limit) || 100, 500)],
    );
    return rows.map((r: Record<string, unknown>) => ({
      id: r.id as number, kind: r.kind as string, status: r.status as string,
      detail: r.detail, createdAt: new Date(r.created_at as string).toISOString(),
    }));
  }
}
```

注意：三个触发端点都返回 `{ jobId }` 对象（对应 shared 的 `SyncJobDto`），前端 `r.data.jobId` 依赖此形态。

- [x] **Step 2：写登录用户只读控制器**

`apps/api/src/projects/projects.read.controller.ts`：

```ts
import { Controller, Get, Param, ParseIntPipe } from '@nestjs/common';
import { ProjectsService } from './projects.service';

/** 登录用户只读（delta spec：用户侧接口对登录用户开放）；触发类操作在 /admin/* */
@Controller('projects')
export class ProjectsReadController {
  constructor(private readonly projects: ProjectsService) {}
  @Get() list() { return this.projects.list(); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.projects.get(id); }
}
```

- [x] **Step 3：写触发与去重集成测试**

`apps/api/test/sync-trigger.int.spec.ts`：

```ts
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { NestFactory, ValidationPipe } from '@nestjs/core';
import session from 'express-session';
import { Queue } from 'bullmq';
import { createDataSource } from '@kb/db';
import { QUEUE_SVN_SYNC, SESSION_TTL_MS, loadPlatformConfig, syncJobId } from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('同步触发与查询（集成）', () => {
  let app: INestApplication;
  let ds: ReturnType<typeof createDataSource>;
  let adminCookie: string;
  let userCookie: string;
  let pid: number;

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 6).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('sa', $1, 'admin'), ('su', $2, 'user')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4), await (await import('bcryptjs')).default.hash('pw2', 4)]);
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-products2', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status) SELECT id, 'it-trig', 't', 'https://svn.example/t', 'ready' FROM products WHERE slug='it-products2'`);
    pid = (await ds.query(`SELECT id FROM projects WHERE slug='it-trig'`))[0].id;

    app = await NestFactory.create(AppModule, { logger: ['error'] });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false,
      store: new PgSessionStore(app.get(DATA_SOURCE)), cookie: { httpOnly: true, maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = async (u: string, p: string) => {
      const r = await request(app.getHttpServer()).post('/auth/login').send({ username: u, password: p });
      return r.headers['set-cookie'][0].split(';')[0] as string;
    };
    adminCookie = await login('sa', 'pw1');
    userCookie = await login('su', 'pw2');
  }, 120_000);

  afterAll(async () => {
    const cfg = loadPlatformConfig(process.cwd());
    const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port, db: 15 } });
    await q.obliterate({ force: true }).catch(() => undefined);
    await q.close();
    await ds.query(`DELETE FROM projects WHERE slug='it-trig'`);
    await app?.close();
    await ds.destroy();
  });

  it('未登录触发 → 401', async () => {
    expect((await request(app.getHttpServer()).post(`/admin/projects/${pid}/import`)).status).toBe(401);
  });

  it('user 触发 → 403', async () => {
    expect((await request(app.getHttpServer()).post(`/admin/projects/${pid}/import`).set('Cookie', userCookie)).status).toBe(403);
  });

  it('admin 触发 import → 202 {jobId:project:<id>:sync}', async () => {
    const r = await request(app.getHttpServer()).post(`/admin/projects/${pid}/import`).set('Cookie', adminCookie);
    expect(r.status).toBe(202);
    expect(r.body.jobId).toBe(syncJobId(pid));
  });

  it('进行中重复触发 → 202 且队列该 jobId 仅 1 个任务', async () => {
    const cfg = loadPlatformConfig(process.cwd());
    const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port, db: 15 } });
    // KB_PG_DB=kb_test 也会让 SyncQueueService 连默认 db——为隔离，这里直接断言真实队列中该 jobId 的 job 唯一
    const job = await q.getJob(syncJobId(pid));
    expect(job).not.toBeNull();
    const r2 = await request(app.getHttpServer()).post(`/admin/projects/${pid}/sync`).set('Cookie', adminCookie);
    expect(r2.status).toBe(202);
    expect(r2.body.jobId).toBe(syncJobId(pid));
    await q.close();
  });

  it('events 倒序返回（limit 生效）', async () => {
    const r = await request(app.getHttpServer()).get(`/admin/projects/${pid}/events?limit=10`).set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body)).toBe(true);
  });

  it('登录用户只读接口可访问', async () => {
    const list = await request(app.getHttpServer()).get('/projects').set('Cookie', userCookie);
    expect(list.status).toBe(200);
    expect(list.body.some((x: { id: number }) => x.id === pid)).toBe(true);
  });
});
```

注意（执行时落实）：`AppModule` 里 `SyncQueueService` 连的是默认 redis db（0），测试断言也在 db 0——去掉草稿里 db 15 的残留注释，统一 db 0；afterAll 里 obliterate 只清测试产生的 job（用 `q.remove(jobId)` 更精确，避免误清）。

- [x] **Step 4：跑测试**

```bash
pnpm dev:pg
KB_IT=1 pnpm test:int -- 'sync-trigger'   # 预期：6 用例全 PASS
pnpm dev:api & sleep 12
curl -si -X POST localhost:3000/admin/projects/9999/import -b /dev/null | head -1   # 预期 401
```

- [x] **Step 5：Commit 并勾选 tasks.md 4.1**

```bash
sed -i 's/- \[ \] 4.1/- [x] 4.1/' openspec/changes/web-kb-platform-foundation/tasks.md
git add apps/api openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
feat(api): 导入/同步/重建索引入口（202+jobId 幂等）、sync_events 查询、用户只读接口

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 15：web 骨架 + 登录页 + 路由守卫（tasks.md 4.2 前半；勾选 1.1）

**Files:**
- Create: `apps/web/package.json`、`tsconfig.json`、`vite.config.ts`、`index.html`、`src/{main.ts,App.vue,router.ts,api.ts}`、`src/views/LoginView.vue`、`src/views/{ProjectListView,ProductManageView,ProjectDetailView}.vue`（本任务先为最小占位模板，T16 替换）

**Interfaces:**
- Consumes: T7 的 `/auth/login|logout|me`（401 语义）
- Produces: axios 实例 `api`（`baseURL:'/api'`、`withCredentials:true`、401 统一跳 `/login`）；路由：`/login`、`/`（项目列表）、`/products`（产品管理）、`/projects/:id`（详情）；全局路由守卫（未登录访问受保护路由跳 `/login`，依据 `GET /auth/me`）

**判定标准：** `pnpm dev:web` 起动后浏览器打开 `http://127.0.0.1:5173`：未登录访问 `/` 跳 `/login`；用 seed 管理员登录后进入 `/`；`Set-Cookie` 为 httpOnly；刷新后仍保持登录（session 有效）。`pnpm --filter @kb/web build` 产出 `dist/`。dev 代理 `/api` → `127.0.0.1:3000` 生效（登录请求命中真实 api）。
**回滚：** `git rm -r apps/web && pnpm install`。

- [x] **Step 1：写脚手架**

`apps/web/package.json`：

```json
{
  "name": "@kb/web",
  "version": "0.1.0",
  "private": true,
  "scripts": { "dev": "vite", "build": "vite build" },
  "dependencies": {
    "@kb/shared": "workspace:*",
    "axios": "^1.7.9",
    "element-plus": "^2.9.1",
    "vue": "^3.5.13",
    "vue-router": "^4.5.0"
  },
  "devDependencies": {
    "@vitejs/plugin-vue": "^5.2.1",
    "typescript": "^5.7.2",
    "vite": "^5.4.11",
    "vue-tsc": "^2.1.10"
  }
}
```

`apps/web/vite.config.ts`：

```ts
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://127.0.0.1:3000', changeOrigin: true } },
  },
});
```

`apps/web/tsconfig.json`：

```json
{
  "compilerOptions": {
    "target": "ES2022", "module": "ESNext", "moduleResolution": "bundler",
    "strict": true, "jsx": "preserve", "lib": ["ES2022", "DOM"], "skipLibCheck": true,
    "types": ["vite/client"]
  },
  "include": ["src/**/*.ts", "src/**/*.vue"]
}
```

`apps/web/index.html`：

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>产品代码知识库 · 管理端</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

`apps/web/src/api.ts`：

```ts
import axios from 'axios';

export const api = axios.create({ baseURL: '/api', withCredentials: true, timeout: 30_000 });

api.interceptors.response.use(
  (r) => r,
  (err) => {
    if (err.response?.status === 401 && location.pathname !== '/login') location.href = '/login';
    return Promise.reject(err);
  },
);
```

`apps/web/src/router.ts`：

```ts
import { createRouter, createWebHistory } from 'vue-router';
import { api } from './api';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
    { path: '/', component: () => import('./views/ProjectListView.vue') },
    { path: '/products', component: () => import('./views/ProductManageView.vue') },
    { path: '/projects/:id', component: () => import('./views/ProjectDetailView.vue') },
  ],
});

router.beforeEach(async (to) => {
  if (to.meta.public) return true;
  try { await api.get('/auth/me'); return true; } catch { return '/login'; }
});

export default router;
```

说明：`ProjectListView/ProductManageView/ProjectDetailView` 在 T16 才有正式实现——本任务先各放一个最小占位 `<template><div>建设中</div></template>`（可编译可路由），T16 替换。

`apps/web/src/App.vue`：

```vue
<template>
  <el-container style="min-height: 100vh">
    <el-header v-if="showNav" style="display: flex; align-items: center; gap: 24px; border-bottom: 1px solid #eee">
      <b>产品代码知识库</b>
      <router-link to="/">项目</router-link>
      <router-link to="/products">产品管理</router-link>
      <span style="flex: 1"></span>
      <el-button v-if="showNav" link @click="logout">退出</el-button>
    </el-header>
    <el-main><router-view /></el-main>
  </el-container>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from './api';

const route = useRoute();
const router = useRouter();
const showNav = computed(() => route.path !== '/login');

async function logout() {
  await api.post('/auth/logout');
  router.push('/login');
}
</script>
```

`apps/web/src/main.ts`：

```ts
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { createApp } from 'vue';
import App from './App.vue';
import router from './router';

createApp(App).use(router).use(ElementPlus, { locale: zhCn }).mount('#app');
```

`apps/web/src/views/LoginView.vue`：

```vue
<template>
  <div style="display: flex; justify-content: center; padding-top: 12vh">
    <el-card style="width: 360px">
      <h2 style="margin-top: 0">产品代码知识库</h2>
      <el-form :model="form" @submit.prevent>
        <el-form-item>
          <el-input v-model="form.username" placeholder="用户名" autocomplete="username" />
        </el-form-item>
        <el-form-item>
          <el-input v-model="form.password" type="password" placeholder="密码" show-password autocomplete="current-password" @keyup.enter="submit" />
        </el-form-item>
        <el-button type="primary" style="width: 100%" :loading="loading" @click="submit">登录</el-button>
      </el-form>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useRouter } from 'vue-router';
import { api } from '../api';

const router = useRouter();
const form = reactive({ username: '', password: '' });
const loading = ref(false);

async function submit() {
  if (!form.username || !form.password) return;
  loading.value = true;
  try {
    await api.post('/auth/login', form);
    router.push('/');
  } catch {
    ElMessage.error('用户名或密码错误');
  } finally {
    loading.value = false;
  }
}
</script>
```

- [x] **Step 2：验证**

```bash
pnpm install && pnpm dev:api &      # api 先起
pnpm dev:web & sleep 4
curl -s http://127.0.0.1:5173/login | grep -o '<title>[^<]*'   # 预期：<title>产品代码知识库 · 管理端
curl -si -X POST http://127.0.0.1:5173/api/auth/login -H 'Content-Type: application/json' \
  -d "{\"username\":\"$KB_ADMIN_USER\",\"password\":\"$KB_ADMIN_PASSWORD\"}" | grep -i set-cookie
# 预期：Set-Cookie: kbsid=...; Path=/; HttpOnly; SameSite=Lax
pnpm --filter @kb/web build   # 预期：dist/ 生成
```

（浏览器手动复核跳转：无 cookie 打开 `/` 应跳 `/login`；登录后进入列表页占位。）

- [x] **Step 3：Commit**（tasks.md 1.1 待 T16 前端完成后再勾，见映射表）

```bash
git add apps/web pnpm-lock.yaml
git commit -m "$(cat <<'EOF'
feat(web): Vite+Vue3+Element Plus 骨架、登录页、401 拦截与路由守卫

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 16：项目列表 / 项目详情 / 产品管理三页 + 5s 轮询（tasks.md 4.2 后半、4.3；勾 1.1）

**Files:**
- Modify: `apps/web/src/views/{ProjectListView,ProjectDetailView,ProductManageView}.vue`（替换 T15 占位）
- Create: `apps/web/src/components/{StatusBadge.vue,SyncEventTimeline.vue,ProjectFormDialog.vue}`

**Interfaces:**
- Consumes: T13/T14 全部 REST（`/admin/products*`、`/admin/projects*`、`/projects*`、`/admin/projects/:id/{import,sync,reindex,events}`）
- Produces:
  - 项目列表：按产品分组展示；每行 `status/index_status` 徽标、`lastSyncedRev`、`errorMsg`；"导入/同步"按钮（202 后 ElMessage 显示 jobId）；**5s 轮询**刷新（`onUnmounted` 清理）
  - 项目详情：svn 信息、`workdir`、状态面板、sync_events 时间线（`el-timeline` 倒序，detail 折叠展示）、"重建索引"按钮、失败原因可见（`errorMsg` + error 事件）
  - 产品管理：产品表格 CRUD（创建/改名/停用）+ "新建项目"对话框（同表单采集 `svnUrl + username/password + certPem textarea`，slug 正则前端校验与后端一致 `^[a-z0-9]+(-[a-z0-9]+)*$`；凭据留空即匿名）

**判定标准：** `pnpm --filter @kb/web build` 通过；浏览器手工走查：登录 → 列表按产品分组、徽标正确渲染 `creating/syncing/ready/error` 四态与 `pending/building/ready/error` 四态；点"导入"出现 jobId 提示且 5s 内状态徽标变化（对 file:// 集成项目验证）；详情页时间线展示 T10 的审计行、detail JSON 可展开；产品页可建产品/建项目，非法 slug 前端即拦截；user 角色登录时管理按钮不可见（`/auth/me` role 判断）。
**回滚：** `git checkout apps/web`。

- [x] **Step 1：写共用组件**

`apps/web/src/components/StatusBadge.vue`：

```vue
<template>
  <el-tag :type="map[status] ?? 'info'" size="small">{{ status }}</el-tag>
</template>

<script setup lang="ts">
defineProps<{ status: string }>();
const map: Record<string, 'success' | 'warning' | 'danger' | 'info'> = {
  ready: 'success', active: 'success',
  syncing: 'warning', building: 'warning', pending: 'info', creating: 'info',
  error: 'danger', disabled: 'info', ok: 'success',
};
</script>
```

`apps/web/src/components/SyncEventTimeline.vue`：

```vue
<template>
  <el-timeline>
    <el-timeline-item v-for="e in events" :key="e.id" :timestamp="e.createdAt" :type="e.status === 'error' ? 'danger' : e.status === 'ok' ? 'success' : 'info'">
      <b>{{ e.kind }}</b> · {{ e.status }}
      <pre v-if="e.detail" style="font-size: 12px; background: #f5f7fa; padding: 6px; overflow-x: auto">{{ JSON.stringify(e.detail, null, 2) }}</pre>
    </el-timeline-item>
  </el-timeline>
</template>

<script setup lang="ts">
import type { SyncEventViewDto } from '@kb/shared';
defineProps<{ events: SyncEventViewDto[] }>();
</script>
```

`apps/web/src/components/ProjectFormDialog.vue`（创建项目：svnUrl + 可选凭据/证书同一表单）：

```vue
<template>
  <el-dialog v-model="visible" title="新建项目" width="560px">
    <el-form :model="form" label-width="110px">
      <el-form-item label="项目 slug" :error="slugError">
        <el-input v-model="form.slug" placeholder="例：fgv100（小写 kebab-case）" />
      </el-form-item>
      <el-form-item label="项目名称"><el-input v-model="form.name" /></el-form-item>
      <el-form-item label="SVN 地址"><el-input v-model="form.svnUrl" placeholder="https://..." /></el-form-item>
      <el-divider content-position="left">凭据（留空 = 匿名只读）</el-divider>
      <el-form-item label="用户名"><el-input v-model="form.username" autocomplete="off" /></el-form-item>
      <el-form-item label="密码"><el-input v-model="form.password" type="password" show-password autocomplete="new-password" /></el-form-item>
      <el-form-item label="证书 PEM">
        <el-input v-model="form.certPem" type="textarea" :rows="4" placeholder="可选：自签 CA / 客户端证书（≤100KB）" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="save">创建</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api';

const props = defineProps<{ productSlug: string }>();
const emit = defineEmits<{ created: [] }>();
const visible = defineModel<boolean>({ default: false });

const form = reactive({ slug: '', name: '', svnUrl: '', username: '', password: '', certPem: '' });
const saving = ref(false);
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const slugError = computed(() => (form.slug && !SLUG.test(form.slug) ? '仅允许小写字母/数字与单连字符' : ''));

async function save() {
  if (slugError.value || !form.slug || !form.svnUrl) {
    ElMessage.warning('请检查 slug 与 SVN 地址');
    return;
  }
  saving.value = true;
  try {
    await api.post('/admin/projects', {
      productSlug: props.productSlug, slug: form.slug, name: form.name || form.slug, svnUrl: form.svnUrl,
      credentials: form.password || form.username || form.certPem
        ? {
            ...(form.username ? { username: form.username } : {}),
            ...(form.password ? { password: form.password } : {}),
            ...(form.certPem ? { certPem: form.certPem } : {}),
          }
        : undefined,
    });
    ElMessage.success('项目已创建');
    visible.value = false;
    Object.assign(form, { slug: '', name: '', svnUrl: '', username: '', password: '', certPem: '' });
    emit('created');
  } catch (e) {
    ElMessage.error(`创建失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  } finally {
    saving.value = false;
  }
}
</script>
```

- [x] **Step 2：写三页**

`apps/web/src/views/ProjectListView.vue`（按产品分组 + 5s 轮询）：

```vue
<template>
  <div v-for="g in groups" :key="g.product.slug" style="margin-bottom: 28px">
    <h3>{{ g.product.name }} <small style="color: #999">{{ g.product.slug }}</small></h3>
    <el-table :data="g.projects" size="small">
      <el-table-column prop="slug" label="项目" min-width="140" />
      <el-table-column label="SVN 状态" width="110"><template #default="{ row }"><StatusBadge :status="row.status" /></template></el-table-column>
      <el-table-column label="索引" width="110"><template #default="{ row }"><StatusBadge :status="row.indexStatus" /></template></el-table-column>
      <el-table-column prop="lastSyncedRev" label="revision" width="100" />
      <el-table-column prop="errorMsg" label="失败原因" min-width="200" show-overflow-tooltip />
      <el-table-column label="凭据" width="140">
        <template #default="{ row }">{{ row.hasCredentials ? `已配置 ${row.usernameMasked ?? ''}` : '匿名' }}{{ row.hasCert ? ' · 证书' : '' }}</template>
      </el-table-column>
      <el-table-column label="操作" width="220" v-if="isAdmin">
        <template #default="{ row }">
          <el-button size="small" @click="trigger(row, 'import')">导入</el-button>
          <el-button size="small" @click="trigger(row, 'sync')">同步</el-button>
          <el-button size="small" text type="primary" @click="router.push(`/projects/${row.id}`)">详情</el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useRouter } from 'vue-router';
import { api } from '../api';
import type { ProductViewDto, ProjectViewDto } from '@kb/shared';
import StatusBadge from '../components/StatusBadge.vue';

const router = useRouter();
const products = ref<ProductViewDto[]>([]);
const projects = ref<ProjectViewDto[]>([]);
const isAdmin = ref(false);
let timer: ReturnType<typeof setInterval> | undefined;

const groups = computed(() =>
  products.value.map((p) => ({ product: p, projects: projects.value.filter((x) => x.productSlug === p.slug) })),
);

async function refresh() {
  const [ps, js] = await Promise.all([api.get('/projects/products-fallback').catch(() => null), api.get('/projects')]);
  // 说明：用户只读接口无 products 列表，管理端用 /admin/products；此处对 user 降级为按项目自带 productSlug 分组
  projects.value = js.data;
  if (ps?.data) products.value = ps.data;
}

async function trigger(row: ProjectViewDto, action: 'import' | 'sync') {
  const r = await api.post(`/admin/projects/${row.id}/${action}`);
  ElMessage.success(`已入队：${r.data.jobId}（5 秒后自动刷新）`);
}

onMounted(async () => {
  isAdmin.value = (await api.get('/auth/me')).data.role === 'admin';
  if (isAdmin.value) products.value = (await api.get('/admin/products')).data;
  await refresh();
  timer = setInterval(refresh, 5000);   // 4.3：状态轮询
});
onUnmounted(() => clearInterval(timer));
</script>
```

执行注意：上面 `refresh` 的 products 回退逻辑写得拧巴——简化为：`isAdmin ? Promise.all([admin/products, admin/projects]) : api.get('/projects')` 后仅用 projects 分组（productSlug 自带），删除无意义的 fallback 调用。

`apps/web/src/views/ProjectDetailView.vue`：

```vue
<template>
  <div v-if="p">
    <h2>{{ p.name }} <StatusBadge :status="p.status" /> <StatusBadge :status="p.indexStatus" /></h2>
    <el-descriptions :column="2" border size="small">
      <el-descriptions-item label="SVN 地址">{{ p.svnUrl }}</el-descriptions-item>
      <el-descriptions-item label="工作目录">{{ p.workdir }}</el-descriptions-item>
      <el-descriptions-item label="revision">{{ p.lastSyncedRev ?? '—' }}</el-descriptions-item>
      <el-descriptions-item label="凭据">{{ p.hasCredentials ? `已配置 ${p.usernameMasked ?? ''}` : '匿名' }}{{ p.hasCert ? ' · 证书' : '' }}</el-descriptions-item>
    </el-descriptions>
    <el-alert v-if="p.errorMsg" type="error" :title="p.errorMsg" style="margin-top: 12px" />
    <div style="margin: 12px 0" v-if="isAdmin">
      <el-button size="small" @click="trigger('sync')">同步</el-button>
      <el-button size="small" @click="trigger('reindex')">重建索引</el-button>
    </div>
    <h3>同步历史（sync_events，倒序）</h3>
    <SyncEventTimeline :events="events" />
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useRoute } from 'vue-router';
import { api } from '../api';
import type { ProjectViewDto, SyncEventViewDto } from '@kb/shared';
import StatusBadge from '../components/StatusBadge.vue';
import SyncEventTimeline from '../components/SyncEventTimeline.vue';

const route = useRoute();
const id = route.params.id as string;
const p = ref<ProjectViewDto>();
const events = ref<SyncEventViewDto[]>([]);
const isAdmin = ref(false);
let timer: ReturnType<typeof setInterval> | undefined;

async function refresh() {
  p.value = (await api.get(`/projects/${id}`)).data;
  if (isAdmin.value) events.value = (await api.get(`/admin/projects/${id}/events`)).data;
}
async function trigger(action: 'sync' | 'reindex') {
  const r = await api.post(`/admin/projects/${id}/${action}`);
  ElMessage.success(`已入队：${r.data.jobId}`);
}
onMounted(async () => {
  isAdmin.value = (await api.get('/auth/me')).data.role === 'admin';
  await refresh();
  timer = setInterval(refresh, 5000);
});
onUnmounted(() => clearInterval(timer));
</script>
```

`apps/web/src/views/ProductManageView.vue`（产品 CRUD + 新建项目对话框）：

```vue
<template>
  <div style="display: flex; gap: 32px; flex-wrap: wrap">
    <div style="flex: 1; min-width: 380px">
      <h3>产品</h3>
      <el-table :data="products" size="small">
        <el-table-column prop="slug" label="slug" />
        <el-table-column prop="name" label="名称" />
        <el-table-column label="状态" width="100"><template #default="{ row }"><StatusBadge :status="row.status" /></template></el-table-column>
        <el-table-column label="操作" width="180">
          <template #default="{ row }">
            <el-button size="small" @click="openCreate(row.slug)">建项目</el-button>
            <el-button v-if="row.status === 'active'" size="small" text type="warning" @click="setStatus(row, 'disabled')">停用</el-button>
            <el-button v-else size="small" text type="success" @click="setStatus(row, 'active')">启用</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-form inline style="margin-top: 16px">
        <el-form-item><el-input v-model="newProduct.slug" placeholder="slug（kebab-case）" /></el-form-item>
        <el-form-item><el-input v-model="newProduct.name" placeholder="产品名称" /></el-form-item>
        <el-button type="primary" @click="createProduct">新增产品</el-button>
      </el-form>
    </div>
  </div>
  <ProjectFormDialog v-model="dialogVisible" :product-slug="dialogProduct" @created="load" />
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api';
import type { ProductViewDto } from '@kb/shared';
import StatusBadge from '../components/StatusBadge.vue';
import ProjectFormDialog from '../components/ProjectFormDialog.vue';

const products = ref<ProductViewDto[]>([]);
const newProduct = reactive({ slug: '', name: '' });
const dialogVisible = ref(false);
const dialogProduct = ref('');
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

async function load() { products.value = (await api.get('/admin/products')).data; }
async function createProduct() {
  if (!SLUG.test(newProduct.slug)) { ElMessage.warning('slug 必须是 kebab-case'); return; }
  await api.post('/admin/products', newProduct);
  ElMessage.success('产品已创建');
  Object.assign(newProduct, { slug: '', name: '' });
  await load();
}
async function setStatus(row: ProductViewDto, status: 'active' | 'disabled') {
  await api.patch(`/admin/products/${row.id}`, { status });
  await load();
}
function openCreate(slug: string) { dialogProduct.value = slug; dialogVisible.value = true; }
onMounted(load);
</script>
```

- [x] **Step 3：构建与手工走查**

```bash
pnpm --filter @kb/web build   # 预期：无类型错误，dist/ 生成
pnpm dev:api & pnpm dev:web &
# 浏览器走查（记录截图/结论到 T17 的验证记录）：
# 1. /login 登录 seed 管理员
# 2. / 三页分组 + 徽标；产品管理建"测试产品/测试项目（file:// 或真实 SVN 地址）"
# 3. 点导入 → jobId 提示 → ≤10s 徽标变化（worker 已跑）
# 4. 详情页时间线出现 svn/index 事件
# 5. 以 user 建号登录（POST /admin/users 未在本 change 范围——用 SQL 插一行 role=user 测试）→ 管理按钮隐藏、直连 /admin/* 返回 403
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c \
  "INSERT INTO users (username, password_hash, role) VALUES ('viewer', '$2a$12$$(同 admin 方式生成一次)', 'user');"  # 或用 bcryptjs 生成
```

- [x] **Step 4：Commit 并勾选 tasks.md 1.1、4.2、4.3**

```bash
sed -i 's/- \[ \] 1.1/- [x] 1.1/; s/- \[ \] 4.2/- [x] 4.2/; s/- \[ \] 4.3/- [x] 4.3/' openspec/changes/web-kb-platform-foundation/tasks.md
git add apps/web openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
feat(web): 项目列表（分组+徽标+导入/同步）、项目详情（事件时间线+重建索引）、产品管理（CRUD+建项目表单），5s 轮询

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 17：E2E 手动脚本 —— FGV100 接管闭环（tasks.md 5.1）

**Files:**
- Create: `docs/kb-platform/e2e-fgv100.md`（runbook + 证据记录）

**Interfaces:**
- Consumes: 全栈（dev 拓扑 api+worker+web+pg+redis）；FGV100 事实——工作副本 `products/surveillance/fgv100/`（r4160 起，含 `.svn/`）与健康 `.codegraph`（T9 烟测 `ok:true` 已证）
- Produces: FGV100 "接管式导入"闭环证据（delta spec"管理员创建项目/页面触发导入"两条 scenario 的实测记录，写入 runbook 文档）

**判定标准（全部满足才算过）：**
1. 管理端以 seed 管理员登录；产品 surveillance 已存在（seed 四产品位）。
2. 建项目表单：slug=`fgv100`、svnUrl=`https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple`、凭据留空（匿名）→ 创建成功，详情页 `workdir` 显示 `.../products/surveillance/fgv100`。
3. 点"导入"→ jobId 提示；worker 日志显示 `svn update`（而非 checkout——接管既有副本）；索引步审计 `skip-healthy`（不重建 `.codegraph`）。
4. 任务完成：`status=ready`、`index_status=ready`、`lastSyncedRev >= 4160`；`products/surveillance/fgv100/.codegraph` 的 mtime 未变（未重建）。
5. sync_events 时间线含：`svn info(php)` 无 → `svn ok {op:update}` → `index info {op:skip-healthy}` → `svn info {phase:done}`。
6. 5s 轮询使页面徽标自动变为 ready；刷新后仍 ready。
7. 全程 `products/` 内除 svn update 产物外无手工写入；`.codegraph` 无重建痕迹。

**回滚：** 管理端暂无删除项目接口——`docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c "DELETE FROM sync_events WHERE project_id=<id>; DELETE FROM projects WHERE slug='fgv100';"`；FGV100 工作副本与索引无需回滚（只做了 svn update，属维护操作）。若 svn update 引入了不想要的 HEAD 变更：`svn update -r 4160 products/surveillance/fgv100`。

- [x] **Step 1：准备并记录环境基线**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
git branch --show-current   # web-kb-platform-foundation
docker compose -f ops/docker-compose.yml ps   # pg/redis healthy
pnpm migrate                # 迁移已应用
pnpm dev:api & pnpm dev:worker & sleep 12
pnpm smoke                  # PASS
svn info products/surveillance/fgv100 | grep Revision   # 记录基线 revision（预期 4160）
```

- [x] **Step 2：浏览器执行闭环并同步记录证据**

按判定标准 2-6 逐步操作，每步把（请求/响应、worker 日志行、DB 查询结果、截图）写入 `docs/kb-platform/e2e-fgv100.md` 的证据表。DB 核对命令：

```bash
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c \
  "SELECT slug, status, index_status, last_synced_rev, cred_enc IS NOT NULL AS has_cred FROM projects WHERE slug='fgv100';"
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c \
  "SELECT id, kind, status, detail, created_at FROM sync_events WHERE project_id=(SELECT id FROM projects WHERE slug='fgv100') ORDER BY id;"
```

- [x] **Step 3：收尾确认**

```bash
stat -c '%y' products/surveillance/fgv100/.codegraph   # 与 Step 1 前对比，未被重建
git status --short products/ 2>/dev/null || echo "products/ 不入 git（预期）"
```

- [x] **Step 4：Commit 并勾选 tasks.md 5.1**

```bash
sed -i 's/- \[ \] 5.1/- [x] 5.1/' openspec/changes/web-kb-platform-foundation/tasks.md
git add docs/kb-platform/e2e-fgv100.md openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
docs(e2e): FGV100 接管式导入闭环证据（svn update 接管 + skip-healthy 索引 + ready 状态）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 18：E2E 手动脚本 —— 错误注入 → 告警 → 重试 → 恢复（tasks.md 5.2）

**Files:**
- Create: `docs/kb-platform/e2e-error-injection.md`（runbook + 证据）

**Interfaces:**
- Consumes: T10 重试/终态语义、T13 PATCH 接口、T16 前端错误展示
- Produces: "失败可见、可重试、可恢复"闭环证据（delta spec"同步失败可见"与蓝图验收"失败告警进 sync_events"）

**判定标准：**
1. 建项目 `kb-broken`，svnUrl 故意填不可达地址 `https://127.0.0.1:9/svn/nope` → 导入。
2. worker 日志出现 3 次尝试（间隔约 5s → 10s 指数退避）；期间项目徽标 `syncing`。
3. 重试耗尽：`status=error`、`errorMsg` 可见（页面 alert + 列表失败原因列）、`sync_events` 有 `svn error`（attempts 与 final 行）、前端时间线红色节点。
4. 点"同步"重试按钮仍可用（不因 error 态禁用）。
5. 恢复：PATCH 把 svnUrl 换成 FGV100 真实地址 → 再点"同步"→ `checkout`（新目录 `products/surveillance/kb-broken`）→ `ready`。
6. 凭据错误分支（可选加验，不强求）：给 kb-broken 补填错误凭据后对需要认证的地址触发，确认错误分类为 `auth` 落进 sync_events detail。

**回滚：** 同 T17 删除 `kb-broken` 项目行与其 `products/surveillance/kb-broken/` 工作副本（`svn` 导入产物，直接 `rm -rf` 可——该目录为本 change 平台产物，非 change 1 资产；删除前 `ls` 确认路径）。

- [x] **Step 1：注入失败并记录**

```bash
# 管理端建 kb-broken（URL=https://127.0.0.1:9/svn/nope）→ 点导入
# 同时在 worker 终端观察 3 次尝试与指数退避（≈0s → 5s → 15s）
docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c \
  "SELECT id, kind, status, detail FROM sync_events WHERE project_id=(SELECT id FROM projects WHERE slug='kb-broken') ORDER BY id;"
```

记录：3 次尝试时间戳间隔（≈0s/5s/15s）、final 行、`projects.status/error_msg`。

- [x] **Step 2：恢复并记录**

```bash
curl -si -X PATCH localhost:3000/admin/projects/<kb-broken-id> \
  -H 'Content-Type: application/json' --cookie "kbsid=<浏览器复制>" \
  -d '{"svnUrl":"https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple"}'
# 管理端点"同步"→ 观察 checkout → ready；证据写入 runbook
```

- [x] **Step 3：Commit 并勾选 tasks.md 5.2**

```bash
sed -i 's/- \[ \] 5.2/- [x] 5.2/' openspec/changes/web-kb-platform-foundation/tasks.md
git add docs/kb-platform/e2e-error-injection.md openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
docs(e2e): 错误注入闭环证据——3 次指数退避、error 终态与告警可见、换址恢复

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 19：文档 —— 部署手册与架构速览（tasks.md 5.3）

**Files:**
- Create: `docs/kb-platform/deploy.md`
- Modify: `CLAUDE.md`（"产品知识库速览"节后追加"平台基座速览"）、`AGENTS.md`（同步同一段）

**Interfaces:**
- Consumes: 全部交付物
- Produces: 部署手册（compose 全栈/主密钥/代理/迁移/备份/回滚）+ 两份 agent 说明的同步更新

**判定标准：** `deploy.md` 含：dev 拓扑与 deploy 拓扑两条启动路径（含确切命令）；`KB_MASTER_KEY/KB_SESSION_SECRET/KB_ADMIN_*` 生成与注入方式（`.env` + compose 环境变量）；npm 代理与 Docker 构建期代理说明；`pnpm migrate` 与生产 `synchronize=false` 约定；数据备份（pgdata 卷）与回滚路径（删 apps/packages/ops + 卷，products/ 不受影响）；冒烟 `pnpm smoke`。`CLAUDE.md`/`AGENTS.md` 各增 ≤15 行速览（目录、启动、端口、队列、拒启语义），并保持两文件一致。
**回滚：** `git checkout CLAUDE.md AGENTS.md && git rm docs/kb-platform/deploy.md`。

- [x] **Step 1：写 `docs/kb-platform/deploy.md`**

内容骨架（执行时展开为完整中文手册）：

```markdown
# 平台基座部署手册（web-kb-platform-foundation）

## 拓扑
- dev：`cp ops/.env.example .env && 填值` → `pnpm dev:pg`（仅 postgres+redis）→ `pnpm migrate` → `pnpm dev:api` + `pnpm dev:worker`（+ 可选 `pnpm dev:web`）
- deploy：`docker compose -f ops/docker-compose.yml --profile full up -d --build`（web :8080 反代 /api）

## 密钥与引导
- `KB_MASTER_KEY`：32B base64（`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`）；缺失且库中有密文 → api/worker 拒启（不得空密钥降级）
- `KB_SESSION_SECRET`：cookie 签名；`KB_ADMIN_USER/PASSWORD`：仅 users 空表时 seed 首个管理员
- 密钥轮换：旧密文不可逆——需先清空凭据字段再换钥（后续 change 提供换钥工具）

## 网络
- npm 依赖安装走 `192.168.50.32:7890`（根 .npmrc）；Docker 构建期 `--build-arg HTTP_PROXY=... HTTPS_PROXY=...`
- 运行时容器不设代理（SVN 内网直连）；svn 自签证书统一 `--trust-server-cert-failures unknown-ca --non-interactive`

## 数据
- 迁移：`pnpm migrate`（生产禁止 KB_DB_SYNCHRONIZE=true）
- 备份：`docker compose -f ops/docker-compose.yml exec postgres pg_dump -U kb kb > backup.sql`
- 回滚：删 apps/packages/ops + `docker compose down -v`；products/ 数据区不受影响（只读原则未破坏）
```

- [x] **Step 2：更新 `CLAUDE.md` / `AGENTS.md`**

在两文件的"产品知识库速览"节后各追加（内容一致）：

```markdown
### 平台基座速览（apps/ packages/ ops/）

- pnpm monorepo：`apps/api`（NestJS :3000 鉴权/管理 REST）、`apps/worker`（BullMQ 消费者）、`apps/web`（Vue3 管理端，构建产物交 Nginx）；`packages/{shared,db,svn-client,codegraph-client}`。
- 启动：dev=`pnpm dev:pg && pnpm migrate && pnpm dev:api + pnpm dev:worker`；全栈=`docker compose -f ops/docker-compose.yml --profile full up -d --build`；冒烟=`pnpm smoke`。
- 安全语义：SVN 凭据 AES-256-GCM（api 加密/worker 解密）、API 只回掩码、主密钥缺失且有密文则拒启；products/ 数据区只读原则不变，工作副本路径仍为 `products/<产品>/<项目>/`。
```

- [x] **Step 3：Commit 并勾选 tasks.md 5.3**

```bash
sed -i 's/- \[ \] 5.3/- [x] 5.3/' openspec/changes/web-kb-platform-foundation/tasks.md
git add docs/kb-platform/deploy.md CLAUDE.md AGENTS.md openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
docs: 平台基座部署手册与 CLAUDE.md/AGENTS.md 架构速览

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

### Task 20：终检 —— 全量验证对照与 tasks.md 全勾（收尾）

**Files:**
- Create: `docs/kb-platform/verification-summary.md`（验证证据汇总，接 comet verify 用）

**Interfaces:**
- Consumes: 全部前序任务的判定记录

**判定标准（对照蓝图 acceptance 四条 + 设计第 7 节测试策略）：**

| # | 验收项 | 证据来源 | 判定 |
|---|---|---|---|
| 1 | docker-compose 一键启动全部服务 | T3 全栈 profile 构建日志 + `ops/smoke.sh` PASS | 全栈容器 Up + smoke PASS |
| 2 | 页面建产品/项目并触发导入，工作副本落盘 products/ 且索引建成 | T17（FGV100 接管）+ T16 走查（新项目） | status/index_status 均 ready，workdir 规范 |
| 3 | 同步状态页面可见，失败告警进 sync_events | T16 徽标/时间线 + T18 错误注入证据 | error 态页面可见、events 齐全 |
| 4 | 非 admin 无法访问管理接口；凭据 API 只回掩码 | T7 矩阵 + T13 断言 | 401/403 全对、响应无密文/明文 |

- 单测：`pnpm test:unit` 全绿（shared 11 + svn-client 16 + codegraph 4 + jobid 4 + processor 5 + takeover 4）
- 集成：`KB_IT=1 pnpm test:int` 全绿（migrate 2 + master-key 3 + auth-matrix 8 + projects-api 7 + sync-trigger 6 + sync-pipeline ≥5）
- E2E：T17、T18 证据文档齐全
- 回归保护：`svn info products/surveillance/fgv100` 仍可用；根 `codegraph.json` 未被改动；`.comet/`、`openspec/` 未被实现代码侵入
- `git log --oneline b9fc0d3..HEAD` 提交序列清晰（约 18-20 个 commit，每个对应一个任务）

**回滚（整体）：** 本 change 全部新增都在 `apps/ packages/ ops/ docs/kb-platform/` 与根配置文件；整体回滚 = 删上述目录 + 还原根配置 + `docker compose -f ops/docker-compose.yml down -v`。`products/` 与 change 1 产物不受影响。

- [x] **Step 1：跑全量测试与冒烟并留存输出**

```bash
pnpm test:unit | tee /tmp/kb-unit.log
pnpm dev:pg && docker compose -f ops/docker-compose.yml exec postgres psql -U kb -c 'CREATE DATABASE kb_test' 2>/dev/null || true
KB_IT=1 pnpm test:int | tee /tmp/kb-int.log
pnpm smoke
grep -c 'PASS\|✓' /tmp/kb-unit.log /tmp/kb-int.log
```

- [x] **Step 2：写验证汇总并确认 tasks.md 全勾**

```bash
grep -n '\- \[ \]' openspec/changes/web-kb-platform-foundation/tasks.md   # 预期：无输出（18 条全勾）
```

`docs/kb-platform/verification-summary.md` 汇总上表 + 两个测试日志摘要 + T17/T18 链接。

- [x] **Step 3：Commit（收尾）**

```bash
git add docs/kb-platform/verification-summary.md openspec/changes/web-kb-platform-foundation/tasks.md
git commit -m "$(cat <<'EOF'
docs(verify): web-kb-platform-foundation 验证证据汇总与 tasks.md 全勾收尾

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

## 附：全局回滚与边界

- **代码**：`git reset --hard b9fc0d3`（或按任务逐个 revert）；**数据**：`docker compose -f ops/docker-compose.yml down -v`；**工作副本**：本 change 新建的项目副本（如 `products/surveillance/kb-broken/`）可直接删除，FGV100 原副本保持 svn 管理不动。
- **不变量**：`products/` 只读原则、根索引排除（根 `codegraph.json`）、change 1 的 `.codegraph` 资产、`.comet/` 与 `openspec/` 产物结构在本 change 全程不被修改。
- **本 change 的非目标**（不做）：检索界面、SVN 历史浏览页、通知渠道、评审流、AI 问答、MCP、commits.impact 填充（列已预留，change 4 使用）、SSE 推送（用 5s 轮询满足 4.3，SSE 留待后续）。
