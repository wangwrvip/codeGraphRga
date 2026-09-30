import { afterEach, describe, expect, it, vi } from 'vitest';
import { logError, logInfo, logWarn } from './logger';

/**
 * observability 契约钉住：每条日志必须带 `YYYY-MM-DD HH:mm:ss.SSS [tag] ` 前缀
 * （本地时区、毫秒三位），且 info/warn/error 分流到 console.log/warn/error——
 * 既有大量 spec 用 `vi.spyOn(console, 'warn')` 断言告警，分流不能漂。
 * llm-client 包内自备同款格式函数（不依赖 shared），两边一致性由 client.spec 的行格式断言互钉。
 */
describe('logger：统一时间戳格式（platform-logging）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('每条日志带时间戳前缀 + [tag]，级别分流到 log/warn/error', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    logInfo('ai', '初审完成');
    logWarn('review', '路由为空');
    logError('llm', '请求失败');

    expect(log).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    // 格式正则与 delta spec 逐字一致：补零后的固定位时间戳 + [tag] + 消息原文
    expect(String(log.mock.calls[0][0])).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \[ai\] 初审完成$/);
    expect(String(warn.mock.calls[0][0])).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \[review\] 路由为空$/);
    expect(String(error.mock.calls[0][0])).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \[llm\] 请求失败$/);
  });

  it('时间戳取自当前时刻：字段按本地时区拼回 Date，落在调用前后 1 秒窗口内', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const before = Date.now();

    logInfo('t', 'x');

    const m = String(log.mock.calls[0][0]).match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3}) /);
    expect(m).not.toBeNull();
    // 按本地时区字段构造（与实现的 new Date() 本地格式化互逆）
    const parsed = new Date(+m![1], +m![2] - 1, +m![3], +m![4], +m![5], +m![6], +m![7]).getTime();
    const after = Date.now();
    expect(parsed).toBeGreaterThanOrEqual(before - 1000);
    expect(parsed).toBeLessThanOrEqual(after + 1000);
  });
});
