import type { CommitImpact, ImpactFile } from '../api';

/** 面板的整体状态。`empty` 仅用于调用方直接传 `null`（组件接口允许）——
 *  真正的「接口返回了 unavailable」走 `unavailable` 分支，二者提示文案不同。 */
export type PanelState = 'empty' | 'unavailable' | 'ready';

/**
 * 以 `level` 为唯一业务判据（不看 `files` 长度），外加一道形状防御：
 * - `null` → `empty`；
 * - `unavailable` → `unavailable`（整份影响面算不出来，或后端合成的「尚未计算」）；
 * - **`files` 非数组** → `unavailable`（形状防御，见下）；
 * - 其余 → `ready`。注意**空 diff**（`level:'symbol'` 且 `files: []`）也属于 `ready`：
 *   那是「算过了、这次提交没有变更符号」（纯属性提交），与「还没算」不是一回事。
 *
 * `files` 非数组的防御：组件渲染的是 **HTTP 响应**（编译期类型在运行期不成立），
 * 若 jsonb 被写坏或 T6 将来改了形状，直接 `for (const f of impact.files)` 会抛 `TypeError`。
 * 那发生在**渲染期**，会打掉**整个评审页**（T15 会把本组件挂在评审详情页），而不只是影响面段落。
 * 归 `unavailable` 可把故障限制在本段落内，与「整份算不出来」的既有降级路径同构。
 */
export function panelState(impact: CommitImpact | null): PanelState {
  if (!impact) return 'empty';
  if (!Array.isArray(impact.files)) return 'unavailable';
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
 *
 * `callers` 非数组时（形状防御，同 `symbolCount`/`panelState`）按空数组处理，即走上面的空态分支。
 * 本函数由 `ImpactPanel` 对**每个文件无条件**调用，且发生在**渲染期**：裸读 `file.callers.length`
 * 会抛 `TypeError`，打掉**整个评审页**（T15 已把本组件挂在评审详情页），而不只是调用方段落。
 * 归空数组可把故障限制在本段落内——非数组意味着调用方取不到，与「空」的既有降级同构。
 */
export function callersNote(file: ImpactFile): { empty: boolean; text: string } {
  const callers = Array.isArray(file.callers) ? file.callers : [];
  if (callers.length > 0) return { empty: false, text: '' };
  if (file.level === 'file') return { empty: true, text: file.reason ?? '文件级降级，未取调用方' };
  return { empty: true, text: '无调用方' };
}

/** 面板头部汇总。文件级降级的 `callers` 恒为空，自然计 0。
 *  `files` 非数组时（形状防御，同 `panelState`）返回全零，不抛错。 */
export function symbolCount(impact: CommitImpact): { files: number; symbols: number; callers: number } {
  let symbols = 0;
  let callers = 0;
  const files = Array.isArray(impact.files) ? impact.files : [];
  for (const f of files) {
    symbols += f.symbols?.length ?? 0;
    callers += f.callers?.length ?? 0;
  }
  return { files: files.length, symbols, callers };
}
