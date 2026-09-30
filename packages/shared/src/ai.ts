/**
 * AI 初审的领域形状（design §5.2）：worker 的引擎实现（T17 `llm-rag` / T18 `claude-headless`）
 * 与编排落库（T19）共用，api 侧读到的是落进 `review_comments` 的结果。
 *
 * 这里只放**跨模块契约**：引擎入参、引擎出参、引擎接口、检索回来的源码片段。
 * 提示词模板、预算裁剪、JSON 抠取都是 `llm-rag` 的实现细节，不在这份契约里
 * （T18 的 headless 引擎不需要它们）。
 */
import type { DiffFile } from './diff';
import type { CommitImpact } from './impact';
import type { FindingSeverity } from './constants';

/**
 * 检索回来的一段源码（`contextProvider` 的产物）。
 *
 * `line` 是**该片段首行在文件里的真实行号**——初审意见的 `line` 锚点要能对回 diff，
 * 所以片段必须自带定位，而不是一段无出处的文本。
 */
export interface ContextSnippet {
  path: string;
  line: number;
  text: string;
}

/** 一次初审的全部输入：变更内容 + 影响面 + 相关源码 + 项目（`projectId` 供引擎定位索引） */
export interface ReviewInput {
  diff: DiffFile[];
  impact: CommitImpact;
  context: ContextSnippet[];
  projectId: number;
}

/**
 * 一条结构化初审意见。
 *
 * - `line` 可为 `null`：整体性意见（命名风格、缺测试）没有行锚点，`null` 是合法值而不是缺陷；
 * - `severity` 复用 `@kb/shared` 的 `FindingSeverity`（即 `FINDING_SEVERITIES`），
 *   引擎扩等级这里跟着走，不另造字符串字面量；
 * - `evidence` 可选：给人看的佐证（代码片段/规则说明）。
 *
 * ⚠ `apps/api/src/reviews/review-comments.service.ts` 的 `ReviewFindingInput` 与本类型
 * **结构等价**（T14 交付时已注明），因此 T19 可把 `Finding[]` 直接传给 `addAi`。
 * 一处漂移另一处就该跟上——本类型的字段变更需同步核对那边。
 */
export interface Finding {
  path: string;
  line: number | null;
  severity: FindingSeverity;
  message: string;
  evidence?: string;
}

/**
 * 初审引擎抽象。两个实现：`llm-rag`（默认，单轮 RAG）与 `claude-headless`（可选）。
 *
 * `engine` 是**落库用的标识**：它原样写进 `review_comments.engine`，页面上「AI 生成（引擎名）」
 * 显示的也是它——所以它必须是稳定、可读、与平台配置里的引擎名一致的短标识。
 *
 * `review()` 失败时**抛错**（不返回空数组）：空数组的语义是「AI 看过了，没问题」，
 * 与「AI 没看成」是两件事，T19 靠这个区分 `ai_state='done'` 与 `'unavailable'`。
 */
export interface AIReviewer {
  readonly engine: string;
  review(input: ReviewInput): Promise<Finding[]>;
  health(): Promise<boolean>;
}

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
