---
change: ai-review-batching
design-doc: docs/superpowers/specs/2026-09-30-ai-review-batching-design.md
base-ref: 984ef5340415b418aca4452f86962edeec4ab054
archived-with: 2026-10-08-ai-review-batching
---

# ai-review-batching 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal：** 把 AI 初审的「单次调用 + 预算截断」升级为「超阈值按文件路径排序贪心分批多次调用 + 合并意见」：小提交零影响（代码路径分离），大提交分批评审并在页面明示覆盖范围（partial / 未覆盖 / 超大文件截断）。

**Architecture：** 装箱纯函数 `splitIntoBatches` 落 `packages/kb-core/src/budget.ts`（成本模型与 `flattenDiff` 同源）；worker 编排层 `apps/worker/src/ai/ai-review.processor.ts` 在 `loadDiff` 后按摊平总量分流——不超阈值走现状单次路径（逐行不动），超阈值进分批循环（impact/context 按批切片跟随、成功批 findings 收尾一次落库、终态三态 done/partial/unavailable）；批次摘要快照落新列 `reviews.ai_batch` jsonb（新迁移 1760000000012），api 详情回传、web 提示条渲染。

**Tech Stack：** pnpm monorepo（NestJS worker/api + Vue3 web + TypeORM + Vitest），零新依赖。

**Spec：**
- 技术事实源（唯一）：`docs/superpowers/specs/2026-09-30-ai-review-batching-design.md`（下称 Design Doc，按 § 引用）
- 需求事实源：`openspec/changes/ai-review-batching/specs/ai-reviewer/spec.md`（10 个验收场景）
- 任务边界：`openspec/changes/ai-review-batching/tasks.md`（7 个任务）

## Global Constraints

- **语言**：所有产物（代码注释、文档、commit message 描述）用 zh-CN；代码标识符/命令/路径保持原文。
- **products/ 只读**：`products/<产品>/<项目>/` 下只允许 `svn update` / `svn cleanup`；禁止修改其中任何文件。
- **零新依赖**：本 change 不新增任何 package.json dependency；若流程中出现 `npm/pnpm install` 需求即为走偏（外网依赖需走代理 192.168.50.32:7890，本计划不应触发）。
- **非目标（Design Doc §1，不得顺手实现）**：不改引擎内部实现与 `review()` 接口；不改 argv 传参方式；不做批次实时进度推送；不动通知/评审流转/人工评审路径。
- **小提交零影响由代码路径分离保证**（Design Doc §4.1）：不超阈值走现状代码路径，不靠运行时等价。
- **装箱函数落 kb-core 不落 shared**（Design Doc §3）：装箱/编排逻辑不进 shared；`packages/shared` 的改动限于**词汇与类型面**（`AI_STATES` 加 `'partial'`、`AiBatchSummary` 类型族）**与配置解析面**（Design Doc §6：`AI_REVIEW_MAX_BATCHES_DEFAULT` 常量 + `PlatformConfig.ai.reviewMaxBatches`，Task 2 落地）。
- **收尾一次落库**（Design Doc §4.3）：不做逐批流式落库；分批中途崩溃由 BullMQ job 重试整体重跑。
- **partial 不发 alert**（Design Doc §4.4）：只有全部批次失败才走既有 `degrade` 告警。
- **compose 是显式 env 白名单**：新变量 `KB_AI_REVIEW_MAX_BATCHES` 不追加进 `ops/docker-compose.yml` 容器就收不到。
- **测试命令**：定向 `pnpm test:unit <路径>`（等价 `vitest run --exclude "**/*.int.spec.ts" <路径>`）；全量 `pnpm test:unit`；构建 `pnpm -r build`。集成测试需 PG：`KB_IT=1 pnpm test:int`。
- **分支与提交**：在当前分支 `feature/20260929/web-ui-refresh` 直接提交（延续本仓库惯例），不新建分支；commit message 末尾带 `Co-Authored-By: Claude Code <noreply@anthropic.com>`，格式延续 `feat: <描述>（ai-review-batching <N>）` 风格。
- **行号说明**：下文引用的行号以 base-ref 为准，执行时以符号名为准（行号可能漂移）。
- 本计划在 Comet Classic 的 **Build 阶段**内执行（Hook 允许普通实现写入）；每个计划任务对应 tasks.md 的任务完成勾选，按 `comet-build` 流程处理。

## 任务 → tasks.md / 验收场景 映射

| 计划任务 | tasks.md 任务 | Design Doc 章节 | 覆盖的 delta spec 场景 |
|---|---|---|---|
| Task 1 | 任务 1（前半：词汇与装箱） | §3 | 小提交零影响（部分）、同目录同批、单文件超预算、达上限 |
| Task 2 | 任务 5（前半：配置代码） | §6 | 上限可配置、单批阈值沿用现有变量 |
| Task 3 | 任务 3 | §5 | （元数据基础，支撑页面标注场景） |
| Task 4 | 任务 2（+任务 1 后半 worker 侧单测） | §4 | 小提交零影响、大提交分批全成功、部分批次失败、部分完成后手动重跑、引擎故障降级 |
| Task 5 | 任务 4 | §7 | 大提交分批全成功（页面提示）、超大提交达上限（页面标注） |
| Task 6 | 任务 5（后半）+ 任务 6 | §6 / §11 | 上限可配置、单批阈值沿用现有变量 |
| Task 7 | 任务 7 | §10 / §11 | 回归与 dev 实证 |

执行顺序即任务编号顺序（Task 4 依赖 Task 1 的函数、Task 2 的配置、Task 3 的 DB 列）。

---

### Task 1: shared 词汇扩展 + kb-core 装箱纯函数 `splitIntoBatches`

**Files:**
- Modify: `packages/shared/src/constants.ts:88`（`AI_STATES`）+ 同文件 svn-commit-notify-review 段（新常量落点见 Step 5，常量本身属 Task 2）
- Modify: `packages/shared/src/ai.ts`（文件尾部追加 `AiBatchFailedBatch` / `AiBatchSummary`）
- Modify: `packages/shared/src/config.spec.ts:276`（词表断言同步）
- Modify: `packages/kb-core/src/budget.ts`（`diffFileCost` + `splitIntoBatches`）
- Modify: `packages/kb-core/src/index.ts:11`（budget 导出行扩两个函数）
- Modify: `apps/worker/src/ai/budget.ts`（shim 导出同步）
- Test: `packages/kb-core/src/budget.spec.ts`（新增 describe）

**Interfaces:**
- Consumes: `flattenDiff(files, budgetChars)`（`packages/kb-core/src/budget.ts:47`，成本模型基源）；`DiffFile`（`packages/shared/src/diff.ts:9`）。
- Produces（后续任务依赖的精确签名）:
  - `const AI_STATES = ['pending', 'done', 'partial', 'unavailable'] as const;`（`'partial'` 插在 `'done'` 之后；`AiState` 联合类型随之自动含 `'partial'`，`review.entity.ts:18` 的 entity 类型自动收窄，零 DB 迁移——`ai_state` 是 varchar(16) 裸列）
  - `interface AiBatchFailedBatch { index: number; error: string }` 与 `interface AiBatchSummary { threshold: number; maxBatches: number; batches: number; succeeded: number; failed: AiBatchFailedBatch[]; uncovered: string[]; oversized: string[] }`（定义在 `packages/shared/src/ai.ts`，经 `export * from './ai'` 自动导出，api/web/worker 三面共用）
  - `function diffFileCost(file: DiffFile): number`
  - `function splitIntoBatches(files: DiffFile[], budgetChars: number, maxBatches: number): { batches: DiffFile[][]; uncovered: string[] }`

- [x] **Step 1: 改词表断言使其先红（TDD）**

`packages/shared/src/config.spec.ts:276` 现断言：

```ts
expect([...AI_STATES]).toEqual(['pending', 'done', 'unavailable']);
```

改为：

```ts
expect([...AI_STATES]).toEqual(['pending', 'done', 'partial', 'unavailable']);
```

- [x] **Step 2: 运行确认失败**

Run: `pnpm test:unit packages/shared/src/config.spec.ts`
Expected: FAIL（`AI_STATES` 实际值不含 `partial`）

- [x] **Step 3: 扩展 `AI_STATES`**

`packages/shared/src/constants.ts:88`：

```ts
export const AI_STATES = ['pending', 'done', 'partial', 'unavailable'] as const;
export type AiState = (typeof AI_STATES)[number];
```

（仅改第一行的数组字面量，`AiState` 行原样；不打乱既有行序。）

- [x] **Step 4: 运行确认通过**

Run: `pnpm test:unit packages/shared/src/config.spec.ts`
Expected: PASS（该文件全部用例绿——若 `AI_STATES` 顺序断言外的用例受影响，按实际失败修正断言侧而非实现侧）

- [x] **Step 5: shared 定义批次摘要类型**

`packages/shared/src/ai.ts` 文件尾部（`AIReviewer` 接口之后）追加：

```ts
// —— ai-review-batching：分批评审的批次摘要（design §5.2，落 reviews.ai_batch jsonb）——

/** 一个失败批次的记录。index 是 0-based 批序（与 splitIntoBatches 的输出批序一致），
 *  error 取引擎抛错信息的前 200 字符（排查够用，不把整段 stack 塞进 jsonb）。 */
export interface AiBatchFailedBatch {
  index: number;
  error: string;
}

/** 一次分批评审的完整快照：threshold/maxBatches 是本次实际生效的配置（便于回溯当时值），
 *  uncovered 是超批数上限未评审的文件路径（字典序，页面明示、不静默丢），
 *  oversized 是单文件超预算、批内被引擎侧 flattenDiff 兜底截断评审的路径
 *  （「被截断地看了」≠「未覆盖」，与 uncovered 分列）。 */
export interface AiBatchSummary {
  threshold: number;
  maxBatches: number;
  batches: number;
  succeeded: number;
  failed: AiBatchFailedBatch[];
  uncovered: string[];
  oversized: string[];
}
```

- [x] **Step 6: 写装箱函数的失败测试**

`packages/kb-core/src/budget.spec.ts`：现有 import 行合并加 `diffFileCost, splitIntoBatches`；文件尾部追加（`diffFile` helper 已存在于该文件，直接复用）：

```ts
// —— ai-review-batching：大提交分批装箱（design §3）——

/** 单条 '+x' 行的文件：flatten = len('Index: '+path) + 1 + len('@@ -1,1 +1,1 @@') + 1 + len('+x')。
 *  path 为 3 字符（a.c/b.c/…）时 flatten 长 29 ⇒ diffFileCost = 30（手工可核，下面断言都用它）。 */
const oneLine = (path: string): DiffFile =>
  diffFile(path, [{ newStart: 1, lines: [{ t: '+', s: 'x' }] }]);

describe('splitIntoBatches', () => {
  it('总量恰等于阈值 → 仍单批（used + cost === budget 照样装入；编排层不超阈值根本不进本函数，这里钉「进了也不误拆」', () => {
    const r = splitIntoBatches([oneLine('a.c'), oneLine('b.c')], 60, 4);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['a.c', 'b.c']]);
    expect(r.uncovered).toEqual([]);
  });

  it('超阈值 → 封批开新批；输入乱序时先按 path 排序（字典序，确定性）', () => {
    const r = splitIntoBatches([oneLine('c.c'), oneLine('a.c'), oneLine('b.c')], 60, 4);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['a.c', 'b.c'], ['c.c']]);
    expect(r.uncovered).toEqual([]);
  });

  it('同目录文件字典序天然相邻 → 同批（头文件+实现文件的跨文件推理上下文不被拆散）', () => {
    const r = splitIntoBatches([oneLine('lib/b.c'), oneLine('lib/a.c')], 60, 4);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['lib/a.c', 'lib/b.c']]);
  });

  it('单文件超预算 → 独占一批，不进 uncovered（「被截断地看了」≠「未覆盖」，批内由引擎侧兜底截断）', () => {
    const big = diffFile('big.c', [{ newStart: 1, lines: [{ t: '+', s: 'x'.repeat(100) }] }]); // cost ≈ 132 > 60
    const r = splitIntoBatches([oneLine('a.c'), big], 60, 4);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['a.c'], ['big.c']]);
    expect(r.uncovered).toEqual([]);
  });

  it('批数超上限 → 保留字典序前 maxBatches 批（确定可复现），尾部进 uncovered（不静默丢）', () => {
    const files = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(oneLine); // 预算 60 → [a,b],[c,d],[e]
    const r = splitIntoBatches(files, 60, 2);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['a.c', 'b.c'], ['c.c', 'd.c']]);
    expect(r.uncovered).toEqual(['e.c']);
  });

  it('budgetChars=0 → 每文件独占批，受 maxBatches 兜住（行为有定义，不特判；该组合无意义属文档口径）', () => {
    const r = splitIntoBatches(['a.c', 'b.c', 'c.c'].map(oneLine), 0, 2);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['a.c'], ['b.c']]);
    expect(r.uncovered).toEqual(['c.c']);
  });

  it('确定性：同输入两次调用结果 deepEqual（排序 + 贪心均无随机性）', () => {
    const files = ['d/x.c', 'a.c', 'd/y.c', 'b.c'].map(oneLine);
    expect(splitIntoBatches(files, 60, 3)).toEqual(splitIntoBatches(files, 60, 3));
  });

  it('diffFileCost：与 flattenDiff 成本模型同源（单文件成本 = flatten 长度 + 1 分隔）', () => {
    expect(diffFileCost(oneLine('a.c'))).toBe(flattenDiff([oneLine('a.c')], Infinity).length + 1);
  });

  it('不变式（design §3.1）：Σ diffFileCost ≤ budget ⇒ flattenDiff 全量无 TRUNCATION_MARK；预算再小 2 即截断', () => {
    const files = [oneLine('a.c'), oneLine('b.c')];
    const budget = files.reduce((n, f) => n + diffFileCost(f), 0); // = 60
    expect(flattenDiff(files, budget)).not.toContain(TRUNCATION_MARK);
    // 反向钉边界不是巧合宽裕：flatten 全量长 59（首文件的 +1 分隔在整批拼接时并不发生），
    // 预算 58 时最后一段装不下 → 截断标记出现。
    expect(flattenDiff(files, budget - 2)).toContain(TRUNCATION_MARK);
  });
});
```

- [x] **Step 7: 运行确认失败**

Run: `pnpm test:unit packages/kb-core/src/budget.spec.ts`
Expected: FAIL（`splitIntoBatches` / `diffFileCost` 未导出）

- [x] **Step 8: 实现装箱函数**

`packages/kb-core/src/budget.ts` 文件尾部（`flattenDiff` 之后、`formatImpact` 之前或文件末尾均可，保持同文件）追加：

```ts
// —— ai-review-batching：大提交分批装箱（design §3）——

/**
 * 单个文件摊平后的成本（UTF-16 字符）：`flattenDiff([file], Infinity).length + 1`
 * （+1 = 文件间换行分隔），与 flattenDiff 的 push 成本模型（文本长 + 分隔 1）同源。
 * 编排层用 Σ diffFileCost 与 budgetChars 比较决定「是否进分批」。
 */
export function diffFileCost(file: DiffFile): number {
  return flattenDiff([file], Infinity).length + 1;
}

/**
 * 按文件路径排序的贪心装箱（design §3）：
 * 1. 排序：path 字典序（JS 默认字符串比较即 code unit 序，确定性；同目录文件天然相邻
 *    ⇒ 同批，保住头文件+实现文件的跨文件推理上下文）；
 * 2. 贪心：当前批 `used + cost ≤ budgetChars` 则装入，否则封批开新批；
 * 3. 单文件超预算：`current` 为空时无条件装入（独占一批；批内由引擎侧
 *    `flattenDiff(batch, budget)` 兜底截断并带 TRUNCATION_MARK——「被截断地看了」
 *    ≠「未覆盖」，不进 uncovered，调用方另记 oversized）；
 * 4. 批数上限：超出 maxBatches 时保留字典序前 maxBatches 批，尾部文件路径进
 *    uncovered（确定可复现、页面明示，静默丢弃被禁止）。
 *
 * 不变式：Σ diffFileCost ≤ budgetChars ⇒ flattenDiff(files, budgetChars) 无 TRUNCATION_MARK
 * （单测钉住）——所以编排层「总量不超阈值走单次路径」的分流判据与本函数的装箱粒度天然一致。
 */
export function splitIntoBatches(
  files: DiffFile[],
  budgetChars: number,
  maxBatches: number,
): { batches: DiffFile[][]; uncovered: string[] } {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const batches: DiffFile[][] = [];
  let current: DiffFile[] = [];
  let used = 0;
  for (const f of sorted) {
    const cost = diffFileCost(f);
    // current 为空时无条件装入：单文件超预算独占一批（避免空批/死循环），下一文件必然封批
    if (current.length > 0 && used + cost > budgetChars) {
      batches.push(current);
      current = [];
      used = 0;
    }
    current.push(f);
    used += cost;
  }
  if (current.length > 0) batches.push(current);
  if (batches.length <= maxBatches) return { batches, uncovered: [] };
  // 尾部批内的路径摊平输出（批间与批内都保持字典序）
  const uncovered = batches.slice(maxBatches).flatMap((b) => b.map((f) => f.path));
  return { batches: batches.slice(0, maxBatches), uncovered };
}
```

- [x] **Step 9: 运行确认通过**

Run: `pnpm test:unit packages/kb-core/src/budget.spec.ts`
Expected: PASS（新旧 describe 全绿）

- [x] **Step 10: 导出面接线（kb-core index + worker shim）**

`packages/kb-core/src/index.ts:11`：

```ts
export { TRUNCATION_MARK, pickContext, flattenDiff, formatImpact, diffFileCost, splitIntoBatches } from './budget';
```

`apps/worker/src/ai/budget.ts`（shim，原路径保留具名 re-export、既有调用点零改动的既定纪律）：

```ts
/** 已迁入 @kb/kb-core（budget.ts）；原路径保留具名 re-export，既有调用点零改动。 */
export { TRUNCATION_MARK, pickContext, flattenDiff, formatImpact, diffFileCost, splitIntoBatches } from '@kb/kb-core';
```

- [x] **Step 11: 跨包编译面验证**

Run: `pnpm -r build`
Expected: 全部包构建成功（`@kb/shared` 类型与 `@kb/kb-core` 新导出经 web/worker/api 消费编译通过；`AiState` 联合扩 `'partial'` 后所有 switch/比较处无类型错误）

- [x] **Step 12: Commit**

```bash
git add packages/shared/src/constants.ts packages/shared/src/ai.ts packages/shared/src/config.spec.ts \
        packages/kb-core/src/budget.ts packages/kb-core/src/budget.spec.ts packages/kb-core/src/index.ts \
        apps/worker/src/ai/budget.ts
git commit -m "feat: 分批评审装箱纯函数与 partial 状态词汇（ai-review-batching 1）

- AI_STATES 扩 'partial'（零 DB 迁移，varchar 裸列）
- shared 新增 AiBatchSummary/AiBatchFailedBatch 批次摘要类型
- kb-core 新增 diffFileCost/splitIntoBatches（路径排序贪心装箱，成本模型与 flattenDiff 同源）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: 配置解析 `KB_AI_REVIEW_MAX_BATCHES`（tasks.md 任务 5 前半）

**Files:**
- Modify: `packages/shared/src/constants.ts`（svn-commit-notify-review 词汇表段追加默认值常量）
- Modify: `packages/shared/src/config.ts:53`（`PlatformConfig.ai` 加字段）+ `config.ts:159-167`（`loadPlatformConfig` 的 ai 段读取）
- Test: `packages/shared/src/config.spec.ts`（`describe('loadPlatformConfig：watch/notify/review/ai/llm/claude/webBaseUrl 追加字段')` 内扩用例）

**Interfaces:**
- Consumes: `positiveFromEnv(raw, fallback)`（`packages/shared/src/config.ts:98`——**严格正数**兜底：0/负/非数值回退默认，正合「上限没有 0=关闭语义」）。
- Produces: `PlatformConfig.ai.reviewMaxBatches: number`（默认 4，环境变量 `KB_AI_REVIEW_MAX_BATCHES`）；常量 `AI_REVIEW_MAX_BATCHES_DEFAULT = 4`（worker 编排 Task 4 经 `this.cfg.ai.reviewMaxBatches` 消费）。

- [x] **Step 1: 写失败测试**

`packages/shared/src/config.spec.ts` 的 `describe('loadPlatformConfig：watch/notify/review/ai/llm/claude/webBaseUrl 追加字段')` 内（该文件已有 `emptyCwd` + `beforeEach` 清 KB_* env + `afterEach` 恢复的基建，直接用）追加用例；同时在该 describe 既有的「合法数值生效」用例（设置 `KB_AI_*` 一组 env 的那个）里补一行断言。新增用例：

```ts
it('KB_AI_REVIEW_MAX_BATCHES：未设 → 默认 4；合法正数生效；0/负/非法回退 4（positiveFromEnv 口径）', () => {
  expect(loadPlatformConfig(emptyCwd).ai.reviewMaxBatches).toBe(4);

  process.env.KB_AI_REVIEW_MAX_BATCHES = '8';
  expect(loadPlatformConfig(emptyCwd).ai.reviewMaxBatches).toBe(8);

  for (const bad of ['0', '-1', 'abc', '  ']) {
    process.env.KB_AI_REVIEW_MAX_BATCHES = bad;
    expect(loadPlatformConfig(emptyCwd).ai.reviewMaxBatches).toBe(4);
  }
});
```

- [x] **Step 2: 运行确认失败**

Run: `pnpm test:unit packages/shared/src/config.spec.ts`
Expected: FAIL（`reviewMaxBatches` 属性不存在，TS 编译/运行时 undefined）

- [x] **Step 3: 实现**

`packages/shared/src/constants.ts`（`AI_REQUEST_DEFAULT_TIMEOUT_MS` 附近的 AI 词汇表段）追加：

```ts
/** 分批评审的批数上限（design §6）：摊平 diff 超单批阈值时最多拆多少批调用引擎。
 *  上限是对时长（claude-headless 每批 ~165s）与 token 成本的兜底；超过上限的文件
 *  进 uncovered 由页面明示。没有「0=关闭」语义，故解析走 positiveFromEnv。 */
export const AI_REVIEW_MAX_BATCHES_DEFAULT = 4;
```

`packages/shared/src/config.ts` 三处：

1. import 列表（`AI_REQUEST_DEFAULT_TIMEOUT_MS` 之后）加 `AI_REVIEW_MAX_BATCHES_DEFAULT`；
2. `PlatformConfig.ai`（L53）改为：

```ts
  ai: { contextBudget: number; diffBudget: number; impactBudget: number; outputBudgetTokens: number; requestTimeoutMs: number; reviewMaxBatches: number };
```

3. `loadPlatformConfig` 的 ai 段（L159-167）在 `requestTimeoutMs` 行后追加：

```ts
      // 分批评审批数上限（ai-review-batching）：与输出预算/超时同走 positiveFromEnv——
      // 上限没有「0 = 关闭」语义（0 批 = 什么都评不了），非正数一律回退默认
      reviewMaxBatches: positiveFromEnv(process.env.KB_AI_REVIEW_MAX_BATCHES, AI_REVIEW_MAX_BATCHES_DEFAULT),
```

`KB_AI_DIFF_BUDGET` 的读取行（`budgetFromEnv`）**不动**——语义升级（diff 截断上限 → 单批阈值）只改文档口径与消费方语义，解析口径不变（Design Doc §6）。

- [x] **Step 4: 运行确认通过 + 全量 shared 单测**

Run: `pnpm test:unit packages/shared/src/config.spec.ts && pnpm test:unit packages/shared`
Expected: PASS

- [x] **Step 5: Commit**

```bash
git add packages/shared/src/constants.ts packages/shared/src/config.ts packages/shared/src/config.spec.ts
git commit -m "feat: KB_AI_REVIEW_MAX_BATCHES 批数上限配置（positiveFromEnv，默认 4）（ai-review-batching 2）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: 迁移 1760000000012 + entity `ai_batch` 列 + api 批次摘要回传

**Files:**
- Create: `packages/db/src/migrations/1760000000012-AiReviewBatch.ts`
- Modify: `packages/db/src/data-source.ts:16`（migrations 数组注册）
- Modify: `packages/db/src/entities/review.entity.ts:20` 之后（`aiBatch` 列）
- Modify: `apps/api/src/reviews/review-comments.service.ts`（`ReviewDetailView` 类型 L48、`reviewRow` SELECT L277-286、`detail()` 映射 L224-238）
- Test: `apps/api/src/reviews/review-comments.service.spec.ts`

**Interfaces:**
- Consumes: `AiBatchSummary`（Task 1）；TypeORM `MigrationInterface` 模式（参照 `1760000000002-CommitNotifyReview.ts`）；`data-source.ts` 的 `migrations` 导出数组。
- Produces: `reviews.ai_batch` jsonb nullable 列；`ReviewDetailView.review.aiBatch: AiBatchSummary | null`（web Task 5 消费）；entity 字段 `ReviewEntity.aiBatch!: AiBatchSummary | null`。

- [x] **Step 1: 写失败测试**

`apps/api/src/reviews/review-comments.service.spec.ts`：`makeDs` 的 opts 加 `aiBatch`（默认 null），`REVIEW_ROW` 夹具补齐 detail() 读的 ai_* 列；文件尾部追加 describe。改动：

```ts
// REVIEW_ROW 常量替换为（补 detail() 实际读取的 ai_* 列；ai_batch 走 opts）：
function makeDs(opts?: { assigneeIds?: number[]; verdicts?: VerdictRow[]; aiBatch?: unknown }) {
  const reviewRow = {
    ...REVIEW_ROW,
    assignee_ids: opts?.assigneeIds ?? REVIEW_ROW.assignee_ids,
    ai_state: 'done', ai_engine: 'llm-rag', ai_error: null,
    ai_batch: opts?.aiBatch ?? null,
  };
  // ……以下 exec/makeDs 主体原样不动
```

追加用例：

```ts
describe('detail() 批次摘要回传（ai-review-batching）', () => {
  it('ai_batch 为 null（小提交/存量行）→ aiBatch 原样 null，不合成形状', async () => {
    const view = await makeSvc(makeDs()).detail(5);
    expect(view.review.aiBatch).toBeNull();
  });

  it('ai_batch 有摘要 → 原样透传（jsonb 对象直出，不做字段裁剪）', async () => {
    const batch = {
      threshold: 4096, maxBatches: 4, batches: 3, succeeded: 2,
      failed: [{ index: 1, error: 'boom' }], uncovered: ['z/late.c'], oversized: ['big.c'],
    };
    const view = await makeSvc(makeDs({ aiBatch: batch })).detail(5);
    expect(view.review.aiBatch).toEqual(batch);
  });
});
```

- [x] **Step 2: 运行确认失败**

Run: `pnpm test:unit apps/api/src/reviews/review-comments.service.spec.ts`
Expected: FAIL（`view.review.aiBatch` 为 undefined / 类型不存在）

- [x] **Step 3: 新建迁移 + entity 列 + 注册**

Create `packages/db/src/migrations/1760000000012-AiReviewBatch.ts`：

```ts
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** ai-review-batching：reviews 追加 ai_batch jsonb（分批评审的批次摘要快照，design §5.2）。
 *  additive nullable：存量行全 NULL，web 判空不渲染提示条；ai_state 的 'partial' 值
 *  是 varchar 裸列新写入，无 CHECK/enum 需要变更。
 *  ⚠ 这是本 change 唯一迁移：部署侧 load 新镜像后必须重跑 migrate（design §11.1），
 *  否则 worker 写 ai_batch 报列不存在。 */
export class AiReviewBatch1760000000012 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE reviews ADD COLUMN ai_batch JSONB`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE reviews DROP COLUMN IF EXISTS ai_batch`);
  }
}
```

`packages/db/src/data-source.ts`：import 区加

```ts
import { AiReviewBatch1760000000012 } from './migrations/1760000000012-AiReviewBatch';
```

`migrations` 数组（L16）尾部追加 `AiReviewBatch1760000000012`。

`packages/db/src/entities/review.entity.ts`：`import type` 行扩 `AiBatchSummary`；`aiError` 列之后追加：

```ts
  /** 分批评审的批次摘要快照（design §5.2）；单次路径与小提交恒 NULL，旧行天然 NULL */
  @Column({ name: 'ai_batch', type: 'jsonb', nullable: true }) aiBatch!: AiBatchSummary | null;
```

- [x] **Step 4: api 回传**

`apps/api/src/reviews/review-comments.service.ts` 三处：

1. `@kb/shared` 的类型 import 加 `AiBatchSummary`；
2. `ReviewDetailView` 接口的 `review` 块（`aiError` 之后）加：

```ts
    aiBatch: AiBatchSummary | null;
```

3. `reviewRow` 的 SELECT 列清单（L279-280）在 `ai_state, ai_engine, ai_error` 后加 `, ai_batch`；`detail()` 返回的 `review` 映射（L237 `aiError` 行后）加：

```ts
        aiBatch: (review.ai_batch ?? null) as AiBatchSummary | null,
```

列表接口（`reviews.service.ts` / 列表 SQL）**不加** ai_batch——列表只需 `aiState` 出 partial 标签（Design Doc §5.3）。

- [x] **Step 5: 运行确认通过 + 构建面**

Run: `pnpm test:unit apps/api/src/reviews/review-comments.service.spec.ts && pnpm -r build`
Expected: PASS + 全包构建成功

- [x] **Step 6:（有 PG 时）迁移回归**

Run: `pnpm dev:pg && KB_IT=1 pnpm test:int packages/db`
Expected: `migrate.int.spec.ts` 全绿（迁移链含 1760000000012 可 up/down）。无 PG 环境可推迟到 Task 7。

- [x] **Step 7: Commit**

```bash
git add packages/db/src/migrations/1760000000012-AiReviewBatch.ts packages/db/src/data-source.ts \
        packages/db/src/entities/review.entity.ts apps/api/src/reviews/review-comments.service.ts \
        apps/api/src/reviews/review-comments.service.spec.ts
git commit -m "feat: reviews.ai_batch jsonb 迁移与 api 批次摘要回传（ai-review-batching 3）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: worker 分批编排（幂等闸扩 partial / 逐批循环 / 合并落库 / 三态收口）

**Files:**
- Modify: `apps/worker/src/ai/ai-review.processor.ts`（`AiReviewResult` L41-46、幂等闸 L120、决策点与分批循环 L166-188、`degrade` 内 `markUnavailable` L311、新增 `runBatched`/`markPartial`、`markDone` 签名 L307）
- Test: `apps/worker/src/ai/ai-review.processor.spec.ts`（新增 describe，既有 4 用例不动）

**Interfaces:**
- Consumes: `splitIntoBatches` / `diffFileCost`（Task 1，经 `./budget` shim）；`cfg.ai.diffBudget` / `cfg.ai.reviewMaxBatches`（Task 2）；`AiBatchSummary`（Task 1）；`reviews.ai_batch` 列（Task 3）。
- Produces:
  - `AiReviewResult = { state: AiState; findings: number; error?: string; batches?: AiBatchSummary }`（partial 也是合法回执，job 层 `dispatchAiReviewJob` 不需要新分支——只透传）
  - `private async runBatched(row: ReviewRow, reviewer: AIReviewer, diff: DiffFile[], workdir: string): Promise<AiReviewResult>`
  - `private async markDone(reviewId: number, batch: AiBatchSummary | null = null): Promise<void>`（默认参保持单次路径调用点零改动）
  - `private async markPartial(reviewId: number, error: string, batch: AiBatchSummary): Promise<void>`

- [x] **Step 1: 写失败测试**

`apps/worker/src/ai/ai-review.processor.spec.ts`：import 区补 `import type { DiffFile } from '@kb/shared';` 与 `import { splitIntoBatches } from './budget';`，`vi` 已有。文件尾部追加（复用既有 `baseRow`/`FINDINGS` 常量与 `makeHarness` 的 ds stub 形态，另起独立 harness 使 diff 与「第几次引擎调用失败」可控）：

```ts
// —— ai-review-batching：大提交分批编排（design §4）——

/** 与 kb-core 测试同构的单行文件（cost = 30/个，见 budget.spec 的推导） */
const smallFile = (path: string): DiffFile => ({
  path, additions: 1, deletions: 0,
  hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [{ t: '+', s: 'x' }] }],
});

const BUDGET = '60'; // 两个 smallFile 恰好装满一批
const MAX_BATCHES = '4';

/** 分批用例 harness：diff 可控、引擎第 n 次（0-based）调用抛错；cfg 经 stubEnv 注入
 *  （processor 构造期 loadPlatformConfig 读一次；loadRepoEnv 不覆盖已设 env，stub 稳定生效） */
function makeBatchHarness(opts: { row?: Partial<typeof baseRow>; diff: DiffFile[]; failAt?: number[] }) {
  const sqls: Array<{ sql: string; params: unknown[] }> = [];
  const inserts: Array<Record<string, unknown>> = [];
  const notifyUsers = vi.fn(async () => undefined);
  let calls = 0;

  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      sqls.push({ sql, params });
      if (sql.includes('FROM reviews r')) return [{ ...baseRow, ...opts.row }];
      if (sql.includes('count(*)')) return [{ n: 7 }];
      return [];
    }),
    transaction: vi.fn(async (fn: (mgr: unknown) => Promise<unknown>) =>
      fn({
        query: async (sql: string, params: unknown[] = []) => { sqls.push({ sql, params }); return []; },
        getRepository: () => ({
          insert: async (entity: Record<string, unknown>) => {
            sqls.push({ sql: 'INSERT INTO review_comments', params: [entity.engine] });
            inserts.push(entity);
          },
        }),
      })),
  } as unknown as DataSource;

  const deps: AiReviewDeps = {
    ds,
    engines: () => ({
      probe: async () => ({ ok: true, fallback: false }),
      get: (name: string) => ({
        engine: name,
        health: async () => true,
        review: async () => {
          const index = calls++;
          if (opts.failAt?.includes(index)) throw new Error(`boom-${index}`);
          return [{ path: `f${index}.c`, line: 1, severity: 'info' as const, message: `ok-${index}` }];
        },
      }),
    }) as unknown as EngineRegistry,
    contextProvider: vi.fn(async () => []),
    loadDiff: async () => opts.diff,
    notify: { notifyUsers } as unknown as EngineNotifier,
  };
  return { deps, sqls, inserts, notifyUsers, engineCalls: () => calls };
}

/** 期望批划分直接取 kb-core 已测的装箱结果（算法正确性在 budget.spec 钉住，这里钉编排接入） */
const batchPathsOf = (diff: DiffFile[]): string[][] =>
  splitIntoBatches(diff, Number(BUDGET), Number(MAX_BATCHES)).batches.map((b) => b.map((f) => f.path));

describe('AiReviewProcessor：大提交分批（ai-review-batching）', () => {
  afterEach(() => vi.unstubAllEnvs());

  const run = (h: ReturnType<typeof makeBatchHarness>, opts?: { force?: boolean }) => {
    vi.stubEnv('KB_AI_DIFF_BUDGET', BUDGET);
    vi.stubEnv('KB_AI_REVIEW_MAX_BATCHES', MAX_BATCHES);
    return new AiReviewProcessor(h.deps).run(5, opts);
  };
  const summaryOf = (sqls: Array<{ sql: string; params: unknown[] }>, state: string) => {
    const row = sqls.find((s) => s.sql.includes(`UPDATE reviews SET ai_state='${state}'`));
    return row ? (JSON.parse(String(row.params.at(-1))) as Record<string, unknown>) : null;
  };

  it('不超阈值 → 单次路径：引擎只调 1 次、不写 ai_batch（小提交零影响，design §4.1）', async () => {
    const h = makeBatchHarness({ diff: [smallFile('a.c'), smallFile('b.c')] }); // Σ=60 ≤ 60
    const result = await run(h);
    expect(result).toEqual({ state: 'done', findings: 1 });
    expect(h.engineCalls()).toBe(1);
    expect(h.sqls.some((s) => s.sql.includes('ai_batch'))).toBe(false);
    expect(result.batches).toBeUndefined();
  });

  it('超阈值全成功 → done + ai_batch 摘要落库（合并批序 findings，一次 writeComments）', async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile); // → [a,b],[c,d],[e] 3 批
    const h = makeBatchHarness({ diff });
    const result = await run(h);
    expect(h.engineCalls()).toBe(3);
    expect(batchPathsOf(diff)).toHaveLength(3);
    expect(result.state).toBe('done');
    expect(result.findings).toBe(3);
    const summary = summaryOf(h.sqls, 'done');
    expect(summary).toMatchObject({ threshold: 60, maxBatches: 4, batches: 3, succeeded: 3, failed: [], uncovered: [] });
    expect(h.inserts).toHaveLength(3);
  });

  it('部分失败 → partial：成功批意见照常落库、失败批进摘要、ai_error 标注第 x/N 批', async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile); // 3 批，第 2 批（index 1）失败
    const h = makeBatchHarness({ diff, failAt: [1] });
    const result = await run(h);
    expect(h.engineCalls()).toBe(3); // 失败不中断，继续下一批（编排层不重试整批）
    expect(result.state).toBe('partial');
    expect(result.findings).toBe(2);
    expect(result.error).toContain('第 2/3 批失败');
    expect(result.error).toContain('boom-1');
    const summary = summaryOf(h.sqls, 'partial');
    expect(summary).toMatchObject({ batches: 3, succeeded: 2, failed: [{ index: 1, error: 'boom-1' }] });
    expect(h.inserts).toHaveLength(2);
  });

  it('partial 不发 alert：notifyUsers 不被调用；审计 kind='ai' 落 ai-review-partial（不去重）', async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile);
    const h = makeBatchHarness({ diff, failAt: [2] });
    await run(h);
    expect(h.notifyUsers).not.toHaveBeenCalled();
    expect(h.sqls.some((s) => s.sql.includes('sync_events') && JSON.stringify(s.params).includes('ai-review-partial'))).toBe(true);
  });

  it('全部批次失败 → unavailable 走既有 degrade 收口：不落评论、告警发出（alert 语义不变）', async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile);
    const h = makeBatchHarness({ diff, failAt: [0, 1, 2] });
    const result = await run(h);
    expect(result.state).toBe('unavailable');
    expect(result.error).toContain('boom-0'); // 首个错误
    expect(h.inserts).toHaveLength(0);
    expect(h.notifyUsers).toHaveBeenCalledTimes(1);
    expect(h.sqls.some((s) => s.sql.includes(`ai_state='unavailable'`))).toBe(true);
  });

  it('partial 幂等早退：非 force 重复投递不重跑，回报已有条数与 state（design §4.4）', async () => {
    const h = makeBatchHarness({ row: { ai_state: 'partial' }, diff: [smallFile('a.c')] });
    const result = await run(h);
    expect(result).toEqual({ state: 'partial', findings: 7 });
    expect(h.engineCalls()).toBe(0);
  });

  it('force 重跑 partial → 放行 + 同引擎整组替换 + 批次按本次重算（场景①，不留上一轮标注）', async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile);
    const h = makeBatchHarness({ row: { ai_state: 'partial' }, diff });
    const result = await run(h, { force: true });
    expect(h.engineCalls()).toBe(3);
    expect(result.state).toBe('done');
    // DELETE 先于 INSERT（writeComments 整组替换语义原样），且终态 UPDATE 带 ai_batch（本次摘要）
    const delIdx = h.sqls.findIndex((s) => s.sql.includes('DELETE FROM review_comments'));
    const insIdx = h.sqls.findIndex((s) => s.sql === 'INSERT INTO review_comments');
    expect(delIdx).toBeGreaterThanOrEqual(0);
    expect(insIdx).toBeGreaterThan(delIdx);
    expect(summaryOf(h.sqls, 'done')).toMatchObject({ batches: 3, succeeded: 3 });
  });

  it('批数达上限 → 只跑前 N 批，uncovered 路径落摘要（页面可见，不静默丢）', async () => {
    vi.stubEnv('KB_AI_REVIEW_MAX_BATCHES', '2');
    vi.stubEnv('KB_AI_DIFF_BUDGET', BUDGET);
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile); // 上限 2 → [a,b],[c,d]，e 未覆盖
    const h = makeBatchHarness({ diff });
    const result = await new AiReviewProcessor(h.deps).run(5);
    expect(h.engineCalls()).toBe(2);
    expect(result.state).toBe('done');
    expect(summaryOf(h.sqls, 'done')).toMatchObject({ batches: 2, succeeded: 2, uncovered: ['e.c'] });
  });

  it('contextProvider 每批独立调用，收到的 diff 就是该批文件（切片跟随，design §4.2）', async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile);
    const h = makeBatchHarness({ diff });
    await run(h);
    const provider = h.deps.contextProvider as ReturnType<typeof vi.fn>;
    expect(provider).toHaveBeenCalledTimes(3);
    const batch0 = (provider.mock.calls[0][0] as { diff: DiffFile[] }).diff.map((f) => f.path);
    expect(batch0).toEqual(['a.c', 'b.c']);
  });
});
```

- [x] **Step 2: 运行确认失败**

Run: `pnpm test:unit apps/worker/src/ai/ai-review.processor.spec.ts`
Expected: FAIL（分批路径不存在：新 describe 全红；既有「换引擎重跑」describe 应保持全绿）

- [x] **Step 3: 实现编排改造**

`apps/worker/src/ai/ai-review.processor.ts`，改动分六处：

1. **import**：`@kb/shared` 的类型 import 加 `type AiBatchSummary, type DiffFile`（按现有 import 分组风格）；从 `./budget` 加 `import { diffFileCost, splitIntoBatches } from './budget';`。

2. **`AiReviewResult`（L41-46）**：

```ts
export interface AiReviewResult {
  state: AiState;
  /** 本次**写出**的评论条数（幂等早退时为该评审已有的 AI 评论数） */
  findings: number;
  error?: string;
  /** 分批路径回执的批次摘要（单次路径不带）；job 层不需要为此新分支——只透传 */
  batches?: AiBatchSummary;
}
```

3. **幂等闸（L120）扩 partial**：

```ts
    // 幂等：重复投递不重复写评论（「没找到问题」也是 done，见下）。手动重跑（force）例外。
    // partial 与 done 同为「已有结论」终态：成功批意见已落库，重跑必须走 force（design §4.4）
    if ((row.ai_state === 'done' || row.ai_state === 'partial') && !opts.force) {
      const existing = await this.aiCommentCount(reviewId);
      logInfo('ai', `初审跳过（幂等早退）：评审 ${reviewId} 已 ${row.ai_state}，已有 ${existing} 条 AI 意见`);
      return { state: row.ai_state, findings: existing };
    }
```

4. **决策点（L166 `loadDiff` 之后）**：现状 `const diff = ...` 与 `const base: ReviewInput = ...` 之间插桩：

```ts
      const diff = await this.deps.loadDiff(row.project_id, row.revision);
      // 分批决策点（design §4.1）：摊平总量（与 splitIntoBatches 同一成本模型）超单批阈值才进
      // 分批；不超走下面的单次路径**逐行不动**——小提交零影响由代码路径分离保证，不靠运行时等价。
      const totalCost = diff.reduce((n, f) => n + diffFileCost(f), 0);
      if (totalCost > this.cfg.ai.diffBudget) {
        return await this.runBatched(row, reviewer, diff, workdir);
      }
      const base: ReviewInput = { /* ……现状 L167-174 原样…… */ };
```

（`run()` 尾部单次路径的 `markDone(reviewId)` 调用**不改**——Step 6 的默认参数保持其零改动，落 `ai_batch=NULL` 清掉重跑前残留。）

5. **新增 `runBatched` 私有方法**（放 `run()` 之后、`review()` 之前）：

```ts
  /**
   * 分批路径（design §4.2-4.4）：路径排序贪心装箱 → 逐批构造 ReviewInput（impact/context
   * 按批切片跟随）→ 成功批 findings 收尾一次落库（writeComments 同引擎整组替换语义原样复用）。
   * 引擎内部既有重试（两引擎各 ×2）已在引擎里做，编排层不重试整批：失败记 failed[index] 继续。
   * 进程中途崩溃时已成功批不落库，由 BullMQ job 重试（attempts: 3）整体重跑补齐——与现状
   * all-or-nothing 同构（design §4.3 取舍）。
   */
  private async runBatched(row: ReviewRow, reviewer: AIReviewer, diff: DiffFile[], workdir: string): Promise<AiReviewResult> {
    const threshold = this.cfg.ai.diffBudget;
    const maxBatches = this.cfg.ai.reviewMaxBatches;
    const { batches, uncovered } = splitIntoBatches(diff, threshold, maxBatches);
    // 「被截断地看了」≠「未覆盖」：单文件超预算的路径另记 oversized（design §3.4）
    const oversized = diff.filter((f) => diffFileCost(f) > threshold).map((f) => f.path);
    const summary: AiBatchSummary = {
      threshold, maxBatches, batches: batches.length, succeeded: 0, failed: [], uncovered, oversized,
    };
    const merged: Finding[] = [];

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const paths = new Set(batch.map((f) => f.path));
      // 影响面按批过滤（CommitImpact.files 天然按文件组织）；impact=NULL 透传合成 unavailable
      // 形态（与单次路径同款）；每批各享全部段落预算（KB_AI_IMPACT/CONTEXT_BUDGET 等口径不变）
      const impact = row.impact
        ? { ...row.impact, files: row.impact.files.filter((f) => paths.has(f.path)) }
        : { level: 'unavailable' as const, computed_at: new Date().toISOString(), files: [] };
      try {
        const base: ReviewInput = { diff: batch, impact, context: [], projectId: row.project_id };
        const input: ReviewInput = { ...base, context: await this.deps.contextProvider(base, workdir) };
        merged.push(...(await reviewer.review(input)));
        summary.succeeded += 1;
      } catch (e) {
        // 前 200 字符够排查（整段 stack 不进 jsonb；终态 ai_error 另有 AI_ERROR_MAX 截断）
        summary.failed.push({ index: i, error: errorText(e).slice(0, 200) });
      }
    }

    if (summary.failed.length === 0) {
      const written = await this.writeComments(row.id, reviewer.engine, merged);
      await this.markDone(row.id, summary);
      logInfo(
        'ai',
        `初审终态 done（分批 ${summary.batches} 批）：评审 ${row.id} 引擎 ${reviewer.engine} ` +
          `写出 ${written} 条意见${uncovered.length > 0 ? `，${uncovered.length} 个文件未覆盖` : ''}`,
      );
      return { state: 'done', findings: written, batches: summary };
    }
    if (summary.succeeded === 0) {
      // 全部批次失败 = 引擎不可用：走既有 degrade 三段收口（告警去重 + 审计不去重，design §4.4）
      return await this.degrade(row, (summary.failed[0]?.error ?? '').slice(0, AI_ERROR_MAX), 'ai-review-failed');
    }

    // partial：成功批意见照常落库（收尾一次整组替换）；**不发 alert**——告警面向「需要管理员
    // 出手」的故障（引擎不可用），部分批失败是可自愈的增强面降级，页面标注即可（design §12）
    const written = await this.writeComments(row.id, reviewer.engine, merged);
    const error = summary.failed
      .map((f) => `第 ${f.index + 1}/${summary.batches} 批失败：${f.error}`)
      .join('；')
      .slice(0, AI_ERROR_MAX);
    logWarn('ai', `初审终态 partial：评审 ${row.id} ${summary.succeeded}/${summary.batches} 批成功（${error}）`);
    await this.markPartial(row.id, error, summary);
    try {
      await writeAudit(this.ds, row.project_id, 'ai', 'error', {
        reason: 'ai-review-partial', reviewId: row.id, batches: summary.batches, failed: summary.failed,
      });
    } catch (e) {
      logWarn('ai', `项目 ${row.project_id} 初审 partial 审计未写入：${errorText(e)}`);
    }
    return { state: 'partial', findings: written, error, batches: summary };
  }
```

（`ReviewRow.impact` 的类型是 `CommitImpact | null`，过滤分支对 `files` 的收窄如 TS 报错，用非空断言或先解局部变量，保持与单次路径 L171 同构。）

6. **落库方法三处**（`degrade` 之后）：

```ts
  private async markDone(reviewId: number, batch: AiBatchSummary | null = null): Promise<void> {
    // 单次路径不传 batch（落 NULL——force 重跑会清掉上一轮分批残留）；分批路径写本次摘要
    await this.ds.query(
      `UPDATE reviews SET ai_state='done', ai_error=NULL, ai_batch=$2 WHERE id=$1`,
      [reviewId, batch === null ? null : JSON.stringify(batch)],
    );
  }

  /** partial 终态：ai_error 标注失败批，ai_batch 带完整摘要（design §4.4） */
  private async markPartial(reviewId: number, error: string, batch: AiBatchSummary): Promise<void> {
    await this.ds.query(
      `UPDATE reviews SET ai_state='partial', ai_error=$2, ai_batch=$3 WHERE id=$1`,
      [reviewId, error, JSON.stringify(batch)],
    );
  }

  private async markUnavailable(reviewId: number, error: string): Promise<void> {
    // ai_batch=NULL：force 重跑从 partial 转全失败时，不留上一轮的 partial 标注（场景①「批次按本次重算」）
    await this.ds.query(
      `UPDATE reviews SET ai_state='unavailable', ai_error=$2, ai_batch=NULL WHERE id=$1`,
      [reviewId, error],
    );
  }
```

- [x] **Step 4: 运行确认通过（新 describe 全绿 + 既有用例不回归）**

Run: `pnpm test:unit apps/worker/src/ai/ai-review.processor.spec.ts`
Expected: PASS（新 9 用例 + 既有 4 用例全绿）

- [x] **Step 5: worker 全量单测 + 构建**

Run: `pnpm test:unit apps/worker && pnpm -r build`
Expected: PASS + 构建成功

- [x] **Step 6: Commit**

```bash
git add apps/worker/src/ai/ai-review.processor.ts apps/worker/src/ai/ai-review.processor.spec.ts
git commit -m "feat: worker 大提交分批编排与 partial 终态收口（ai-review-batching 4）

- loadDiff 后按摊平总量分流：不超阈值单次路径逐行不动（小提交零影响）
- 分批循环：impact/context 按批切片跟随，失败批记 failed 继续，收尾一次 writeComments
- 终态三态：done/partial/unavailable；幂等闸扩 partial；partial 不发 alert
- markDone/markPartial/markUnavailable 同步维护 reviews.ai_batch（重跑不留旧摘要）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: web 展示（列表 partial 标签 + 详情页批次提示条）

**Files:**
- Modify: `apps/web/src/api.ts`（`ReviewDetail.review` 加 `aiBatch`；`@kb/shared` 类型 import 加 `AiBatchSummary`）
- Modify: `apps/web/src/views/review-view-model.ts`（新增 `aiBatchNotice` 纯函数）
- Modify: `apps/web/src/views/ReviewListView.vue:71-73`（`AI_STATE_LABELS` 加 partial）
- Modify: `apps/web/src/views/ReviewDetailView.vue`（意见区提示条 + `aiEmptyText` partial 分支）
- Test: `apps/web/src/views/review-view-model.spec.ts`、`apps/web/src/views/review-detail-wiring.spec.ts`

**Interfaces:**
- Consumes: `AiBatchSummary`（Task 1，经 api 回传 `review.aiBatch`）；`review-view-model.ts` 现有纯函数导出模式；`review-detail-wiring.spec.ts` 的「源码断言接线」模式（本仓 .vue 组件不做挂载单测，模板由 `vue-tsc` 把守）。
- Produces: `function aiBatchNotice(batch: AiBatchSummary | null): string | null`（null = 不渲染提示条）。

- [x] **Step 1: 写失败测试（纯函数文案）**

`apps/web/src/views/review-view-model.spec.ts`：import 区加 `aiBatchNotice` 与 `import type { AiBatchSummary } from '@kb/shared';`，文件尾部追加：

```ts
describe('aiBatchNotice（分批评审提示条，ai-review-batching）', () => {
  const batch = (over: Partial<AiBatchSummary>): AiBatchSummary => ({
    threshold: 4096, maxBatches: 4, batches: 3, succeeded: 3, failed: [], uncovered: [], oversized: [], ...over,
  });

  it('null（小提交/存量行）→ null，不渲染', () => {
    expect(aiBatchNotice(null)).toBeNull();
  });

  it('全成功：本提交改动较大，AI 分 N 批评审；uncovered 非空追加「X 个文件未覆盖」', () => {
    expect(aiBatchNotice(batch({}))).toBe('本提交改动较大，AI 分 3 批评审');
    expect(aiBatchNotice(batch({ uncovered: ['z/late.c', 'y/late.c'] })))
      .toBe('本提交改动较大，AI 分 3 批评审，2 个文件未覆盖');
  });

  it('partial：AI 分 N 批评审，M/N 批成功；uncovered 非空再追加（X 个文件未覆盖）', () => {
    expect(aiBatchNotice(batch({ succeeded: 2, failed: [{ index: 1, error: 'boom' }] })))
      .toBe('AI 分 3 批评审，2/3 批成功');
    expect(aiBatchNotice(batch({ succeeded: 2, failed: [{ index: 0, error: 'x' }], uncovered: ['z.c'] })))
      .toBe('AI 分 3 批评审，2/3 批成功（1 个文件未覆盖）');
  });

  it('oversized 非空 → 追加「其中 K 个超大文件内容有截断」', () => {
    expect(aiBatchNotice(batch({ oversized: ['big.c'] })))
      .toBe('本提交改动较大，AI 分 3 批评审；其中 1 个超大文件内容有截断');
  });
});
```

- [x] **Step 2: 运行确认失败**

Run: `pnpm test:unit apps/web/src/views/review-view-model.spec.ts`
Expected: FAIL（`aiBatchNotice` 未导出）

- [x] **Step 3: 实现 `aiBatchNotice`**

`apps/web/src/views/review-view-model.ts` 尾部追加：

```ts
/** 分批评审提示条文案（design §7）：`ai_batch` 为空（小提交/存量行）返回 null 不渲染。
 *  三分支：全成功 / partial（M/N 批成功）；uncovered 与 oversized 各自追加一句。 */
export function aiBatchNotice(batch: AiBatchSummary | null): string | null {
  if (!batch) return null;
  const n = batch.batches;
  let text: string;
  if (batch.failed.length === 0) {
    text = `本提交改动较大，AI 分 ${n} 批评审`;
    if (batch.uncovered.length > 0) text += `，${batch.uncovered.length} 个文件未覆盖`;
  } else {
    text = `AI 分 ${n} 批评审，${batch.succeeded}/${n} 批成功`;
    if (batch.uncovered.length > 0) text += `（${batch.uncovered.length} 个文件未覆盖）`;
  }
  if (batch.oversized.length > 0) text += `；其中 ${batch.oversized.length} 个超大文件内容有截断`;
  return text;
}
```

（文件头部 `@kb/shared` 的类型 import 加 `AiBatchSummary`；该文件现有 import 风格照抄。）

- [x] **Step 4: 运行确认通过**

Run: `pnpm test:unit apps/web/src/views/review-view-model.spec.ts`
Expected: PASS

- [x] **Step 5: 类型与视图接线**

1. `apps/web/src/api.ts`：顶部 `@kb/shared` type import 加 `AiBatchSummary`；`ReviewDetail` 接口的 `review` 块在 `aiError` 后加：

```ts
    aiState: string; aiEngine: string | null; aiError: string | null; aiBatch: AiBatchSummary | null;
```

2. `apps/web/src/views/ReviewListView.vue:71-73` 的 `AI_STATE_LABELS` 改为：

```ts
const AI_STATE_LABELS: Record<string, string> = {
  pending: '待初判', running: '初判中', done: '已初判', partial: '部分完成', unavailable: '不可用', failed: '失败',
};
```

（`aiStateLabel` 的 `?? s` 兜底已就绪，渲染处零改动。）

3. `apps/web/src/views/ReviewDetailView.vue`：
   - `./review-view-model` 的 import 列表加 `aiBatchNotice`；
   - `aiEmptyText` computed（L145-152）在 `if (s === 'running')` 分支后插入：

```ts
  if (s === 'partial') return `AI 初审部分完成：${detail.value?.review.aiError ?? '有批次失败'}，成功批次意见见下方`;
```

   - `aiEmptyText` 之后新增 computed：

```ts
/** 分批评审提示条（ai_batch 非空才渲染；小提交与存量行不出现） */
const aiNotice = computed(() => aiBatchNotice(detail.value?.review.aiBatch ?? null));
```

   - 模板「意见」区：`<div class="section-title">意见</div>`（L56）之后、`ai-bar` 之前插入：

```html
        <el-alert v-if="aiNotice" type="info" :closable="false" show-icon class="ai-batch-notice" :title="aiNotice" />
```

   - scoped style 追加：

```css
.ai-batch-notice { margin-bottom: var(--kb-space-2); }
```

- [x] **Step 6: 接线断言（wiring spec）**

`apps/web/src/views/review-detail-wiring.spec.ts`：顶部 readFileSync 处补 `const listSrc = readFileSync(join(__dirname, 'ReviewListView.vue'), 'utf8');`，describe 内追加用例：

```ts
  it('分批评审：详情页真的接了 aiBatchNotice 提示条，列表标签字典含 partial（ai-review-batching）', () => {
    expect(detailSrc).toMatch(/aiBatchNotice\s*\(/);
    expect(detailSrc).toMatch(/<el-alert[^>]*ai-batch-notice/);
    expect(listSrc).toMatch(/partial:\s*'部分完成'/);
  });
```

Run: `pnpm test:unit apps/web/src/views/review-detail-wiring.spec.ts`
Expected: PASS

- [x] **Step 7: web 构建（vue-tsc 是模板层唯一防线）+ Commit**

Run: `pnpm -r build`
Expected: web 的 `vue-tsc --noEmit && vite build` 成功

```bash
git add apps/web/src/api.ts apps/web/src/views/review-view-model.ts apps/web/src/views/review-view-model.spec.ts \
        apps/web/src/views/ReviewListView.vue apps/web/src/views/ReviewDetailView.vue \
        apps/web/src/views/review-detail-wiring.spec.ts
git commit -m "feat: web 评审页分批提示条与部分完成标签（ai-review-batching 5）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: 配置面收尾（compose 白名单 / deploy.md 变量表）+ 文档口径

**Files:**
- Modify: `ops/docker-compose.yml`（`KB_AI_DIFF_BUDGET` 行后追加新变量；行号约 L73）
- Modify: `docs/kb-platform/deploy.md`（变量量表 L79-83 段；若有部署步骤/迁移清单段落按 §11.1 补口径）
- Modify: `docs/kb-platform/server-deploy-runbook.md`（迁移口径：本 change 有 1 个迁移，必须重跑 migrate）
- Modify: `docs/kb-platform/ai-engine-setup.md`（§三 L87-101 预算表 + §7.2 L281 E2BIG 表述）
- Modify: `docs/kb-platform/review-workflow-guide.md`（§7.1 L317-341 的 `ai_state` 取值表加 partial 行 + 提示条口径）

**Interfaces:**
- Consumes: Task 2 的变量语义（默认 4、positiveFromEnv）；Design Doc §6 / §11。
- Produces: 运维可见的完整配置面与口径一致的文档。

- [x] **Step 1: compose 白名单追加**

`ops/docker-compose.yml` 在 `KB_AI_DIFF_BUDGET: "${KB_AI_DIFF_BUDGET:-4096}"` 行后追加（数值项加引号的既定纪律）：

```yaml
      # 分批评审批数上限（ai-review-batching）：摊平 diff 超单批阈值时最多拆几批调用引擎，
      # 超出文件页面标注「未覆盖」。非正数/未配回退 4（positiveFromEnv）
      KB_AI_REVIEW_MAX_BATCHES: "${KB_AI_REVIEW_MAX_BATCHES:-4}"
```

（该段属 `*appenv` 锚点，api/worker/mcp 三容器共用——只有 worker 读它，注入无害。）

- [x] **Step 2: deploy.md 变量表登记 + 阈值行注释升级**

`docs/kb-platform/deploy.md` 环境变量表（`svn-commit-notify-review` 段）：

1. `KB_AI_DIFF_BUDGET` 行的作用列改为：

```markdown
| `KB_AI_DIFF_BUDGET` | `4096` | **worker** | 两引擎共用的**单批阈值**（字符）：摊平 diff 不超过它的提交走单次调用路径（行为与分批能力引入前完全一致）；超过则按文件路径排序贪心分批，每批各享该额度（批内仍兜底截断）——ai-review-batching 语义升级 |
```

2. 紧随其后加新行：

```markdown
| `KB_AI_REVIEW_MAX_BATCHES` | `4` | **worker** | 分批评审批数上限：超出上限只评审字典序前 N 批，其余文件在评审页标注「未覆盖 X 个文件」（不静默丢弃）。0/负数/非法值回退 4——ai-review-batching 新增 |
```

3. 在 deploy.md 中 grep `migrate`（`grep -n "migrate" docs/kb-platform/deploy.md`），在部署/升级步骤处补充口径：**本 change 引入 1 个迁移（reviews.ai_batch jsonb）——load 新镜像后必须重跑 `pnpm migrate` 再 up**（与上一 change 的「零新迁移勿重跑」相反；漏跑的直接症状是 worker 写 ai_batch 报「column does not exist」）。

- [x] **Step 3: runbook 迁移口径**

`grep -n "迁移\|migrate\|零新迁移" docs/kb-platform/server-deploy-runbook.md` 定位上一 change 的迁移口径段（claude-headless-container 的「零新迁移勿重跑」），更新为：本次交付包含迁移 `1760000000012-AiReviewBatch`（reviews 加 ai_batch jsonb，additive nullable），服务器侧顺序 = `load 新镜像 → 重跑 migrate → up`；`.env` 可选追加 `KB_AI_REVIEW_MAX_BATCHES=4`（省略走默认）；`KB_AI_DIFF_BUDGET` 现值 4096 不需要改——语义升级后它就是单批阈值，调大它 = 每批装更多、批数更少（Design Doc §11.2/11.3）。

- [x] **Step 4: ai-engine-setup.md §三 与 §7**

1. §三（L87-101）：预算表 `KB_AI_DIFF_BUDGET` 行的「管什么」改为「塞进**单批** prompt 的 diff 文本量（`flattenDiff`，批内超预算则整段丢弃并追加「…（已截断）」）」；表下补一段与表格新行 `KB_AI_REVIEW_MAX_BATCHES | 4 | 两引擎共用 | 分批评审批数上限（摊平总量超单批阈值时启用分批；超出文件标注未覆盖）`；并注明「摊平总量超过 `KB_AI_DIFF_BUDGET` 的提交不再『弃后续全部』，而是按文件路径排序贪心分成多批、逐批评审后合并意见——每批仍各享三个段落预算的全额」。
2. §7.2（E2BIG，L281-295）：保留「argv 131,072 字节硬限制」与「把预算调到很大 E2BIG 会回来」的警告，更新表述为：分批评审后单批 diff 被单批阈值兜住（默认 4096 字符量级），prompt 进一步远离 `MAX_ARG_STRLEN`；分批正是对大提交 E2BIG 与覆盖面缺失的编排层解法（argv 根治仍属非目标，表述同步 design §8）。

- [x] **Step 5: review-workflow-guide.md §七**

§7.1（L317-341）`ai_state` 取值表加一行（插在 `done` 之后）：

```markdown
| `partial` | 部分完成（详情页提示条：AI 分 N 批评审，M/N 批成功） | 分批评审中有批次失败：**成功批次的意见已照常落库**，失败批次在提示条与 `ai_error` 中标注；不阻塞评审流转、不触发管理员告警 |
```

并补两段口径：① 大提交分批——摊平 diff 超单批阈值（`KB_AI_DIFF_BUDGET`）时 AI 按文件路径排序分 N 批评审（上限 `KB_AI_REVIEW_MAX_BATCHES`，默认 4），详情页 AI 区顶部提示「本提交改动较大，AI 分 N 批评审」；超上限文件标注「X 个文件未覆盖」，单文件超预算标注「K 个超大文件内容有截断」。② 手动重跑 partial：整组替换该引擎旧意见，批次与 `ai_state` 按本次重跑重新计算；`running`/`failed` 两个文案分支仍是防御性死分支（当前永不落库），`partial` 是真实落库值。

- [x] **Step 6: 文档自检 + Commit**

Run: `grep -rn "KB_AI_REVIEW_MAX_BATCHES" ops/docker-compose.yml docs/kb-platform/ | wc -l`
Expected: ≥ 3（compose 1 + deploy.md 1 + ai-engine-setup.md 1；runbook 视 Step 3 落点另计）

```bash
git add ops/docker-compose.yml docs/kb-platform/deploy.md docs/kb-platform/server-deploy-runbook.md \
        docs/kb-platform/ai-engine-setup.md docs/kb-platform/review-workflow-guide.md
git commit -m "docs: 分批评审配置面白名单与文档口径（ai-review-batching 6）

- compose 白名单追加 KB_AI_REVIEW_MAX_BATCHES（默认 4）
- deploy.md 变量表登记 + KB_AI_DIFF_BUDGET 注释升级为「单批阈值」+ 迁移必跑口径
- ai-engine-setup.md §三/§7.2、review-workflow-guide.md §7.1 改写（截断→分批、E2BIG 同步、partial 表）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: 回归验证 + dev 大提交实证（tasks.md 任务 7）

**Files:**
- 无代码改动（验证型任务）。产物：tasks.md 勾选与验证证据（按 Comet Build/Verify 流程记录，不新建报告文件）。

**Interfaces:**
- Consumes: 前 6 个任务的全部交付物；dev 环境（`pnpm dev:pg` / `pnpm migrate` / `pnpm dev:api` / `pnpm dev:worker` / web `:5173`）。

- [x] **Step 1: 全量构建 + 单测**

Run: `pnpm -r build && pnpm test:unit`
Expected: 全绿（本计划新增/修改的所有 spec + 既有套件零回归）

- [x] **Step 2: 集成测试回归（有 PG 时）**

Run: `pnpm dev:pg && KB_IT=1 pnpm test:int`
Expected: 全绿（重点：`apps/worker/test/ai-review.int.spec.ts`、`apps/worker/test/full-loop.int.spec.ts`、`packages/db/test/migrate.int.spec.ts`——迁移链与自动路径落库形态不回归）

- [x] **Step 3: dev 迁移验证（新列落库）**

```bash
pnpm dev:pg && pnpm migrate
docker exec -it $(docker ps -qf name=pg) psql -U kb -d kb -c "\d reviews" 2>/dev/null || \
  psql -h 127.0.0.1 -U kb -d kb -c "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name='reviews' AND column_name='ai_batch';"
```

Expected: `ai_batch | jsonb | YES`

- [x] **Step 4: dev 分批链路实证（r4161 量级）**

启动 `pnpm dev:api` + `pnpm dev:worker` + web（`pnpm --filter @kb/web dev`，:5173）。fgv100 工作副本只做 `svn update`（products/ 只读纪律）。二选一路径：

1. **真实大提交**：对 fgv100 r4161（2059 文件 / 17.5MB diff）对应的评审，以 admin 在详情页点「重新初审」（force）；
2. **受控触发**：`.env` 临时把 `KB_AI_DIFF_BUDGET` 调小（如 `2048`）重启 worker，对任一中等提交 force 重跑（验证完**必须改回 4096**）。

验证点（对照 delta spec 场景）：
- worker 日志出现分批评审（`初审终态 done（分批 N 批）` 或 `partial`），引擎调用次数 = 批数；
- 详情页 AI 区顶部出现提示条（全成功文案 / uncovered 计数 / oversized 计数至少命中一种），列表页该行 AI 状态显示「已初判」或「部分完成」；
- `SELECT ai_state, ai_batch FROM reviews WHERE id=<id>;` 的摘要形状与 `AiBatchSummary` 一致；
- 小提交对照：任一不超阈值的评审 force 重跑，日志无分批字样、`ai_batch` 为 NULL（小提交零影响场景）。

- [x] **Step 5: 勾选 tasks.md 并记录证据**

按 `comet-build` 流程勾选 `openspec/changes/ai-review-batching/tasks.md` 的 7 个任务（整行勾选）；验证证据（命令输出/页面截图路径）记入 Comet 状态，不新建独立报告文件。若勾选产生文件变更：

```bash
git add openspec/changes/ai-review-batching/tasks.md
git commit -m "chore: 勾选 ai-review-batching 任务清单（ai-review-batching 7）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## Self-Review 记录

- **Spec 覆盖**：delta spec 10 场景 → Task 1（同目录同批/单文件超预算/达上限的算法面）、Task 2+6（上限可配置/单批阈值沿用）、Task 4（小提交零影响/分批全成功/部分批次失败/手动重跑/引擎故障降级的编排面）、Task 5（页面提示与标注）、Task 7（回归与实证）全覆盖；Design Doc §5.3「列表接口不加 ai_batch」、§8 时长分析（不改 `AI_LOCK_MS`）、§12 取舍（partial 不告警）均已在对应任务的注释/文档口径中落位。
- **类型一致性**：`AiBatchSummary` 七字段在 shared 定义、worker 摘要构造、api 透传、web `aiBatchNotice` 消费四处一致；`AI_STATES` 顺序 `['pending','done','partial','unavailable']` 在 constants 与 config.spec 断言一致；`markDone` 默认参保持单次路径调用点零改动。
- **已核数字**：kb-core 用例的成本推导（oneLine cost=30、Σ=60、budget-2 反向截断）与 worker 用例的批划分（5 文件预算 60 → 3 批、上限 2 → uncovered=['e.c']）均按 `flattenDiff` 成本模型手工核算；若实现后测试红，先复核实现再动断言。
