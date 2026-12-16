import { changedRanges, type DiffFile, type Finding } from '@kb/shared';

/** 锚点校验结果：`findings` 与入参等长同序；`dropped` 为原本带行号但未命中变更区间（被置 null）的条数 */
export interface AnchoredFindings {
  findings: Finding[];
  dropped: number;
}

/**
 * AI 意见的行号/路径锚点校验（`llm-rag` 与 `claude-headless` 共用，OPT-07）。
 *
 * 这是防幻觉的最后一道：模型经常给一个「看起来像」的行号（旧行号、同文件相邻函数），
 * 或指向本次 diff 之外的文件。评审页会把 `line` 直接当锚点渲染，宁可退化成整体意见
 * （`line=null`，仍显示在评审页上），也不能锚到错误的代码位置。
 *
 * - `line` 必须落在该文件本次 diff 的**变更行区间**内（`changedRanges`，跳过纯删除 hunk）；
 * - `path` 不在本次变更 diff 里时同样置 null（区间无从谈起）；
 * - 原本 `line === null` 的整体意见原样保留，不计数进 `dropped`。
 *
 * 纯函数、不碰 IO；两个引擎各自负责在返回值上打日志（见调用方）。
 */
export function anchorFindings(diff: DiffFile[], findings: Finding[]): AnchoredFindings {
  const ranges = new Map<string, Array<{ from: number; to: number }>>();
  for (const f of diff) ranges.set(f.path, changedRanges(f));

  let dropped = 0;
  const anchored = findings.map((f) => {
    if (f.line === null) return f;
    const rs = ranges.get(f.path);
    const hit = rs !== undefined && rs.some((r) => f.line! >= r.from && f.line! <= r.to);
    if (hit) return f;
    dropped += 1;
    return { ...f, line: null };
  });
  return { findings: anchored, dropped };
}
