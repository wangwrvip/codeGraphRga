/** 定制台账 CSV：解码（UTF-8 → GBK 回退）+ 解析（RFC 4180 子集）+ 表头映射 + 模板。
 *  字段级校验与归一**全部在服务端**（逐行结果报告）；本层只负责把文件变成原样字符串行。 */

/** 表头 12 列定稿（模板即此行 + BOM）。「定制文档关联」列已随 doc_links 形态移除（2026-10-28）：
 *  历史导出的 13 列文件仍可导入——表头按名映射，多余列自然忽略 */
export const CSV_HEADERS = [
  '定制号', '型号', '定制日期', '类别', '客户名', '摘要', '状态',
  '研发确认人', '测试发布人', '固件版本', '发布日期', '关联版本',
] as const;

/** 模板：前置 BOM（Windows Excel 否则把中文表头读成乱码）；不放示例数据行（会被当真导入） */
export const TEMPLATE_CSV = `﻿${CSV_HEADERS.join(',')}\r\n`;

export interface LedgerCsvRow {
  /** 源文件物理行号（表头是第 1 行，数据从第 2 行起；报告回显用） */
  line: number;
  customId: string;
  models: string[];
  customDate: string;
  category: string;
  customer: string;
  summary: string;
  status: string;
  releaseConfirmBy: string;
  releasePublishBy: string;
  releaseFirmware: string;
  releaseDate: string;
  revisions: string[];
}

function stripBom(text: string): string {
  return text.startsWith('﻿') ? text.slice(1) : text;
}

/**
 * 解码：先 UTF-8 严格解码（fatal:true，坏字节抛错而非静默替换 U+FFFD——
 * readAsText 默认行为对 GBK 文件不报错， Chinese Excel 导出常为 GBK），
 * 失败回退 GBK；双失败提示另存 UTF-8。
 */
export function decodeCsvText(buffer: ArrayBuffer): { text: string; encoding: 'utf-8' | 'gbk' } {
  try {
    return { text: stripBom(new TextDecoder('utf-8', { fatal: true }).decode(buffer)), encoding: 'utf-8' };
  } catch {
    try {
      return { text: stripBom(new TextDecoder('gbk', { fatal: true }).decode(buffer)), encoding: 'gbk' };
    } catch {
      throw new Error('无法识别文件编码，请将文件另存为「CSV UTF-8」后重试');
    }
  }
}

/** RFC 4180 子集状态机：引号包裹、"" 转义、引号内逗号/换行、\r\n 与 \n、跳过全空行 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const n = text.length;
  const endCell = () => {
    row.push(cell);
    cell = '';
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < n; ) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        cell += ch;
        i += 1;
      }
      continue;
    }
    if (ch === '"' && cell === '') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      endCell();
      i += 1;
      continue;
    }
    if (ch === '\r' && text[i + 1] === '\n') {
      endRow();
      i += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      endRow();
      i += 1;
      continue;
    }
    cell += ch;
    i += 1;
  }
  if (cell !== '' || row.length > 0) endRow();
  // 空行保留（占用物理行号）：过滤会让后续行的 line 漂移；跳过逻辑在 gridToRows
  return rows;
}

/** 多值拆分：英文分号 ; 与中文分号 ； 都接受 */
export function splitMulti(cell: string): string[] {
  return cell
    .split(/[;；]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

/** 表头映射 + 行组装。表头列序不敏感；缺「定制号」列 → 整体报错（防选错文件）；
 *  表头取第一个非空行（容忍文件头部空行），空数据行跳过但占用物理行号 */
export function gridToRows(grid: string[][]): LedgerCsvRow[] {
  const headerIdx = grid.findIndex((r) => r.some((c) => c.trim() !== ''));
  if (headerIdx < 0) return [];
  const header = grid[headerIdx].map((h) => h.trim());
  const idx = (name: string): number => header.indexOf(name);
  if (idx('定制号') < 0) {
    throw new Error('表头缺少「定制号」列，不是本模板的 CSV；请下载模板后按列填写');
  }
  const at = (row: string[], i: number): string => (i >= 0 && i < row.length ? row[i] : '');
  const out: LedgerCsvRow[] = [];
  for (let r = headerIdx + 1; r < grid.length; r++) {
    const row = grid[r];
    if (!row.some((c) => c.trim() !== '')) continue;   // 空行：跳过但保住后续行的物理行号
    const cell = (name: string): string => at(row, idx(name));
    out.push({
      line: r + 1, // 物理行号（1 起；表头行也计数）
      customId: cell('定制号'),
      models: splitMulti(cell('型号')),
      customDate: cell('定制日期'),
      category: cell('类别'),
      customer: cell('客户名'),
      summary: cell('摘要'),
      status: cell('状态'),
      releaseConfirmBy: cell('研发确认人'),
      releasePublishBy: cell('测试发布人'),
      releaseFirmware: cell('固件版本'),
      releaseDate: cell('发布日期'),
      revisions: splitMulti(cell('关联版本')),
    });
  }
  return out;
}
