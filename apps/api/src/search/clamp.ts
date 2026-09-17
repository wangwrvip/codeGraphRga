/** 查询参数钳位：undefined/空串/非数字 → 默认值；其余截断取整后夹进 [min,max] */
export function clampInt(raw: string | undefined, def: number, min: number, max: number): number {
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}
