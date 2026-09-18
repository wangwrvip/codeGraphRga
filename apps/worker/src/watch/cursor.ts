import { WATCH_DEFAULT_INTERVAL_SEC, WATCH_MAX_PROJECTS_PER_TICK, WATCH_MIN_INTERVAL_SEC } from '@kb/shared';

/**
 * 提交监听的游标推进与轮询节流纯函数。
 * 无 IO、无全局状态：T5 的扫描链路与 T4 的 hook 端点都从这里取值，避免两处各写一份口径。
 */

/** svn log 条目在本模块只关心修订号（SvnClient 的完整 LogEntry 结构上兼容） */
export interface LogEntryLike {
  revision: number;
}

/** 轮询间隔上限：一天。避免误配出「一小时轮询一次」这种看起来正常实则失效的配置 */
export const WATCH_MAX_INTERVAL_SEC = 86_400;

/**
 * 游标推进：返回新的 last_synced_rev。
 *
 * - 取 `entries` 的最大修订号，不假设连续（中间可能有被过滤/无权限的修订）；
 * - 无新记录或全部不超过当前值时**原样返回**（hook 与 bull 重复投递同一条时幂等不前进）；
 * - 旧记录/乱序记录**不得回退**游标（回退会导致重复通知与重复建评审）；
 * - `lastSyncedRev` 为 null（从未同步过）时等价于 0。
 */
export function advanceCursor(lastSyncedRev: number | null, entries: LogEntryLike[]): number {
  let cursor = lastSyncedRev ?? 0;
  for (const entry of entries) {
    const rev = entry?.revision;
    if (typeof rev !== 'number' || !Number.isFinite(rev)) continue;
    if (rev > cursor) cursor = rev;
  }
  return cursor;
}

/**
 * 单轮应扫描的项目数上限：按 id 升序排序后截断。
 *
 * 排序是必须的——`find()` 不保证稳定顺序，直接 `slice` 会让每轮扫到不同子集，
 * 表现为「有的项目永远轮不到」。
 *
 * `max` 不可用（NaN / 空串环境变量渲染出的 0 / 负数）时回落到默认上限，而不是返回空集：
 * 静默扫 0 个项目等于监听整体失效，且没有任何报错可查。
 */
export function limitProjects<T extends { id: number }>(projects: T[], max: number): T[] {
  const sorted = [...projects].sort((a, b) => a.id - b.id);
  const limit = Number.isFinite(max) && max >= 1 ? Math.trunc(max) : WATCH_MAX_PROJECTS_PER_TICK;
  return sorted.slice(0, limit);
}

/**
 * 有效轮询间隔（秒）：项目级优先，钳位到 [WATCH_MIN_INTERVAL_SEC, WATCH_MAX_INTERVAL_SEC]。
 *
 * 空串陷阱：容器里 `${KB_*:-}` 会把未配置渲染成 `''`，`Number('')` 得到 0 而不是 NaN，
 * 所以「0 / 非数字 / 非正数」一律按未配置处理落到 `fallbackSec`，不能只做 NaN 判断。
 * `fallbackSec` 让唤醒 tick 这类不同默认值的场景复用同一套钳位（空串 → 自己的默认值，而不是 60s）。
 *
 * `fallbackSec` 自身也要归一：`Math.max(10, NaN) === NaN`，一旦漏出 NaN，
 * bullmq 会在 `every: NaN` 上抛「Either .pattern or .every options must be defined」
 * ——表现为启动期崩溃，且看不出是配置问题。
 */
export function effectiveIntervalSec(projectSec: number | null | undefined, fallbackSec: number = WATCH_DEFAULT_INTERVAL_SEC): number {
  const usable = typeof projectSec === 'number' && Number.isFinite(projectSec) && projectSec > 0;
  const sec = usable ? Math.trunc(projectSec) : usableFallback(fallbackSec);
  return Math.min(WATCH_MAX_INTERVAL_SEC, Math.max(WATCH_MIN_INTERVAL_SEC, sec));
}

/** 回落值归一：非有限/非正数（含空串渲染出的 0）→ 常量默认 */
function usableFallback(fallbackSec: number): number {
  return typeof fallbackSec === 'number' && Number.isFinite(fallbackSec) && fallbackSec > 0
    ? Math.trunc(fallbackSec)
    : WATCH_DEFAULT_INTERVAL_SEC;
}
