/**
 * 静默时段判定（design §3.5）。纯函数、无 IO，跨零点正确。
 *
 * 边界语义：`from` 含、`to` 不含（闭开区间），因此 `to` 时刻恰好恢复推送。
 * 调用方（notify 任务）负责 `level === 'alert'` 的豁免——本函数只回答「此刻是否在静默区间」。
 */

/** 项目级静默时段配置：'HH:mm' + IANA 时区 */
export interface QuietHours {
  from: string;
  to: string;
  tz: string;
}

const HHMM = /^(\d{1,2}):(\d{2})$/;

/** 'HH:mm' → 当日分钟数；格式或取值非法（如 '25:00'）→ null */
function toMinutes(value: string): number | null {
  if (typeof value !== 'string') return null;
  const m = HHMM.exec(value);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

/**
 * 取 `now` 在 `tz` 下的当日分钟数。
 * 用 formatToParts 而非整串 'HH:mm'：某些 ICU 版本在 `hour12:false` 下把午夜写成 '24:00'，
 * 这里对 hour 取 `% 24` 一次性消掉该坑。
 * 非法 tz（Intl 抛 RangeError）→ 退化为按 UTC 判定，**绝不因此抛错**（配置写错不该让通知任务挂掉）。
 */
function minutesOfDay(now: Date, tz: string): number {
  const read = (zone: string): number => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    return hour * 60 + minute;
  };
  try {
    return read(tz);
  } catch {
    return read('UTC');
  }
}

/**
 * 此刻是否落在静默区间。`q` 为 null（项目未配）→ 恒 false。
 * `from === to` 视为空区间（恒 false）：宁可多推一条，也不因误配把通知永久吞掉。
 * `from`/`to` 非法同样返回 false，理由同上。
 */
export function isQuietAt(now: Date, q: QuietHours | null): boolean {
  if (!q) return false;
  const from = toMinutes(q.from);
  const to = toMinutes(q.to);
  if (from === null || to === null || from === to) return false;

  const minutes = minutesOfDay(now, q.tz);
  // from > to = 跨零点：区间被午夜切成两段
  return from > to ? minutes >= from || minutes < to : minutes >= from && minutes < to;
}
