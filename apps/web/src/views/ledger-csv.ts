/** 定制台账 CSV：解码（UTF-8 → GBK 回退）+ 模板；解析与表头映射已移入 `@kb/shared`
 *  （`customization-csv.ts`）——后端文件夹批量导入复用同一份实现。
 *  字段级校验与归一**全部在服务端**（逐行结果报告）；本层只负责把文件变成原样字符串行。 */
import { CSV_HEADERS, stripBom } from '@kb/shared';

// 重导出：既有 import 点（弹窗、spec）无需改动
export { CSV_HEADERS, gridToRows, parseCsv, splitMulti, type LedgerCsvRow } from '@kb/shared';

/** 模板：前置 BOM（Windows Excel 否则把中文表头读成乱码）；不放示例数据行（会被当真导入） */
export const TEMPLATE_CSV = `${'﻿'}${CSV_HEADERS.join(',')}\r\n`;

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
