import { describe, expect, it } from 'vitest';
import { buildTemplateZip, buildZip } from './batch-template';
import { CSV_HEADERS } from '@kb/shared';

/** 极简 zip 读取器（只够本测试用）：解析 EOCD → central directory → 各条目的 local header 与内容。
 *  独立实现而不复用 buildZip 的内部结构，否则写错读错会一起错（测试要能独立证伪）。 */
function readZip(blob: Blob): Promise<Array<{ name: string; content: string }>> {
  return blob.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    const dv = new DataView(buf);
    // EOCD 在尾部（本模板无 comment，故固定 22 字节）
    const eocdOff = bytes.length - 22;
    expect(dv.getUint32(eocdOff, true)).toBe(0x06054b50);
    const count = dv.getUint16(eocdOff + 10, true);
    let cdOff = dv.getUint32(eocdOff + 16, true);
    const out: Array<{ name: string; content: string }> = [];
    // ignoreBOM:true —— 默认 false 会把内容开头的 BOM 吞掉，导致「模板带 BOM」这一断言失真
    const dec = new TextDecoder('utf-8', { ignoreBOM: true });
    for (let i = 0; i < count; i++) {
      expect(dv.getUint32(cdOff, true)).toBe(0x02014b50);
      const flags = dv.getUint16(cdOff + 8, true);
      const method = dv.getUint16(cdOff + 10, true);
      const compSize = dv.getUint32(cdOff + 20, true);
      const nameLen = dv.getUint16(cdOff + 28, true);
      const lfhOff = dv.getUint32(cdOff + 42, true);
      const name = dec.decode(bytes.subarray(cdOff + 46, cdOff + 46 + nameLen));
      expect(flags & 0x0800).toBe(0x0800);        // UTF-8 名称标志
      expect(method).toBe(0);                     // STORED
      // local header 的 name/extra 长度决定数据起点
      const lNameLen = dv.getUint16(lfhOff + 26, true);
      const lExtraLen = dv.getUint16(lfhOff + 28, true);
      const dataOff = lfhOff + 30 + lNameLen + lExtraLen;
      out.push({ name, content: dec.decode(bytes.subarray(dataOff, dataOff + compSize)) });
      cdOff += 46 + nameLen;
    }
    return out;
  });
}

describe('batch-template（文件夹导入模板 zip）', () => {
  it('模板含 backlog.csv 与三级示例目录说明', async () => {
    const entries = await readZip(buildTemplateZip(CSV_HEADERS));
    expect(entries.map((e) => e.name).sort()).toEqual([
      'backlog.csv',
      'filetypes.txt',
      '示例定制号/示例型号/20260703/说明.txt',
    ]);
  });

  it('backlog.csv 带 BOM、表头 12 列、无数据行', async () => {
    const entries = await readZip(buildTemplateZip(CSV_HEADERS));
    const csv = entries.find((e) => e.name === 'backlog.csv')!.content;
    expect(csv.charCodeAt(0)).toBe(0xfeff);                       // BOM
    const lines = csv.replace(/^﻿/, '').split('\r\n').filter(Boolean);
    expect(lines).toHaveLength(1);                                // 只有表头，无示例数据行
    expect(lines[0].split(',')).toEqual([...CSV_HEADERS]);
    expect(lines[0]).toContain('定制号');
  });

  it('说明文件明确标注仅格式示意、需替换或删除', async () => {
    const entries = await readZip(buildTemplateZip(CSV_HEADERS));
    const readme = entries.find((e) => e.name.endsWith('说明.txt'))!.content;
    expect(readme).toContain('仅为格式示意');
    expect(readme).toContain('删除');
    expect(readme).toContain('500');
  });

  it('中文内容往返不乱码（UTF-8 名称与内容）', async () => {
    const entries = await readZip(buildZip([{ path: '中文/目录/文件.txt', content: '内容：测试尾' }]));
    expect(entries[0].name).toBe('中文/目录/文件.txt');
    expect(entries[0].content).toBe('内容：测试尾');
  });

  it('CRC32 与大小字段自洽（用独立实现校验）', async () => {
    const content = 'abc';
    const blob = buildZip([{ path: 'a.txt', content }]);
    const buf = await blob.arrayBuffer();
    const dv = new DataView(buf);
    const bytes = new Uint8Array(buf);
    // local header: crc 在偏移 14，compressed size 在 18
    expect(dv.getUint32(14, true)).toBe(crc32Ref(new TextEncoder().encode(content)));
    expect(dv.getUint32(18, true)).toBe(content.length);
    expect(bytes.length).toBe((30 + 5) + 3 + (46 + 5) + 22);   // lfh(30+name5) + data3 + cdh(46+name5) + eocd
  });
});

/** 参考 CRC32（独立于被测实现） */
function crc32Ref(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}
