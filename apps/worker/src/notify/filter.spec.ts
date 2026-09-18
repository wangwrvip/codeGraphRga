import { describe, expect, it } from 'vitest';
import { selectSubscribers, type SubscriptionRow } from './filter';

const sub = (userId: number, pathPattern: string): SubscriptionRow => ({ userId, pathPattern });

describe('selectSubscribers：按订阅 pattern 过滤收件人', () => {
  it('订阅整个项目（空 pattern）→ 恒入选', () => {
    expect(selectSubscribers([sub(1, '')], [['app/a.c']])).toEqual([1]);
    expect(selectSubscribers([sub(1, '')], [])).toEqual([1]); // 批次没有变更文件也入选
    expect(selectSubscribers([sub(1, '')], [[], ['app/a.c']])).toEqual([1]);
  });

  it('路径订阅命中变更文件 → 入选（含目录前缀命中）', () => {
    expect(selectSubscribers([sub(7, 'app/video/**')], [['app/video/a.c']])).toEqual([7]);
    expect(selectSubscribers([sub(7, 'app/video')], [['app/video/deep/a.c']])).toEqual([7]);
  });

  it('路径订阅未命中 → 不入选', () => {
    expect(selectSubscribers([sub(7, 'app/video/**')], [['app/audio/a.c']])).toEqual([]);
    expect(selectSubscribers([sub(7, 'app/video/**')], [])).toEqual([]); // 无文件时路径订阅不入选
    expect(selectSubscribers([sub(7, 'app/videox/**')], [['app/video/a.c']])).toEqual([]); // 前缀同名目录不误命中
  });

  it('同一用户多条订阅命中同一批次 → 按 userId 去重，只出现一次', () => {
    const subs = [sub(7, 'app/video/**'), sub(7, 'app/audio/**'), sub(8, 'app/video/**')];
    expect(selectSubscribers(subs, [['app/video/a.c', 'app/audio/b.c']])).toEqual([7, 8]);
  });

  it('跨 revision：任一 revision 的任一文件命中即入选', () => {
    expect(selectSubscribers([sub(7, 'app/video/**')], [['app/audio/a.c'], ['app/video/b.c']])).toEqual([7]);
    expect(selectSubscribers([sub(7, 'app/video/**')], [['app/video/b.c'], ['app/audio/a.c']])).toEqual([7]);
  });

  it('空订阅列表 → 空结果；纯函数不改动入参', () => {
    const subs = [sub(7, 'app/video/**')];
    const files = [['app/video/a.c']];
    const snapshot = JSON.stringify({ subs, files });
    expect(selectSubscribers([], files)).toEqual([]);
    expect(selectSubscribers(subs, files)).toEqual([7]);
    expect(JSON.stringify({ subs, files })).toBe(snapshot);
  });
});
