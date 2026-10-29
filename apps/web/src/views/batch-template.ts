/**
 * 文件夹导入模板的 zip 生成（浏览器端，零依赖）。
 *
 * 为什么手写而不用库：整个 zip 只有 3 个小文本文件、无压缩需求（STORED 免 deflate 实现），
 * 手写约 80 行即可，比引入一个 fflate/jszip 依赖更适合"只为了一个模板"的场景。
 * 采用 STORED（不压缩）+ 标准 local file header / central directory 结构；
 * 文件名与内容一律 UTF-8，并置通用标志 bit 11（UTF-8 名称标志），中文名在 Windows/macOS 解压不乱码。
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntry { path: string; content: string }

/** 最小 zip 写出（STORED；UTF-8 名称） */
export function buildZip(entries: ZipEntry[]): Blob {
  const enc = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.path);
    const dataBytes = enc.encode(entry.content);
    const crc = crc32(dataBytes);
    const isDir = entry.path.endsWith('/');

    // local file header（30 + name）
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);   // signature
    lv.setUint16(4, 20, true);           // version needed
    lv.setUint16(6, 0x0800, true);       // flags: bit 11 = UTF-8 names
    lv.setUint16(8, 0, true);            // method: STORED
    lv.setUint16(10, 0, true);           // mod time
    lv.setUint16(12, 0, true);           // mod date
    lv.setUint32(14, crc, true);         // crc32
    lv.setUint32(18, dataBytes.length, true);  // compressed size
    lv.setUint32(22, dataBytes.length, true);  // uncompressed size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);           // extra length
    lfh.set(nameBytes, 30);

    parts.push(lfh.slice().buffer as ArrayBuffer, dataBytes.slice().buffer as ArrayBuffer);

    // central directory header（46 + name）
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);           // version made by
    cv.setUint16(6, 20, true);           // version needed
    cv.setUint16(8, 0x0800, true);       // flags: UTF-8
    cv.setUint16(10, 0, true);           // STORED
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);           // extra
    cv.setUint16(32, 0, true);           // comment
    cv.setUint16(34, 0, true);           // disk
    cv.setUint16(36, 0, true);           // internal attrs
    cv.setUint32(38, isDir ? 0x10 : 0, true);  // external attrs: dir bit
    cv.setUint32(42, offset, true);      // local header offset
    cdh.set(nameBytes, 46);
    central.push(cdh);

    void isDir;
    offset += lfh.length + dataBytes.length;
  }

  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);              // disk number
  ev.setUint16(6, 0, true);              // disk with CD
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  for (const c of central) parts.push(c.slice().buffer as ArrayBuffer);
  parts.push(eocd.slice().buffer as ArrayBuffer);
  return new Blob(parts, { type: 'application/zip' });
}

/**
 * 文件夹导入模板：backlog.csv（BOM + 12 列表头、无数据行）+ 三级示例目录 + 说明。
 * 示例目录仅示意结构——上传前必须替换或删除，否则会因定制号「示例定制号」不存在而报失败。
 */
export function buildTemplateZip(headers: readonly string[]): Blob {
  const csv = `${'\uFEFF'}${headers.join(',')}\r\n`;
  const readme = [
    '定制台账「文件夹批量导入」模板说明',
    '',
    '目录结构（必需）：',
    '  backlog.csv                       ← 与 CSV 导入相同的 12 列，先建档',
    '  定制号/型号/定制日期/任意文件       ← 递归挂到对应条目',
    '',
    '日期两种写法都认：20260703 或 2026-07-03（目录名与 CSV 均可）。',
    '日期目录下的子目录会保留在文件名里（如「水文版本/说明.doc」），页面上可见、可分组；',
    '下载保存名只取文件末名（不含子目录）。',
    '',
    '⚠️ 本目录与文件仅为格式示意，上传前请替换成你的真实内容，或直接删除示例目录。',
    '⚠️ 若保留示例目录，会因定制号「示例定制号」在台账中不存在而报「条目未找到」失败。',
    '',
    '限制：单次最多 500 个文件（含 backlog.csv）；单个文件 ≤50MB；每条目最多 20 个上传件；',
    '     默认支持：办公文档（doc/docx/xls/xlsx/ppt/pptx/pdf/txt/md/csv）、归档（zip/7z/rar）、图片（jpg/jpeg/png/bmp/gif）、',
    '     音视频（mp3/wav/m4a/flac/ogg/mp4/avi/mkv/mov/m4v/ts）与固件 bin；',
    '     管理员可用环境变量 KB_DOC_EXT_WHITELIST 自定义白名单（见部署文档）。',
    '',
    '扩展后缀：在包根放一个 filetypes.txt（与 backlog.csv 同层），内容为逗号或换行分隔的后缀',
    '（如 crt,key,pem）——这些后缀**追加**到默认白名单，本次导入即可上传。',
  ].join('\r\n');

  return buildZip([
    { path: 'backlog.csv', content: csv },
    { path: 'filetypes.txt', content: '# 追加后缀白名单（本行是注释，# 开头的行忽略）。\n# 逗号或换行分隔；这些后缀会**追加**到默认白名单，仅本文件夹的导入生效。\n# 示例（去掉前面的 # 即生效）：\n# crt,key,pem\n' },
    { path: '示例定制号/示例型号/20260703/说明.txt', content: readme },
  ]);
}
