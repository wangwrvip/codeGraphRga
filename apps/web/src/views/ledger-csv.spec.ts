import { describe, expect, it } from 'vitest';
import { CSV_HEADERS, TEMPLATE_CSV, decodeCsvText, gridToRows, parseCsv, splitMulti } from './ledger-csv';

describe('parseCsv（RFC 4180 子集）', () => {
  it('基本逗号与 CRLF/LF 混行', () => {
    expect(parseCsv('a,b\nc,d\r\ne,f')).toEqual([['a', 'b'], ['c', 'd'], ['e', 'f']]);
  });
  it('引号内逗号/换行与 "" 转义', () => {
    expect(parseCsv('"a,b","c""d","e\nf",g')).toEqual([['a,b', 'c"d', 'e\nf', 'g']]);
  });
  it('行尾无换行也收尾；空行保留（物理行号语义）；空单元格行保留', () => {
    expect(parseCsv('a,b')).toEqual([['a', 'b']]);
    expect(parseCsv('a,b\n\n\nc,d')).toEqual([['a', 'b'], [''], [''], ['c', 'd']]);
    expect(parseCsv('a,,c')).toEqual([['a', '', 'c']]);
  });
});

describe('decodeCsvText（UTF-8 → GBK 回退）', () => {
  it('UTF-8 正常解码并剥 BOM', () => {
    const bytes = new TextEncoder().encode('﻿定制号,型号');
    const r = decodeCsvText(bytes.buffer);
    expect(r).toEqual({ text: '定制号,型号', encoding: 'utf-8' });
  });
  it('非法 UTF-8 字节回退 GBK（中文 Excel 导出常见形态）', () => {
    // 「定制号」的 GBK 编码（硬编码样本，避免测试依赖 GBK 编码器）
    const gbkBytes = new Uint8Array([0xb6, 0xa8, 0xd6, 0xc6, 0xba, 0xc5]);
    const r = decodeCsvText(gbkBytes.buffer);
    expect(r.encoding).toBe('gbk');
    expect(r.text).toContain('定制号');
  });
  it('双失败抛中文错误', () => {
    // 0x80 单字节在 UTF-8 非法；构造一个 GBK 也解不了的字节串（0xFF 0xFF）
    expect(() => decodeCsvText(new Uint8Array([0x80, 0xff, 0xff, 0xfe]).buffer)).toThrow(/无法识别文件编码/);
  });
});

describe('gridToRows（表头映射）', () => {
  it('按表头名取列（列序不敏感）、行号=物理行号、多值列分号拆分（中英文都认）', () => {
    const rows = gridToRows([
      CSV_HEADERS.slice(),
      ['FF1', 'V8；V9', '2022-03-29', '小', '客户甲', '摘要', '进行中', '张三', '李四', 'v1.2', '2022-04-01', 'r4050;4051'],
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      line: 2,
      customId: 'FF1',
      models: ['V8', 'V9'],
      customDate: '2022-03-29',
      status: '进行中',
      releaseConfirmBy: '张三',
      revisions: ['r4050', '4051'],
    });
  });
  it('历史 13 列文件（含已移除的「定制文档关联」列）仍可导入：按名映射，多余列忽略', () => {
    const rows = gridToRows([
      [...CSV_HEADERS, '定制文档关联'],
      ['FF1', 'V8', '2022-01-01', '', '', '', '', '', '', '', '', 'r1', 'doc/定制/x.doc;https://a.b/c'],
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ customId: 'FF1', revisions: ['r1'] });
    expect('docLinks' in rows[0]).toBe(false);
  });
  it('表头乱序也按名映射', () => {
    const rows = gridToRows([
      ['型号', '定制号', '定制日期'],
      ['V8', 'FF1', '2022-01-01'],
    ]);
    expect(rows[0]).toMatchObject({ customId: 'FF1', models: ['V8'], customDate: '2022-01-01' });
  });
  it('缺「定制号」列 → 中文报错', () => {
    expect(() => gridToRows([['型号', '定制日期']])).toThrow(/表头缺少「定制号」列/);
  });
  it('文件中部空行跳过但后续行保持物理行号；文件头空行不遮表头（评审 Minor#4 回归）', () => {
    const rows = gridToRows([
      [''],
      CSV_HEADERS.slice(),
      ['FF1', 'V8', '2022-01-01'],
      [''],
      ['FF2', 'V8', '2022-01-02'],
    ]);
    expect(rows.map((r) => [r.customId, r.line])).toEqual([['FF1', 3], ['FF2', 5]]);
  });

  it('缺其他列按空串补齐（可选列后补）', () => {
    const rows = gridToRows([['定制号'], ['FF1']]);
    expect(rows[0]).toMatchObject({ customId: 'FF1', models: [], summary: '', revisions: [] });
  });
});

describe('TEMPLATE_CSV / splitMulti', () => {
  it('模板以 BOM 开头且恰为 12 列表头', () => {
    expect(TEMPLATE_CSV.startsWith('﻿')).toBe(true);
    expect(parseCsv(TEMPLATE_CSV.slice(1))).toEqual([CSV_HEADERS.slice() as unknown as string[]]);
  });
  it('splitMulti：两种分号、trim、滤空', () => {
    expect(splitMulti(' a;b；c ; ; ')).toEqual(['a', 'b', 'c']);
    expect(splitMulti('')).toEqual([]);
  });
});
