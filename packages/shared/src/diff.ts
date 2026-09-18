/** svn unified diff → 结构化文件数组（供 side-by-side 渲染）。
 *  文件以 "Index: <path>" 开始；hunk 头 "@@ -o[,n] +p[,m] @@"；行类型 +/-/空格（空串行按上下文处理，
 *  但吞掉 split 产生的末尾空串）。"---/+++/===" 与 "\ No newline…" 行跳过不计数。
 *
 *  2026-09-18 自 apps/api/src/history/diff-parser.ts 逐字搬迁至 shared（api 该文件改为本模块的 re-export）：
 *  worker 的影响面计算与 api 的 diff 渲染必须共用同一个解析器，两份实现必然漂移。 */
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

/** 变更后的行区间集合：跳过 newLines===0 的纯删除 hunk；返回 [from,to] 闭区间（to = newStart+newLines-1）。
 *  这是影响面计算的输入——区间必须落在「变更后」的坐标系里，才能与索引的 start_line/end_line 对齐。 */
export function changedRanges(f: DiffFile): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  for (const h of f.hunks) {
    // 纯删除 hunk 在变更后不占任何一行：留下区间只会命中删除点附近的无关符号
    if (h.newLines === 0) continue;
    ranges.push({ from: h.newStart, to: h.newStart + h.newLines - 1 });
  }
  return ranges;
}
