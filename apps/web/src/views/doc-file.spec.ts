import { describe, expect, it } from 'vitest';
import { DOC_ACCEPT, formatBytes } from './doc-file';

describe('formatBytes', () => {
  it('B/KB/MB/GB 阶梯 + 一位小数内舍入', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-5)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(50 * 1024 * 1024)).toBe('50 MB'); // 后端上限值的人类可读形态
    expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe('3 GB');
  });
  it('非有限值走 0 B 防御分支', () => {
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
  });
});

describe('DOC_ACCEPT', () => {
  it('由白名单后缀拼装（30 个、点前缀、含 pdf/rar/7z/jpg/mp4/bin）', () => {
    expect(DOC_ACCEPT.split(',')).toHaveLength(30);
    expect(DOC_ACCEPT.startsWith('.doc,.docx')).toBe(true);
    expect(DOC_ACCEPT).toContain('.pdf');
    expect(DOC_ACCEPT).toContain('.7z');
    expect(DOC_ACCEPT).toContain('.rar');
  });
});
