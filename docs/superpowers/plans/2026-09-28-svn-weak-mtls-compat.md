---
change: svn-weak-mtls-compat
design-doc: docs/superpowers/specs/2026-09-28-svn-weak-mtls-compat-design.md
base-ref: b8031a0ed5b486f51ae8c045db45034b9fe0f14e
archived-with: 2026-09-28-svn-weak-mtls-compat
---

# svn-weak-mtls-compat 实施计划（扩围组 3/4/5/6：p12 上传期自动转换）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 管理端直接上传发证原件（RC2-40 老 p12）——api 上传时探测老加密、自动转 AES-256 入库；错密码/损坏 400 拒绝；openssl CLI 缺失降级原样入库；配套镜像 openssl CLI、runbook 定案重写与终验。

**架构：** 方案二（上传时转换，Design Doc §2 定案）。转换知识收口在新模块 `packages/svn-client/src/p12.ts` 单入口 `prepareClientCertP12`（默认 probe → legacy probe → 两步转换 → 出口自证，全程 tmpfs）；api 在 `buildCredBlob` 集成（函数异步化，对外签名不变）；worker / svn-client 物化段零改；`Dockerfile.node` 运行段补 openssl CLI。存量 RC2 不迁移，由管理端重传一次解决。

**技术栈：** Node 22 (CommonJS)、vitest 2.1.9（从仓库根跑）、NestJS（api）、openssl 3.x CLI（alpine `openssl` 包，`legacy.so` 随包）、docker / docker compose。

**Spec：** `docs/superpowers/specs/2026-09-28-svn-weak-mtls-compat-design.md`（本计划的论证来源，执行者须同时读它）；背景：`openspec/changes/svn-weak-mtls-compat/{proposal.md,design.md}`；任务边界：`openspec/changes/svn-weak-mtls-compat/tasks.md`。

## 全局约束

- **范围**：只做 tasks.md 未勾选的 3.1 / 3.2 / 4.1 / 4.2 / 5.1 / 5.2 / 6.1 / 6.2。组 1/2（args.ts 豁免 `other`、SECLEVEL=0 conf、六服务 restart）已提交（`0c6fa3a`、`e371788`），**不纳入、不改动**。base-ref `b8031a0ed5b486f51ae8c045db45034b9fe0f14e`（当前 HEAD 即它；工作区唯一脏文件是 untracked 的 runbook 旧稿，由任务 6.1 处理）。
- **测试一律从仓库根跑**：vitest config（include 与 `@kb/*` alias）都在根——`pnpm vitest run <路径>`；不得 `cd packages/svn-client` 后跑。
- **vitest 2.1.9 教训**：`describe.skipIf(...)` 的 describe 体在收集期仍会执行——模块顶层不得有 mkdtemp/写文件等副作用；能力检测用 `spawnSync` 纯命令探测，fixture 生成放 `beforeAll`。
- **openssl 3.0 已知坑**：`openssl pkcs12 -legacy -export`（p12 输入直接重打包）报 "Could not read private key"——**必须两步法**（`-legacy -nodes` 解 bundle → 拆 PEM → `-export` 重打包），不得走单命令捷径。
- **凭据安全红线**：真实 p12 密码与 SVN Basic 密码（即已泄漏进聊天记录的那两个值，下称「泄漏值」）——代码/测试/文档/计划/日志/提交信息/错误信息中**一个字符都不能出现**（包括前缀提示形态）；同样不落 email auth code、admin 密码。测试 fixture 一律自签证书（`CN=kbtest`）+ 哑密码 `testpass1234`。审计 detail 白名单纪律：绝不包含凭据材料（p12 字节、密码、base64）。
- **products/ 数据区只读**：本计划不触碰 `products/`。
- **提交切面**：常规前缀 `feat:` / `test:` / `docs:` / `chore:`（**不用** `tweak:`），每任务一提交，提交信息末尾带 Co-Authored-By 行（会话系统提醒给定）。tasks.md 的勾选由 Comet workflow 的 task-checkoff 机制处理，不在本计划步骤内。
- **实现写入的 Comet 语境**：当前 change=svn-weak-mtls-compat、phase=build（允许普通实现写入）。若 Hook 拒绝写入，按拒绝信息恢复 workflow，不得绕过。

## 文件结构总览

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `packages/svn-client/src/p12.ts` | 新建 | p12 探测/转换唯一收口：`P12Error` / `OpensslMissingError` / `isOpensslMissing` / `prepareClientCertP12` / `maskP12ArgForLog` |
| `packages/svn-client/src/index.ts` | 修改 1 行 | 追加 `export * from './p12';` |
| `packages/svn-client/src/p12.spec.ts` | 新建 | p12 模块单测（fixture 由 openssl CLI 现场生成） |
| `apps/api/src/projects/projects.service.ts` | 修改 | `buildCredBlob` 异步化 + 转换集成 + `P12Error`→400 + ENOENT 降级 + 转换审计 |
| `packages/kb-core/src/audit.ts` | 修改（仅注释） | 给 `'cred'` kind 补 detail 白名单注释 |
| `apps/api/src/projects/projects-cred-p12.spec.ts` | 新建 | api 三态单测（mock p12 helper） |
| `ops/Dockerfile.node` | 修改 1 行 | 运行段 `apk add` 追加 `openssl` |
| `docs/kb-platform/server-deploy-runbook.md` | 重写 §9 等 | 定案根因链 + 部署根修正 + B 迭代实录（untracked 旧稿一并纳入版本管理） |

任务依赖：3.1 → 3.2 →（4.1、4.2 依赖 3.1 的导出）→ 5.1 → 5.2 → 6.1 → 6.2。按编号顺序执行。

---

### Task 3.1: p12 转换模块（tasks.md 3.1）

**Files:**
- Create: `packages/svn-client/src/p12.ts`
- Modify: `packages/svn-client/src/index.ts`（在 `export * from './client';` 之后追加 `export * from './p12';`）

**Interfaces:**
- Consumes: 无（新叶子模块；spawn/临时目录惯例参照同包 `client.ts` 的 `run()`/`spawnSvn()`/`maskArgForLog()`）。
- Produces（后续任务与外部依赖的精确签名）:
  - `export const P12_UNREADABLE_MSG = '客户端证书 p12 无法读取：密码错误或文件损坏'`
  - `export class P12Error extends Error`（`message` 恒为统一文案；可选只读字段 `debug?: { cmd: string; stderr: string }` 仅供服务端排障，**不回传客户端**）
  - `export class OpensslMissingError extends Error`（`readonly code = 'OPENSSL_MISSING'`）
  - `export function isOpensslMissing(e: unknown): boolean`（按 `code === 'OPENSSL_MISSING'` 判定，不依赖 instanceof）
  - `export function maskP12ArgForLog(a: string, prev: string | undefined): string`（纯函数，导出供直测）
  - `export interface PrepareP12Options { opensslBin?: string; timeoutMs?: number }`
  - `export async function prepareClientCertP12(p12: Buffer, password: string | undefined, opts?: PrepareP12Options): Promise<{ buffer: Buffer; converted: boolean }>`

- [x] **Step 1: 写 `p12.ts` 的头部——常量、错误类、判定函数、脱敏纯函数**

```typescript
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** P12Error 统一文案：不细分「密码错」与「文件坏」，防探测（api 直接以此回 400） */
export const P12_UNREADABLE_MSG = '客户端证书 p12 无法读取：密码错误或文件损坏';

/** 密码错 / 非 p12 / 损坏 / 转换或自证失败一律此错误；debug（脱敏命令串 + stderr 截断）只进服务端日志 */
export class P12Error extends Error {
  constructor(public readonly debug?: { cmd: string; stderr: string }) {
    super(P12_UNREADABLE_MSG);
    this.name = 'P12Error';
  }
}

/** openssl CLI 缺失（spawn ENOENT）：api 捕获后降级 pass-through（原样入库，沿用旧行为） */
export class OpensslMissingError extends Error {
  readonly code = 'OPENSSL_MISSING' as const;
  constructor() {
    super('openssl CLI 不可用（spawn ENOENT），无法探测/转换客户端证书 p12');
    this.name = 'OpensslMissingError';
  }
}

/** 按 code 判定（不依赖 instanceof，跨模块实例仍可判） */
export function isOpensslMissing(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'OPENSSL_MISSING';
}

/** p12 命令串脱敏的单参数规则（参照 client.ts maskArgForLog 惯例）：
 * 1. 前一个 argv 是 -passin/-passout → 整值盖掉；
 * 2. 兜底：以 pass: 开头的值 → 盖成 pass:***（相邻关系丢失时也不漏）；
 * 3. 其余含空白/引号的参数 JSON 引号化。 */
export function maskP12ArgForLog(a: string, prev: string | undefined): string {
  if (prev === '-passin' || prev === '-passout') return '***';
  if (a.startsWith('pass:')) return 'pass:***';
  return /[\s"]/.test(a) ? JSON.stringify(a) : a;
}
```

- [x] **Step 2: 写私有 `runOpenssl` helper（spawn 语义）**

语义清单（不导出）：
- 签名 `runOpenssl(args: string[], opts: Required<Pick<PrepareP12Options,'opensslBin'|'timeoutMs'>>): Promise<{ ok: boolean; stderr: string }>`——`ok` = exit code 0；stdout 不收集（全部子命令的产物走文件）。
- `spawn(opts.opensslBin, args, { env: { ...process.env, LC_ALL: 'C.UTF-8' } })`（同 `client.ts:spawnSvn` 惯例）。
- 超时（默认 10000ms）：`child.kill('SIGKILL')` 并 reject `new P12Error({ cmd, stderr: 截断(stderr) })`。
- `child.on('error')`：`e.code === 'ENOENT'` → reject `new OpensslMissingError()`；其他 → reject `new P12Error({ cmd, stderr: 截断(stderr) })`。
- 非 0 退出码**不 reject**（resolve `{ ok: false, stderr }`）——probe 语义里「默认 provider 读不出 RC2」是控制流不是异常。
- 错误对象里的 `cmd` 一律用 `maskP12ArgForLog` 逐参构造（`args.map((a, i) => maskP12ArgForLog(a, args[i-1]))`）；`stderr` 截断 400 字符。**密码绝不落错误对象。**

- [x] **Step 3: 写私有 `splitPemBlocks` helper 与主流程 `prepareClientCertP12`**

PEM 拆分规则（openssl 3 `-nodes` 解出的 bundle）：
- 正则 `/-----BEGIN ([A-Z0-9 ]+)-----[\s\S]*?-----END \1-----/g` 全局匹配，收集 `{ label, text }`。
- key = **第一个** label 含 `PRIVATE KEY` 的块（兼容 `PRIVATE KEY`（PKCS#8）与 `RSA PRIVATE KEY`（PKCS#1））；certs = label === `CERTIFICATE` 的块数组，**首者为实体证书、其余为链**（fgv100 原件含 2 证书，dev 手工两步法已验证此拆分算法，Design Doc §8）。
- 缺 key 或 certs 为空 → `P12Error`。

主流程（`passArg(pw)` = `` `pass:${pw ?? ''}` ``，无密码 p12 用空密码串）：
1. `dir = await mkdtemp(join(tmpdir(), 'kb-p12-'))`，`try { ... } finally { await rm(dir, { recursive: true, force: true }) }`（同 `client.ts:run` 物化段惯例，M-4）。
2. 写 `in.p12`（原件字节）。
3. **默认 probe**：`pkcs12 -info -in in.p12 -passin <pw> -noout`（**无 `-legacy`**）→ `ok` ⇒ `return { buffer: p12, converted: false }`（现代 AES 直通，零转换开销）。
4. **legacy probe**：同命令追加 `-legacy` → `ok` ⇒ 判定老加密进入转换；仍失败 ⇒ `throw new P12Error({ cmd, stderr })`（错密码/非 p12/损坏统一出口）。
5. **两步法第一步**：`pkcs12 -legacy -in in.p12 -passin <pw> -nodes -out bundle.pem` → `!ok` ⇒ `P12Error`。
6. 读 `bundle.pem` 拆块 → 写 `key.pem`（key 块）、`cert.pem`（实体证书）、`chain.pem`（链，仅当 certs.length > 1）。
7. **两步法第二步**：`pkcs12 -export -inkey key.pem -in cert.pem [-certfile chain.pem] -name kb-client -passout <pw> -out aes.p12` → `!ok` ⇒ `P12Error`（openssl 3 默认输出即 AES-256/SHA-256）。
8. **出口自证**：读 `aes.p12`，对它再跑一次默认 probe（第 3 步同款命令、`-in aes.p12`）→ `ok` ⇒ `return { buffer: aes, converted: true }`；否则 `P12Error`（防御转换损坏）。

文件头注释写明：为什么两步法（`-legacy -export` 的 p12 输入直接重打包在 openssl 3.0 报 "Could not read private key"）、为什么统一文案不细分原因（防探测）、中间文件全在 tmpfs 且 finally 删除。

- [x] **Step 4: `index.ts` 追加导出，构建包**

`packages/svn-client/src/index.ts` 追加一行 `export * from './p12';`，然后 `pnpm --filter @kb/svn-client build` 通过（tsc 无类型错误）。

- [x] **Step 5: ad hoc 实测验证（正式 spec 在 Task 3.2）**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
pnpm --filter @kb/svn-client build
export T=$(mktemp -d)
openssl req -x509 -newkey rsa:2048 -keyout $T/key.pem -out $T/cert.pem -days 1 -nodes -subj /CN=kbtest
openssl pkcs12 -export -legacy -inkey $T/key.pem -in $T/cert.pem -name kb-client -passout pass:testpass1234 -out $T/rc2.p12
openssl pkcs12 -export -inkey $T/key.pem -in $T/cert.pem -name kb-client -passout pass:testpass1234 -out $T/aes.p12
T=$T node -e '
const fs=require("fs");
const {prepareClientCertP12,P12Error,isOpensslMissing}=require("./packages/svn-client/dist/p12.js");
(async()=>{
  const rc2=fs.readFileSync(process.env.T+"/rc2.p12"), aes=fs.readFileSync(process.env.T+"/aes.p12");
  const a=await prepareClientCertP12(aes,"testpass1234");
  console.log("modern:",a.converted===false,a.buffer.equals(aes));
  const b=await prepareClientCertP12(rc2,"testpass1234");
  console.log("rc2-converted:",b.converted===true,!b.buffer.equals(rc2));
  fs.writeFileSync(process.env.T+"/out.p12",b.buffer);
  try{await prepareClientCertP12(rc2,"wrong-password-xx");console.log("wrongpw: NO-ERROR-BUG");}
  catch(e){console.log("wrongpw:",e instanceof P12Error,e.message,e.debug?e.debug.cmd.includes("testpass1234")===false:"no-debug");}
  try{await prepareClientCertP12(Buffer.from("garbage not a p12"),"x");console.log("garbage: NO-ERROR-BUG");}
  catch(e){console.log("garbage:",e instanceof P12Error);}
  try{await prepareClientCertP12(aes,"x",{opensslBin:"/nonexistent/openssl-bin"});console.log("missing: NO-ERROR-BUG");}
  catch(e){console.log("opensslMissing:",isOpensslMissing(e));}
})().catch(e=>{console.error(e);process.exit(1)});'
openssl pkcs12 -info -in $T/out.p12 -passin pass:testpass1234 -noout >/dev/null && echo "repack-readable-by-default-provider: OK"
rm -rf $T
```

**验证（命令+预期）**：上行脚本输出——`modern: true true`、`rc2-converted: true true`、`wrongpw: true 客户端证书 p12 无法读取：密码错误或文件损坏 true`（debug.cmd 不含密码）、`garbage: true`、`opensslMissing: true`、`repack-readable-by-default-provider: OK`（转换件密码保持且默认 provider 可读，独立于模块再证一次）。任何一行不符即停，修复后再继续。

- [x] **Step 6: 提交**

```bash
git add packages/svn-client/src/p12.ts packages/svn-client/src/index.ts
git commit -m "feat(svn-client): p12 客户端证书 RC2→AES-256 转换模块（probe+两步法+出口自证）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3.2: p12 模块单测（tasks.md 3.2）

**Files:**
- Create: `packages/svn-client/src/p12.spec.ts`

**Interfaces:**
- Consumes: Task 3.1 的全部导出（`prepareClientCertP12` / `P12Error` / `isOpensslMissing` / `maskP12ArgForLog`）。
- Produces: 无（测试文件）。

- [x] **Step 1: 模块顶层同步能力检测 + `describe.skipIf`**

用 `spawnSync`（**不是**异步 spawn，也不能写任何文件——vitest 2.1.9 收集期会执行模块顶层）：

```typescript
import { spawnSync } from 'node:child_process';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { P12Error, isOpensslMissing, maskP12ArgForLog, prepareClientCertP12 } from './p12';

const run = promisify(execFile);
const DUMMY_PW = 'testpass1234';   // 哑密码，绝不使用真实凭据

/** 同步探测：openssl 存在且 legacy provider 可加载（RC2 依赖）。纯命令探测、零文件副作用。 */
const OPENSSL_OK = (() => {
  const v = spawnSync('openssl', ['version'], { stdio: 'ignore', timeout: 5000 });
  if (v.error || v.status !== 0) return false;
  const legacy = spawnSync('openssl', ['list', '-providers', '-provider', 'legacy'], { stdio: 'ignore', timeout: 5000 });
  return legacy.status === 0;
})();

const d = describe.skipIf(!OPENSSL_OK)('prepareClientCertP12（依赖 openssl CLI + legacy provider，缺失时跳过）', () => { /* Step 2-4 */ });
```

若某环境不识别 `list -providers -provider legacy` 形态，退回等价探测（如直接生成 RC2 fixture 失败即跳过）——但**检测必须保持同步、零文件副作用**。

- [x] **Step 2: `beforeAll` 生成 fixtures（mkdtemp/写文件只放这里——vitest 2.1.9 教训）**

```typescript
let dir = '';
let rc2P12: Buffer; let aesP12: Buffer; let certPem: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kb-p12-spec-'));
  const key = join(dir, 'key.pem'); certPem = join(dir, 'cert.pem');
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', key, '-out', certPem,
    '-days', '1', '-nodes', '-subj', '/CN=kbtest']);
  await run('openssl', ['pkcs12', '-export', '-legacy', '-inkey', key, '-in', certPem,
    '-name', 'kb-client', '-passout', `pass:${DUMMY_PW}`, '-out', join(dir, 'rc2.p12')]);
  await run('openssl', ['pkcs12', '-export', '-inkey', key, '-in', certPem,
    '-name', 'kb-client', '-passout', `pass:${DUMMY_PW}`, '-out', join(dir, 'aes.p12')]);
  const { readFile } = await import('node:fs/promises');
  rc2P12 = await readFile(join(dir, 'rc2.p12')); aesP12 = await readFile(join(dir, 'aes.p12'));
});
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });
```

- [x] **Step 3: 写 openssl 依赖的用例（放在 skipIf 的 describe 内）**

1. **modern 直通**：`prepareClientCertP12(aesP12, DUMMY_PW)` → `converted === false` 且 `buffer.equals(aesP12)`。
2. **legacy 判定 + 转换闭环**：`(rc2P12, DUMMY_PW)` → `converted === true`；把 `buffer` 写入临时文件后用 **openssl CLI 独立复核**三条：
   - 默认 provider（无 `-legacy`）`pkcs12 -info -in <file> -passin pass:testpass1234 -noout` exit 0（转换件默认可读、密码保持）；
   - `openssl pkcs12 -in <file> -passin pass:testpass1234 -nodes` 的 stdout 含 `-----BEGIN CERTIFICATE-----`；
   - 从该 stdout 拆出证书块写临时文件，`openssl x509 -noout -subject` 的输出与原 fixture `cert.pem` 的同命令输出一致（均为 `subject=CN = kbtest` 形态，证书保留）。
3. **错密码**：`(rc2P12, 'definitely-wrong')` → rejects `P12Error`（`instanceof` 为真、`message` 为统一文案、`e.debug?.cmd` 不含 `testpass1234`）。
4. **垃圾字节**：`(Buffer.from('this is not a p12 file at all'), 'x')` → rejects `P12Error`。

- [x] **Step 4: 写不依赖 openssl 的用例（独立 describe，不套 skipIf——openssl 缺失的环境也要跑）**

1. **argv 脱敏纯函数**：`maskP12ArgForLog('pass:sec', '-passin') === '***'`、`('pass:sec', '-passout') === '***'`、`('pass:sec', undefined) === 'pass:***'`、`('-in', 'whatever') === '-in'`、`('a b"c', undefined)` 为 JSON 引号化形态。
2. **openssl 缺失语义**：`prepareClientCertP12(Buffer.from('x'), 'y', { opensslBin: '/nonexistent/openssl-bin' })` → rejects，且 `isOpensslMissing(err) === true`。

- [x] **Step 5: 从仓库根跑并确认**

**验证（命令+预期）**：
```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
pnpm vitest run packages/svn-client/src/p12.spec.ts
```
预期：本机（有 openssl 且 legacy 可加载）全部用例 **PASS、0 skipped**；若输出显示 skipped，先排查本机 openssl/legacy 缺失（此时用例在容器冒烟 Task 5.2 覆盖，但需在执行记录里写明跳过原因）。同时 `pnpm vitest run packages/svn-client/src/` 确认包内既有用例无回归。

- [x] **Step 6: 提交**

```bash
git add packages/svn-client/src/p12.spec.ts
git commit -m "test(svn-client): p12 转换单测（openssl 现场生成 fixture + 五类用例 + skipIf 同步检测）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4.1: api 上传链集成（tasks.md 4.1）

**Files:**
- Modify: `apps/api/src/projects/projects.service.ts`
  - imports 区（约 1-20 行）
  - `PreparedCred` 接口（约 31-37 行）
  - `prepareCred`（约 56-83 行，改 `buildCredBlob` 调用处）
  - `buildCredBlob`（约 85-135 行，改 p12 分支并异步化）
  - `create`（约 173-192 行，INSERT 后加审计）
  - `update`（约 194-278 行，UPDATE 成功后加审计）
- Modify: `packages/kb-core/src/audit.ts`（仅注释：在 `'cred'` 所在联合分支旁补一行白名单说明 `{op:'p12-convert'}`——无材料）

**Interfaces:**
- Consumes: Task 3.1 的 `prepareClientCertP12` / `P12Error` / `isOpensslMissing`（经 `@kb/svn-client`）；`writeAudit` / `AuditKind`（`@kb/kb-core` 已导出，`'cred'` 已在联合类型中，无需改类型）。
- Produces: `buildCredBlob` 内部形态变化（私有方法，返回 `Promise<{ blob: SvnAuth | null; p12Converted: boolean }>`）；`PreparedCred` 增加 `converted: boolean`。对外 `create`/`update` 签名**不变**。

- [x] **Step 1: 先精读现状（用 codegraph 或 Read），确认行号与上下文再动手**

`codegraph explore "buildCredBlob prepareCred"` 或 Read `apps/api/src/projects/projects.service.ts` 全文。本计划引用的行为基线：`buildCredBlob` 当前为同步私有方法，p12 分支只做 base64 严格性回读校验与 100KB 上限；`clientCertPassword` 的合并发生在 p12 分支**之后**。

- [x] **Step 2: 改 imports 与类成员**

- `import type { SvnAuth } from '@kb/svn-client';` → `import { P12Error, isOpensslMissing, prepareClientCertP12, type SvnAuth } from '@kb/svn-client';`
- `@kb/kb-core` 的 import 追加 `writeAudit`。
- `@nestjs/common` 的 import 追加 `Logger`；类内加 `private readonly logger = new Logger(ProjectsService.name);`

- [x] **Step 3: `buildCredBlob` 异步化 + p12 分支改造**

签名改 `private async buildCredBlob(...): Promise<{ blob: SvnAuth | null; p12Converted: boolean }>`。p12 分支（保留既有 base64 校验与上限不动）替换为：

```typescript
let p12Converted = false;
let clientCertP12Base64 = existing?.clientCertP12Base64;
if (c.clientCertP12Base64 !== undefined) {
  if (c.clientCertP12Base64 === '') clientCertP12Base64 = undefined;   // 空串=清除（不触发转换）
  else {
    const normalized = c.clientCertP12Base64.replace(/\s+/g, '');
    const decoded = Buffer.from(normalized, 'base64');
    if (decoded.length === 0 || decoded.toString('base64') !== normalized) {
      throw new BadRequestException('clientCertP12Base64 不是合法的 base64');
    }
    if (decoded.length > CERT_MAX_BYTES) throw new BadRequestException('客户端证书超过 100KB 上限（按解码后大小）');
    clientCertP12Base64 = normalized;   // 兜底=原样（openssl 缺失降级时保持此值）
    // 探测/转换用的密码 = 将来落库的合并值（本次提交优先，缺省沿用存量）——
    // 与下方 clientCertPassword 合并逻辑保持同一语义
    const effectivePassword = c.clientCertPassword !== undefined
      ? c.clientCertPassword : existing?.clientCertPassword;
    try {
      const prepared = await prepareClientCertP12(decoded, effectivePassword);
      clientCertP12Base64 = prepared.buffer.toString('base64');
      p12Converted = prepared.converted;
    } catch (e) {
      if (e instanceof P12Error) throw new BadRequestException(e.message);   // 统一文案，不细分原因
      if (isOpensslMissing(e)) {
        // 弱环境不挡上传：warn + 原样入库（维持「上传不深检」旧行为，失败留给同步期暴露）
        this.logger.warn('openssl CLI 不可用（ENOENT）：客户端证书 p12 未探测/转换，原样入库');
      } else throw e;
    }
  }
}
```

方法末尾 `return { blob: hasAny ? blob : null, p12Converted };`。**边界**：存量 p12（请求未带新 p12）不触碰——`prepareClientCertP12` 只在新上传分支调用；回显/掩码/`has_client_cert` 逻辑零改。

- [x] **Step 4: `prepareCred` 接新返回形态，`PreparedCred` 加 `converted`**

```typescript
const { blob, p12Converted } = await this.buildCredBlob(c, existing);
if (!blob) return null;
// ...既有 triple/masked/hasCert/hasClientCert 不动...
return { triple: ..., masked: ..., hasCert: ..., hasClientCert: ..., converted: p12Converted };
```

- [x] **Step 5: `create` / `update` 写转换审计（kind='cred'，detail 白名单恰为 `{op:'p12-convert'}`）**

- `create`：INSERT 成功取到 `inserted[0].id` 后、`return await this.get(...)` 前：
  `if (cred?.converted) await writeAudit(this.ds, inserted[0].id, 'cred', 'ok', { op: 'p12-convert' });`
- `update`：`if (!r[0]) throw ...` 之后：
  `if (cred?.converted) await writeAudit(this.ds, id, 'cred', 'ok', { op: 'p12-convert' });`
- 审计写在业务写之后、非事务（信息性标记；与 access.service 的事务内审计不同流，可接受）。detail **只有** `op` 一个键——不含任何凭据材料。
- `packages/kb-core/src/audit.ts`：在 `AuditKind` 联合中 `'cred'` 附近补注释一行：`// 'cred'：凭据面事件。当前唯一写入方=api 上传 p12 转换，detail 白名单 {op:'p12-convert'}——无凭据材料。`

- [x] **Step 6: 既有 api 用例回归 + 类型检查**

**验证（命令+预期）**：
```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
pnpm vitest run --exclude "**/*.int.spec.ts" apps/api/src/projects/
pnpm --filter @kb/api build
```
预期：`projects-delegation.spec.ts`、`projects-config.spec.ts` 等既有用例全 PASS（异步化无行为漂移）；api tsc 构建无类型错误。

- [x] **Step 7: 提交**

```bash
git add apps/api/src/projects/projects.service.ts packages/kb-core/src/audit.ts
git commit -m "feat(api): 上传客户端证书自动转 AES-256（错密码/损坏 400、openssl 缺失降级、转换审计）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4.2: api 侧单测（tasks.md 4.2）

**Files:**
- Create: `apps/api/src/projects/projects-cred-p12.spec.ts`

**Interfaces:**
- Consumes: Task 4.1 后的 `ProjectsService.create/update`；Task 3.1 的 `P12Error`；`@kb/shared` 的 `createCredentialCipher`（解密 fake INSERT 参数里的三元组，断言入库 blob——参照 `apps/api/test/channels.service.spec.ts:152` 的既有手法）。
- Produces: 无（测试文件）。

- [x] **Step 1: 搭骨架——vi.mock p12 helper + fake DataSource + KB_MASTER_KEY**

```typescript
import 'reflect-metadata';
import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCredentialCipher } from '@kb/shared';
import { P12Error, prepareClientCertP12 } from '@kb/svn-client';
import type { SessionUser } from '../auth/sessions.guard';
import { ProjectsService } from './projects.service';

// 部分模拟：只换 prepareClientCertP12，其余导出（含 P12Error 类本体）保持真实——
// instanceof 断言才能成立
vi.mock('@kb/svn-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kb/svn-client')>()),
  prepareClientCertP12: vi.fn(),
}));

const admin: SessionUser = { id: 1, username: 'a', role: 'admin' };
const B64 = (s: string) => Buffer.from(s).toString('base64');
```

fake DataSource 抄 `projects-delegation.spec.ts` 的 `makeService`（记录 `{sql, params}`；`UPDATE` 回 `[{id}]`，其余回 `[VIEW_ROW]`）。`beforeAll` 里 `process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 9).toString('base64');`（既有 int spec 同款手法）；`beforeEach` 里 `vi.mocked(prepareClientCertP12).mockReset()`。

- [x] **Step 2: 三态用例 + 回归用例**

1. **直存（modern）**：mock resolve `{ buffer: Buffer.from('kb-p12-modern'), converted: false }`；`create()` 带 `credentials { username:'u', password:'p', clientCertP12Base64: B64('kb-p12-modern'), clientCertPassword:'x' }` → 解密 INSERT 参数（params[4..6] 三元组）后 `blob.clientCertP12Base64 === B64('kb-p12-modern')`；`calls` 中**无** `sync_events` INSERT。
2. **转换 + 审计**：mock resolve `{ buffer: Buffer.from('converted-aes-bytes'), converted: true }` → 入库 `blob.clientCertP12Base64 === B64('converted-aes-bytes')`；恰有一条 `sql` 含 `INSERT INTO sync_events` 的调用，`params` deep equal `[7, 'cred', 'ok', '{"op":"p12-convert"}']`。
3. **抛错 → 400**：mock reject `new P12Error()` → `create()` rejects `BadRequestException` 且 message 为统一文案；`calls.length === 0`（prepareCred 先于 INSERT 抛出，零落库）。
4. **OPENSSL_MISSING 降级 pass-through**：mock reject `Object.assign(new Error('spawn ENOENT'), { code: 'OPENSSL_MISSING' })` → `create()` 正常 resolve；入库 blob 仍是**原 base64**；无 `sync_events` 写入。
5. **update 路径镜像**（用例 2 的 update 版）：`update(7, { credentials: {...同上} }, admin)` → UPDATE 参数首三列为转换后三元组 + `sync_events` 审计行存在（既有 UPDATE/读回 fake 形态沿用 delegation spec）。
6. **回归——空串清除**：`credentials { clientCertP12Base64: '' }` → `prepareClientCertP12` **未被调用**，blob 无 p12 字段；**回归——无新 p12 不触碰**：`credentials { username:'u', password:'p' }` → mock 未被调用。

- [x] **Step 3: 跑新用例 + api 单测全量**

**验证（命令+预期）**：
```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
pnpm vitest run apps/api/src/projects/projects-cred-p12.spec.ts
pnpm test:unit
```
预期：新 spec 全 PASS；`pnpm test:unit`（排除 int）全绿——api 全量回归确认异步化无漂移。

- [x] **Step 4: 提交**

```bash
git add apps/api/src/projects/projects-cred-p12.spec.ts
git commit -m "test(api): p12 上传三态单测（直存/转换+审计/400）+ openssl 缺失降级与存量不触碰回归

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5.1: 镜像运行段补 openssl（tasks.md 5.1）

**Files:**
- Modify: `ops/Dockerfile.node`（运行段唯一一条 `apk add` 行）

**Interfaces:**
- Consumes: 无。
- Produces: 运行镜像含 `openssl` CLI 与 `/usr/lib/ossl-modules/legacy.so`（Task 5.2 冒烟与线上 api 转换依赖）。

- [x] **Step 1: 改 `apk add` 行与其上方注释**

`RUN apk add --no-cache subversion && npm i -g @colbymchenry/codegraph`
→ `RUN apk add --no-cache subversion openssl && npm i -g @colbymchenry/codegraph`

上方注释（"worker 运行时需要 svn 与 codegraph CLI…"）追加一句：api 运行期还需 openssl CLI 做 p12 RC2→AES-256 上传转换（`legacy.so` 随 `openssl` 包安装，`/usr/lib/ossl-modules/`）；只加运行段——转换只发生在运行期 api，构建段不需要。

- [x] **Step 2: 构建冒烟镜像（带代理 build-arg，内存既定代理）并验证运行段产物**

**验证（命令+预期）**：
```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
docker build -f ops/Dockerfile.node \
  --build-arg HTTP_PROXY=http://192.168.50.32:7890 \
  --build-arg HTTPS_PROXY=http://192.168.50.32:7890 \
  -t kb-p12-smoke:latest .
docker run --rm kb-p12-smoke:latest sh -c 'command -v openssl && openssl version && ls -l /usr/lib/ossl-modules/legacy.so'
```
预期：输出 `/usr/bin/openssl`、`OpenSSL 3.x`、`legacy.so` 文件条目三者齐备（构建约数分钟，依赖层未变时更快）。此镜像保留给 Task 5.2 用。

- [x] **Step 3: 提交**

```bash
git add ops/Dockerfile.node
git commit -m "chore(ops): Dockerfile.node 运行段补 openssl CLI（api p12 转换，legacy.so 随包；构建段不加）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5.2: 容器冒烟（tasks.md 5.2）

**Files:**
- 无仓库文件改动（纯验证任务，无提交；实测结论摘录进 Task 6.1 的 runbook §9）。

**Interfaces:**
- Consumes: Task 5.1 的 `kb-p12-smoke:latest` 镜像；`ops/openssl-seclevel0.cnf`；Task 3.1 构建产物 `packages/svn-client/dist/p12.js`（已在镜像 `/app` 内，CommonJS）。

- [x] **Step 1: CLI 层冒烟——probe 语义 + 两步转换（挂 SECLEVEL=0 conf 环境）**

容器以与 compose 相同的 `OPENSSL_CONF` 环境与 `:ro` 挂载运行——**转换在该环境下成功即是「conf 不影响 `openssl pkcs12` provider 行为」的实证**（Design Doc §3.4 要求）：

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
docker run --rm \
  -v "$PWD/ops/openssl-seclevel0.cnf:/etc/kb/openssl-seclevel0.cnf:ro" \
  -e OPENSSL_CONF=/etc/kb/openssl-seclevel0.cnf \
  kb-p12-smoke:latest sh -eu -c '
    T=$(mktemp -d /tmp/p12smoke.XXXXXX); trap "rm -rf $T" EXIT   # 测试产物全在 /tmp 且退出即清
    openssl req -x509 -newkey rsa:2048 -keyout $T/key.pem -out $T/cert.pem -days 1 -nodes -subj /CN=kbtest 2>/dev/null
    openssl pkcs12 -export -legacy -inkey $T/key.pem -in $T/cert.pem -name kb-client -passout pass:testpass1234 -out $T/rc2.p12
    if openssl pkcs12 -info -in $T/rc2.p12 -passin pass:testpass1234 -noout >/dev/null 2>&1; then
      echo "FAIL: 默认 provider 不应读出 RC2"; exit 1; else echo "OK: 默认 provider 读不出 RC2（预期）"; fi
    openssl pkcs12 -info -legacy -in $T/rc2.p12 -passin pass:testpass1234 -noout >/dev/null 2>&1 && echo "OK: legacy probe 通过"
    openssl pkcs12 -legacy -in $T/rc2.p12 -passin pass:testpass1234 -nodes -out $T/bundle.pem
    awk "/BEGIN CERTIFICATE/{c++} c==1{print} /END CERTIFICATE/ && c==1{exit}" $T/bundle.pem > $T/cert.pem
    awk "/BEGIN .*PRIVATE KEY/{k=1} k{print} /END .*PRIVATE KEY/ && k{exit}" $T/bundle.pem > $T/key.pem
    openssl pkcs12 -export -inkey $T/key.pem -in $T/cert.pem -name kb-client -passout pass:testpass1234 -out $T/aes.p12
    openssl pkcs12 -info -in $T/aes.p12 -passin pass:testpass1234 -noout >/dev/null && echo "OK: 两步转换产物默认 provider 可读（OPENSSL_CONF=seclevel0 环境）"'
```

- [x] **Step 2: 模块层冒烟——容器内跑编译产物 `dist/p12.js`**

```bash
docker run --rm \
  -v "$PWD/ops/openssl-seclevel0.cnf:/etc/kb/openssl-seclevel0.cnf:ro" \
  -e OPENSSL_CONF=/etc/kb/openssl-seclevel0.cnf \
  kb-p12-smoke:latest node -e '
const {execFileSync}=require("child_process"); const fs=require("fs"); const os=require("os"); const path=require("path");
const {prepareClientCertP12}=require("/app/packages/svn-client/dist/p12.js");
(async()=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),"p12smoke-"));
  try{
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-keyout",d+"/k.pem","-out",d+"/c.pem","-days","1","-nodes","-subj","/CN=kbtest"],{stdio:"ignore"});
    execFileSync("openssl",["pkcs12","-export","-legacy","-inkey",d+"/k.pem","-in",d+"/c.pem","-name","kb-client","-passout","pass:testpass1234","-out",d+"/rc2.p12"],{stdio:"ignore"});
    const r=await prepareClientCertP12(fs.readFileSync(d+"/rc2.p12"),"testpass1234");
    if(!r.converted) throw new Error("应判定 legacy 并转换");
    fs.writeFileSync(d+"/conv.p12",r.buffer);
    execFileSync("openssl",["pkcs12","-info","-in",d+"/conv.p12","-passin","pass:testpass1234","-noout"],{stdio:"ignore"});
    console.log("OK: 容器内 prepareClientCertP12 转换闭环（OPENSSL_CONF=seclevel0）");
  } finally { fs.rmSync(d,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exit(1)});'
```

**验证（命令+预期）**：Step 1 输出三行 `OK:`（默认读不出 RC2 / legacy probe 通过 / 转换产物默认可读）；Step 2 输出一行 `OK:`。容器 `--rm` + `trap`/`finally` 清理，测试产物不残留；镜像 `kb-p12-smoke:latest` 冒烟结束后可留作后续参照或 `docker rmi kb-p12-smoke:latest` 清理（操作者自定）。把两条 OK 输出记录进执行记录（供 Task 6.1 写入 runbook §9 的「容器冒烟实证」句）。

---

### Task 6.1: runbook 定案重写（tasks.md 6.1）

**Files:**
- Modify: `docs/kb-platform/server-deploy-runbook.md`（untracked 旧稿，本任务重写后**首次纳入版本管理**）

**Interfaces:**
- Consumes: Task 5.2 的冒烟实证结论；Design Doc §0/§7、`openspec/changes/svn-weak-mtls-compat/design.md`、git log（`0c6fa3a`/`e371788`）——**runbook 事实以这些仓内来源为准，不虚构数字**。
- Produces: 定案版 runbook（交付后服务器操作的依据文档）。

- [x] **Step 1: 全局修正部署根 `/opt/kb-platform` → `~/work/codeGraphRga`**

出现处（旧稿行号供定位）：文件头第 5 行、§0 服务器块（29-33 行）、§2 标题（64 行）与 §2 的 `KB_PRODUCTS_ROOT` 注（94 行，`/opt/kb-platform/products` → `~/work/codeGraphRga/products`）、§6 备份路径（149-155 行）、§7 `cd`（175 行）。§0 的 `sudo mkdir -p … && sudo chown -R $USER …` 简化为 `mkdir -p ~/work/codeGraphRga/products`（`$HOME` 下无需 sudo 建目录改属主），`cd` 同步改。

- [x] **Step 2: 整节替换 §9 为定案版**

新 §9 全文（可直接落稿）：

```markdown
## 9. fgv100 接入（验收通过后）

### 9.1 四层根因链（2026-09-28 服务器容器内实测定位，修复后 `svn info` Revision 4163 全通）

| 层 | 失败点 | 解法 | 状态 |
| --- | --- | --- | --- |
| ① 客户端证书容器 | 成员 p12 为 RC2-40（`pbeWithSHA1And40BitRC2-CBC`），openssl 3 默认 provider 读不出 | 平台 api 上传时自动转 AES-256 | **平台已自动转换**（svn-weak-mtls-compat） |
| ② 服务端证书校验 | RSA1024 / RSA-MD5 / 2021 过期 / CN 不匹配（E230001 含 `other reason(s)`） | svn 豁免列表补 `other` | **平台已修复**（0c6fa3a） |
| ③ TLS 握手套件 | 弱套件被 SECLEVEL=1 拒（E120171） | `OPENSSL_CONF` 指向 SECLEVEL=0 conf（compose 挂载） | **平台已修复**（e371788） |
| ④ HTTP Basic | mTLS 过后服务器仍要账密（E215004） | 项目凭据录入 Basic 账密 | **服务器侧录入**（平台 SvnAuth 本就同存） |

### 9.2 服务器侧操作清单（剩余唯一动作）

1. B 迭代交付后（§7），管理端**重传原始 p12**（发证原件，RC2-40 也照传）：api 自动探测并把 RC2 转 AES-256 后入库；密码错/文件损坏会直接 400 拒绝——此时先核对发证原件与密码再重试。
2. 确认项目凭据里 SVN Basic 用户名/密码已录入（层④）。
3. 触发重新同步：管理端「立即同步」或 `POST /projects/:id/sync`，随后观察 sync_events 时间线与 watch 起停。
4. 验证：容器内 svn 链路复核（同四层拆解时的 `svn info` 实测口径）。

### 9.3 背景：p12 转换原理（手工两步法已被平台自动转换取代）

openssl 3 默认 provider 读不出 RC2-40 老加密 p12，且 `openssl pkcs12 -legacy -export` 直接重打包 p12 输入会报 "Could not read private key"，须两步：先 `-legacy -nodes` 解出 PEM bundle，再按块拆出 key/证书（首证书=实体、其余=链）后 `-export` 重打包（openssl 3 默认输出即 AES-256/SHA-256）。平台已把该流程收口在 `packages/svn-client/src/p12.ts`（上传期自动转换，容器冒烟已在 SECLEVEL=0 conf 环境下实证），管理端只需重传原件；手工配方仅作原理背景留存，日常操作不再使用。fgv100 原件含 2 证书（实体+链），该拆分算法已在 dev 手工两步法验证。
```

（末句「容器冒烟实证」处按 Task 5.2 实际输出确认后落稿；§9.2 的触发端点以 `apps/api/src/sync/sync.controller.ts` 的 `POST :id/sync` 为准。）

- [x] **Step 3: §7 末尾追加「B 迭代首跑实录与 restart 策略」小节**

依据仓内事实（design.md、Design Doc §0、proposal.md、git log）落稿：

```markdown
> **B 迭代首跑实录（2026-09-28）**：按本节 ①→③ 流程交付——dev 机构建（带代理 build-arg）→ save → scp → 服务器 load →（该迭代无新迁移，跳过迁移步）→ `up -d --force-recreate`，六服务全部 Up；随后在容器内完成 fgv100 四层根因拆解，`svn info` 返回 Revision 4163（全链路通）。
> **restart 策略**：首部署期曾以 `docker update --restart unless-stopped` 热挂六容器，但 B 迭代 `force-recreate` 会重置该设置——已把 `restart: unless-stopped` 写进 compose（e371788），此后重建不再丢开机自启；维护时手工 stop 不会被拉起。
```

- [x] **Step 4: §10 追加换证红线一条**

```markdown
- 已泄漏进聊天记录的凭据（fgv100 客户端 p12 密码、SVN Basic 密码）交付后按流程换证；本文档与仓库任何文件、日志、工单中不得出现这两个值（以及 email auth code、admin 密码）的任何字符。
```

- [x] **Step 5: 自查 + 提交**

**验证（命令+预期）**：
```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga
grep -n "/opt/kb-platform" docs/kb-platform/server-deploy-runbook.md   # 预期：零输出（路径全改净）
```
- 泄漏值终验（值不落任何仓库文件，**由持有聊天上下文的主会话或人工执行**）：用两个真实值各跑一次 `grep -F <泄漏值> docs/kb-platform/server-deploy-runbook.md`，预期零输出；同时人工通读确认无 email auth code、admin 密码及泄漏值的前缀提示形态。
- 另通读 §9：四层链表与 Design Doc §0 逐行对得上、服务器侧动作只有「重传原始 p12 + 确认 Basic 账密 → 触发重同步」。

```bash
git add docs/kb-platform/server-deploy-runbook.md
git commit -m "docs(kb-platform): runbook §9 按方案二定案重写（四层根因链/重传原始 p12）+ 部署根修正 + B 迭代实录

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6.2: 终验（tasks.md 6.2）

**Files:**
- 无新文件（验证闸；若发现遗漏按所属任务补改并用对应前缀提交）。

**Interfaces:**
- Consumes: 前序全部任务的产物。

- [x] **Step 1: 全量单测**
```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm test:unit
```
预期：全绿。若 `packages/svn-client/src/p12.spec.ts` 显示 skipped，核对原因（本机无 openssl/legacy）并在交付说明记录——该路径已由 Task 5.2 容器冒烟覆盖。

- [x] **Step 2: 全包构建**
```bash
pnpm -r build
```
预期：所有 workspace 包构建成功、零类型错误。

- [x] **Step 3: compose 语法校验**
```bash
docker compose --env-file .env -f ops/docker-compose.yml config >/dev/null && echo "compose config OK"
```
预期：输出 `compose config OK`（`.env` 存在于仓库根；本命令只做合并校验不起容器）。

- [x] **Step 4: 工作区与提交切面核对**
```bash
git status --short          # 预期：干净（无未提交改动、无多余 untracked）
git log --oneline b8031a0ed5b486f51ae8c045db45034b9fe0f14e..HEAD
```
预期：恰好 6 个新提交（3.1 feat / 3.2 test / 4.1 feat / 4.2 test / 5.1 chore / 6.1 docs；5.2、6.2 无提交），无 `tweak:` 前缀。

- [x] **Step 5: 交付说明要点**（写给后续 Verify/部署的人，不落新文件）：dev 机直接可验的行为=上传 AES p12 原样、上传 RC2 p12 自动转换+审计 `p12-convert`、错密码 400 统一文案；服务器侧动作=按 runbook §9.2 重传原始 p12 + 确认 Basic 账密 → 触发重同步；泄漏凭据（p12 密码、Basic 密码）交付后换证。

---

## 执行注意事项（写给执行者）

- **执行顺序**严格按任务编号；Task 3.2 依赖 3.1 的导出名，Task 4.x 依赖 3.1 已合入 `@kb/svn-client` 导出（vitest alias 直指 src，无需先 build 包；但 `pnpm -r build` 在 6.2 兜底校验 dist）。
- 每个任务完成即勾选本文件对应 checkbox 并提交；若 Hook 拒绝写入，读拒绝信息、通过 `/comet-classic` 恢复当前 change 后继续，**不得绕过**。
- 遇到 openssl 行为与 Design Doc §2 的实测证据不符（如 alpine 小版本差异）：不要静默改算法，先在容器里复现实测、记录证据，再按 Design Doc §8 的风险条目处置（probe/转换语义在 3.x 线稳定，差异通常是环境问题）。
- 本计划不覆盖 tasks.md 已勾选的组 1/2；不要"顺手"重写 `args.ts`、`openssl-seclevel0.cnf` 或 compose。
