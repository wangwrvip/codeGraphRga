import { describe, expect, it } from 'vitest';
import { WATCH_DEFAULT_INTERVAL_SEC, WATCH_MAX_PROJECTS_PER_TICK, WATCH_WAKE_TICK_SEC } from '@kb/shared';
import { advanceCursor, effectiveIntervalSec, limitProjects } from './cursor';

describe('advanceCursor 游标推进（纯函数）', () => {
  it('空仓库空跑：null + 无记录 → 0', () => {
    expect(advanceCursor(null, [])).toBe(0);
  });

  it('取最大修订号，不假设连续（中间可能被过滤）', () => {
    expect(advanceCursor(4156, [{ revision: 4157 }, { revision: 4159 }])).toBe(4159);
  });

  it('hook + bull 重复投递同一条 → 幂等不前进', () => {
    expect(advanceCursor(4156, [{ revision: 4156 }])).toBe(4156);
  });

  it('乱序/旧记录不回退游标', () => {
    expect(advanceCursor(4156, [{ revision: 4155 }])).toBe(4156);
    expect(advanceCursor(4156, [{ revision: 4155 }, { revision: 4156 }, { revision: 4154 }])).toBe(4156);
  });

  it('从 null 起步时取记录最大值', () => {
    expect(advanceCursor(null, [{ revision: 99 }, { revision: 100 }])).toBe(100);
  });

  it('忽略非法修订号（NaN/非数字），不让游标被污染', () => {
    expect(advanceCursor(4156, [{ revision: Number.NaN }, { revision: 4157 }])).toBe(4157);
    expect(advanceCursor(4156, [{ revision: Number.NaN }])).toBe(4156);
  });

  it('不修改入参数组', () => {
    const entries = [{ revision: 4157 }];
    advanceCursor(4156, entries);
    expect(entries).toEqual([{ revision: 4157 }]);
  });
});

describe('limitProjects 单轮项目上限', () => {
  it('按 id 升序取前 N，超限截断且顺序稳定（乱序输入也稳定）', () => {
    const input = [{ id: 3 }, { id: 1 }, { id: 5 }, { id: 2 }, { id: 4 }];
    expect(limitProjects(input, 3)).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(limitProjects(input, 10)).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }]);
  });

  it('不修改入参数组', () => {
    const input = [{ id: 2 }, { id: 1 }];
    limitProjects(input, 1);
    expect(input).toEqual([{ id: 2 }, { id: 1 }]);
  });

  it('上限不可用（空串环境变量渲染出的 0 / NaN）→ 回落默认上限，不静默扫 0 个项目', () => {
    const many = Array.from({ length: WATCH_MAX_PROJECTS_PER_TICK + 10 }, (_, i) => ({ id: i + 1 }));
    // 容器里 `${KB_WATCH_MAX_PROJECTS_PER_TICK:-}` 未配置时 Number('') === 0，语义应为「未配置」
    expect(limitProjects(many, Number(''))).toHaveLength(WATCH_MAX_PROJECTS_PER_TICK);
    expect(limitProjects(many, Number.NaN)).toHaveLength(WATCH_MAX_PROJECTS_PER_TICK);
    expect(limitProjects(many, -1)).toHaveLength(WATCH_MAX_PROJECTS_PER_TICK);
    expect(limitProjects(many, WATCH_MAX_PROJECTS_PER_TICK)).toHaveLength(WATCH_MAX_PROJECTS_PER_TICK);
  });
});

describe('effectiveIntervalSec 有效轮询间隔', () => {
  it('未配置（null/undefined）→ 默认 60s', () => {
    expect(effectiveIntervalSec(null)).toBe(WATCH_DEFAULT_INTERVAL_SEC);
    expect(effectiveIntervalSec(undefined)).toBe(WATCH_DEFAULT_INTERVAL_SEC);
  });

  it('下限钳位：5 → 10', () => {
    expect(effectiveIntervalSec(5)).toBe(10);
  });

  it('上限钳位：999999 → 86400', () => {
    expect(effectiveIntervalSec(999999)).toBe(86400);
  });

  it('区间内取值原样透出', () => {
    expect(effectiveIntervalSec(30)).toBe(30);
    expect(effectiveIntervalSec(86400)).toBe(86400);
    expect(effectiveIntervalSec(10)).toBe(10);
  });

  it('空串环境变量陷阱（Number(\'\') === 0）→ 视为未配置取默认，绝不落到 0', () => {
    expect(effectiveIntervalSec(Number(''))).toBe(WATCH_DEFAULT_INTERVAL_SEC);
    expect(effectiveIntervalSec(Number('5'))).toBe(10);   // '5' → 5 → 钳到下限
    expect(effectiveIntervalSec(Number('999999'))).toBe(86400);
    expect(effectiveIntervalSec(Number('abc'))).toBe(WATCH_DEFAULT_INTERVAL_SEC);
  });

  it('可指定回落值：唤醒 tick 空串时回落到 WATCH_WAKE_TICK_SEC 而不是 60s', () => {
    expect(effectiveIntervalSec(Number(''), WATCH_WAKE_TICK_SEC)).toBe(WATCH_WAKE_TICK_SEC);
    expect(effectiveIntervalSec(30, WATCH_WAKE_TICK_SEC)).toBe(30);
  });

  it('fallbackSec 自身不可用（NaN/0/undefined）→ 落回常量默认，绝不返回 NaN', () => {
    // NaN 会一路变成 every: NaN → bullmq 抛「Either .pattern or .every options must be defined」
    // → 启动期崩溃，且报错看不出是配置问题
    expect(effectiveIntervalSec(undefined, Number.NaN)).toBe(WATCH_DEFAULT_INTERVAL_SEC);
    expect(effectiveIntervalSec(null, Number.NaN)).toBe(WATCH_DEFAULT_INTERVAL_SEC);
    expect(effectiveIntervalSec(undefined, 0)).toBe(WATCH_DEFAULT_INTERVAL_SEC);
    expect(effectiveIntervalSec(undefined, Number(''))).toBe(WATCH_DEFAULT_INTERVAL_SEC);
    // 项目值有效时不受坏 fallback 牵连
    expect(effectiveIntervalSec(5, Number.NaN)).toBe(10);
    expect(effectiveIntervalSec(30, Number.NaN)).toBe(30);
  });

  it('任意输入组合都产出有限值（防御 every: NaN 导致的启动崩溃）', () => {
    const projectValues = [null, undefined, 0, 5, 30, Number(''), 999999, Number.NaN, 1e309];
    const fallbacks = [undefined, Number.NaN, 0, Number(''), 30, 999999];
    for (const p of projectValues) {
      for (const f of fallbacks) {
        const sec = effectiveIntervalSec(p, f as number);
        expect(Number.isFinite(sec)).toBe(true);
        expect(sec).toBeGreaterThanOrEqual(10);
        expect(sec).toBeLessThanOrEqual(86400);
      }
    }
  });

  it('小数/字符串数字输入被取整', () => {
    expect(effectiveIntervalSec(30.7)).toBe(30);
    expect(Number.isInteger(effectiveIntervalSec(30.7))).toBe(true);
  });
});
