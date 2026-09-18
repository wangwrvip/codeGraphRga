import type { CommitImpact, ImpactFile } from '../api';

/** 面板的整体状态。`empty` 仅用于调用方直接传 `null`（组件接口允许）——
 *  真正的「接口返回了 unavailable」走 `unavailable` 分支，二者提示文案不同。 */
export type PanelState = 'empty' | 'unavailable' | 'ready';

/**
 * 以 `level` 为唯一判据（不看 `files` 长度）：
 * - `null` → `empty`；
 * - `unavailable` → `unavailable`（整份影响面算不出来，或后端合成的「尚未计算」）；
 * - 其余 → `ready`。注意**空 diff**（`level:'symbol'` 且 `files: []`）也属于 `ready`：
 *   那是「算过了、这次提交没有变更符号」（纯属性提交），与「还没算」不是一回事。
 */
export function panelState(impact: CommitImpact | null): PanelState {
  if (!impact) return 'empty';
  if (impact.level === 'unavailable') return 'unavailable';
  return 'ready';
}

/**
 * 文件级降级的标注。返回 `null` 表示该文件不是降级形态，不打 tag。
 *
 * ⚠️ 判据是 `level === 'file'`，**不是** `callers.length === 0`：`level:'file'` 的文件
 * `callers` 恒为 `[]`，但「symbol 级命中且确实无调用方」同样是空数组——两者形状相同、
 * 语义相反，只有 `level`/`reason` 能区分（T6 审查确认的消费语义 1）。
 */
export function fileTag(file: ImpactFile): { text: string; reason?: string } | null {
  if (file.level !== 'file') return null;
  return { text: '文件级', reason: file.reason };
}

/**
 * 调用方区域的空态文案。
 *
 * 空 `callers` 有两种含义，**必须分开呈现**：
 * - `level:'file'` → 文件级降级，压根没去取调用方（用 `reason` 说明），不能说成「无调用方」；
 * - `level:'symbol'` → 真取过了确实没有（「无调用方」）。
 */
export function callersNote(file: ImpactFile): { empty: boolean; text: string } {
  if (file.callers.length > 0) return { empty: false, text: '' };
  if (file.level === 'file') return { empty: true, text: file.reason ?? '文件级降级，未取调用方' };
  return { empty: true, text: '无调用方' };
}

/** 面板头部汇总。文件级降级的 `callers` 恒为空，自然计 0。 */
export function symbolCount(impact: CommitImpact): { files: number; symbols: number; callers: number } {
  let symbols = 0;
  let callers = 0;
  for (const f of impact.files) {
    symbols += f.symbols.length;
    callers += f.callers.length;
  }
  return { files: impact.files.length, symbols, callers };
}
