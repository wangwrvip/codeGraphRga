import { DOC_EXT_WHITELIST } from '@kb/shared';

/** 上传控件 accept 值：白名单后缀 → ".doc,.docx,…"（与后端白名单同源，勿手抄清单） */
export const DOC_ACCEPT: string = DOC_EXT_WHITELIST.map((e) => `.${e}`).join(',');

/** 字节数人性化（1024 进制；一位小数内舍入——2 KB 而非 2.0 KB） */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  const r = Math.round(v * 10) / 10;
  return `${r} ${units[i]}`;
}

/** blob 落盘为指定文件名（CustomizationImportDialog.downloadTemplate 同法：objectURL → a[download] → revoke） */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  // 批量导入的 filename 含子目录时取末段：download 属性里的 / 会被浏览器替换/拍平，保存名保持干净
  a.download = filename.split('/').pop() ?? filename;
  a.click();
  URL.revokeObjectURL(url);
}
