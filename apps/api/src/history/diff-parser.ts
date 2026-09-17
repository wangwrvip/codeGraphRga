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
