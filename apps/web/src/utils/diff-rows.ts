import type { DiffFileDto, DiffHunkDto } from '../api';

/** 单文件 >2000 行截断 + 展开（design doc 第 5 节）。按**内容行**计，不含 hunk 头。 */
export const TRUNCATE = 2000;

/** 渲染行：hunk 头（hunk 字段）或一行 diff 内容（del/add/ctx 其一 + 两侧行号） */
export interface Row { hunk?: string; del?: string; add?: string; ctx?: string; lnDel?: number; lnAdd?: number }

/** side-by-side 配对：hunk 内连续 - 块与 + 块按行号对齐成行，余量单边呈现 */
export function rowsOf(h: DiffHunkDto): Row[] {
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
    for (let k = 0; k < n; k++) {
      rows.push({
        del: dels[k], add: adds[k],
        lnDel: dels[k] !== undefined ? oldNo - dels.length + k : undefined,
        lnAdd: adds[k] !== undefined ? newNo - adds.length + k : undefined,
      });
    }
  }
  return rows;
}

/** 整文件内容行数（不含 hunk 头），用于「该文件共 N 行」 */
export function contentRowCount(f: DiffFileDto): number {
  return f.hunks.reduce((n, h) => n + rowsOf(h).length, 0);
}

/** 整文件渲染序列：每个 hunk 一个头行 + 该 hunk 的内容行。
 *  **必须按文件构建一次**——组件曾在 `v-for hunk` 内层调用按文件构建的函数，
 *  导致 N 个 hunk 把整个文件渲染 N 遍（且 hunk 头被当代码行重复）。 */
export function buildRows(f: DiffFileDto): Row[] {
  const out: Row[] = [];
  for (const h of f.hunks) {
    out.push({ hunk: `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@` });
    out.push(...rowsOf(h));
  }
  return out;
}

/** 截断按内容行数算，hunk 头始终保留（否则截断后看不出所在 hunk） */
export function visibleRows(f: DiffFileDto, expanded: boolean): Row[] {
  const rows = buildRows(f);
  if (expanded) return rows;
  const out: Row[] = [];
  let content = 0;
  for (const r of rows) {
    if (r.hunk !== undefined) { out.push(r); continue; }
    if (content >= TRUNCATE) break;
    content++;
    out.push(r);
  }
  return out;
}

export function isTruncated(f: DiffFileDto, expanded: boolean): boolean {
  return !expanded && contentRowCount(f) > TRUNCATE;
}

/**
 * 该新增侧行号是否在**默认可显示**的 diff 行内。
 *
 * 定位前预检用：超过 `TRUNCATE` 的内容行不会渲染，即便数据里存在也定位不到；
 * 纯删除行没有新增侧行号，返回 false。这样「定位失败只提示不跳转」才有可靠判据。
 */
export function hasVisibleNewLine(f: DiffFileDto, line: number): boolean {
  return visibleRows(f, false).some((r) => r.lnAdd === line);
}
