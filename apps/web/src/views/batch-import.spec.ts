import { describe, expect, it } from 'vitest';
import { BATCH_MAX_BYTES, humanBytes, isBacklogCsv, mergeOutcomes, parseEntry, planBatches } from './batch-import';
import type { BatchImportOutcome } from '@kb/shared';

/** 造 File（Node 环境无 File，用最小替身：只需 name/size/webkitRelativePath） */
function mkFile(relPath: string, size: number): File {
  const name = relPath.split('/').pop()!;
  return { name, size, webkitRelativePath: relPath } as unknown as File;
}

describe('parseEntry（相对路径 → 归属三元组）', () => {
  it('标准三级目录 + 文件名 → 命中，日期归一为 YYYY-MM-DD', () => {
    const r = parseEntry('所选/FF001/M1/20260703/需求.docx');
    expect(r).toEqual({ ok: true, label: 'FF001｜M1｜2026-07-03', customId: 'FF001', model: 'M1', date: '2026-07-03' });
  });

  it('日期已是 YYYY-MM-DD 形态同样命中', () => {
    const r = parseEntry('所选/FF001/M1/2026-07-03/需求.docx');
    expect(r.ok && r.label).toBe('FF001｜M1｜2026-07-03');
  });

  it('子目录里的文件也命中（层级 > 4）', () => {
    const r = parseEntry('所选/FF001/M1/20260703/附件/报告.pdf');
    expect(r.ok && r.label).toBe('FF001｜M1｜2026-07-03');
  });

  it('层级不足 → 判归属不到', () => {
    expect(parseEntry('所选/FF001/需求.docx')).toMatchObject({ ok: false });
    expect(parseEntry('所选/FF001/M1/需求.docx')).toMatchObject({ ok: false });
  });

  it('非法日期 → 判归属不到且原因可读', () => {
    const r = parseEntry('所选/FF001/M1/abc/需求.docx');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toContain('日期无法识别');
  });

  it('格式对但不存在的日期（20260231）→ 拒绝', () => {
    expect(parseEntry('所选/FF001/M1/20260231/需求.docx')).toMatchObject({ ok: false });
  });

  it('Windows 反斜杠路径同样解析', () => {
    const r = parseEntry('所选\\FF001\\M1\\20260703\\需求.docx');
    expect(r.ok && r.label).toBe('FF001｜M1｜2026-07-03');
  });

  it('型号为空的段 → 拒绝', () => {
    expect(parseEntry('所选/FF001//20260703/需求.docx').ok).toBe(false);
  });
});

describe('planBatches（贪心装批）', () => {
  const MB = 1024 * 1024;

  it('backlog.csv 固定落在第 1 批', () => {
    const csv = mkFile('所选/backlog.csv', 1 * MB);
    const files = [csv, mkFile('所选/A/M/20260703/a.docx', 30 * MB), mkFile('所选/B/M/20260703/b.docx', 30 * MB)];
    const plan = planBatches(files, 40 * MB);
    expect(plan.batches[0]).toContain(csv);
    expect(plan.batches.length).toBeGreaterThan(1);
  });

  it('按累计字节装箱：38MB + 5MB 分两批', () => {
    const a = mkFile('所选/A/M/20260703/a.docx', 38 * MB);
    const b = mkFile('所选/B/M/20260703/b.docx', 5 * MB);
    const plan = planBatches([a, b], 40 * MB);
    expect(plan.batches).toEqual([[a], [b]]);
  });

  it('恰好等于上限时仍合入同一批', () => {
    const a = mkFile('所选/A/M/20260703/a.docx', 20 * MB);
    const b = mkFile('所选/B/M/20260703/b.docx', 20 * MB);
    const plan = planBatches([a, b], 40 * MB);
    expect(plan.batches).toHaveLength(1);
  });

  it('单文件超过批上限 → 独占一批（不拒绝，交给后端判定 50MB）', () => {
    const big = mkFile('所选/A/M/20260703/big.docx', 60 * MB);
    const small = mkFile('所选/B/M/20260703/s.docx', 1 * MB);
    const plan = planBatches([big, small], 40 * MB);
    expect(plan.batches.some((b) => b.length === 1 && b[0] === big)).toBe(true);
    expect(plan.totalFiles).toBe(2);
  });

  it('总字节与问题计数正确', () => {
    const ok = mkFile('所选/A/M/20260703/a.docx', 10 * MB);
    const bad = mkFile('所选/放错位置.docx', 1 * MB);
    const plan = planBatches([ok, bad]);
    expect(plan.totalBytes).toBe(11 * MB);
    expect(plan.problemCount).toBe(1);
    expect(plan.rows.find((r) => r.problem)?.filename).toBe('放错位置.docx');
  });

  it('每行都带上自己的批次序号', () => {
    const a = mkFile('所选/A/M/20260703/a.docx', 30 * MB);
    const b = mkFile('所选/B/M/20260703/b.docx', 30 * MB);
    const plan = planBatches([a, b], 40 * MB);
    expect(plan.rows.map((r) => r.batchIndex)).toEqual([0, 1]);
  });

  it('白名单外后缀被剔除出批次并标问题（防 multer 整批拒）', () => {
    const csv = mkFile('所选/backlog.csv', 1024);
    const ok = mkFile('所选/A/M/20260703/a.docx', 1024);
    const exe = mkFile('所选/A/M/20260703/bad.exe', 1024);
    const plan = planBatches([csv, ok, exe]);
    // 后端收到的任何一批都不含 exe
    expect(plan.batches.flat().some((f) => f === exe)).toBe(false);
    expect(plan.batches[0]).toContain(csv);
    // 清单仍列出且标问题、批次 -1
    const row = plan.rows.find((r) => r.filename === 'bad.exe');
    expect(row?.problem).toContain('不支持的文件类型');
    expect(row?.batchIndex).toBe(-1);
    expect(plan.totalFiles).toBe(3);           // 总数按用户所选计
    expect(plan.problemCount).toBe(1);
  });

  it('空输入 → 零批次零行', () => {
    expect(planBatches([])).toMatchObject({ batches: [], rows: [], totalFiles: 0 });
  });

  it('默认批大小为正数常量', () => {
    expect(BATCH_MAX_BYTES).toBeGreaterThan(0);
  });
});

describe('isBacklogCsv', () => {
  it('根目录的 backlog.csv 命中（大小写不敏感）', () => {
    expect(isBacklogCsv(mkFile('所选/backlog.csv', 10))).toBe(true);
    expect(isBacklogCsv(mkFile('所选/BackLog.CSV', 10))).toBe(true);
  });
  it('子目录里的 backlog.csv 不算（只认根）', () => {
    expect(isBacklogCsv(mkFile('所选/A/backlog.csv', 10))).toBe(false);
  });
  it('其他 csv 不算', () => {
    expect(isBacklogCsv(mkFile('所选/其他.csv', 10))).toBe(false);
  });
});

describe('mergeOutcomes（多批结果合并）', () => {
  const mkOutcome = (createInserted: string[], filePaths: string[]): BatchImportOutcome => ({
    create: { total: 1, inserted: createInserted, skipped: [], failed: [], warnings: [] },
    files: {
      total: filePaths.length,
      succeeded: filePaths.map((p) => ({ path: p, filename: p, entry: 'E' })),
      skipped: [], failed: [],
    },
  });

  it('create 只取第一批（后续批的幂等跳过不算新增）', () => {
    const merged = mergeOutcomes([mkOutcome(['A'], ['f1']), mkOutcome([], ['f2'])]);
    expect(merged!.create!.inserted).toEqual(['A']);
  });

  it('files 三段跨批拼接', () => {
    const merged = mergeOutcomes([mkOutcome([], ['f1', 'f2']), mkOutcome([], ['f3'])]);
    expect(merged!.files.total).toBe(3);
    expect(merged!.files.succeeded.map((x) => x.path)).toEqual(['f1', 'f2', 'f3']);
  });

  it('单批直接返回原对象', () => {
    const one = mkOutcome(['A'], ['f1']);
    expect(mergeOutcomes([one])).toBe(one);
  });

  it('空数组 → null', () => {
    expect(mergeOutcomes([])).toBeNull();
  });
});

describe('humanBytes', () => {
  it('阶梯与边界', () => {
    expect(humanBytes(0)).toBe('0 B');
    expect(humanBytes(-1)).toBe('0 B');
    expect(humanBytes(512)).toBe('512 B');
    expect(humanBytes(2048)).toBe('2 KB');
    expect(humanBytes(1536)).toBe('1.5 KB');
    expect(humanBytes(40 * 1024 * 1024)).toBe('40 MB');
  });
});
