import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CustomizationsService } from './customizations.service';
import { DocStorageService } from './doc-storage.service';

const actor = { id: 2, username: 'padmin', role: 'user' } as never;

interface FakeEntry {
  id: number; project_id: number; custom_id: string; models: string[]; custom_date: string;
  summary: string | null; category: string | null; customer: string | null; status: string;
  release_confirm_by: string | null; release_publish_by: string | null; release_firmware: string | null;
  release_date: string | null; doc_links: Array<{ ref: string; note: string | null }>;
  created_at: Date; updated_at: Date;
  /** SELECT_ENTRY 投影列（真库由 LEFT JOIN coalesce 产出；fake 直接挂在行上供 list/loadViews 断言） */
  docs_count?: number;
}
interface FakeRev { id: number; customization_id: number; project_id: number; revision: number }

/** 内存 fake：路由键取自服务实际 SQL 原文（SELECT_ENTRY/SELECT_REVS/断言/写库/审计全部覆盖）。 */
function makeDs(opts: { commits?: number[]; disabled?: boolean; forceUnique?: boolean } = {}) {
  const entries: FakeEntry[] = [];
  const revs: FakeRev[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const statements: string[] = [];
  const queries: Array<{ sql: string; params: unknown[] }> = [];   // customization-entry：断言 INSERT 参数序（created_by）用
  let nextEntryId = 1;
  let nextRevId = 1;
  const exec = async (sql: string, params: unknown[] = []): Promise<unknown> => {
    statements.push(sql);
    queries.push({ sql, params });
    if (sql.includes('INSERT INTO sync_events')) {
      audits.push({ project_id: params[0], kind: params[1], status: params[2], detail: JSON.parse(String(params[3])) });
      return;
    }
    if (sql.includes('SELECT id, disabled_at FROM projects')) {
      return [{ id: params[0], disabled_at: opts.disabled ? new Date() : null }];
    }
    if (sql.includes('SELECT id FROM projects')) return [{ id: params[0] }];
    if (sql.startsWith('SELECT c.id, c.custom_id')) {
      let rows = entries.filter((e) => e.project_id === params[0]);
      if (sql.includes('AND c.custom_id=$2')) {
        rows = rows.filter(
          (e) => e.custom_id === params[1] && JSON.stringify(e.models) === JSON.stringify(params[2]) && e.custom_date === params[3],
        );
      }
      if (sql.includes('AND c.id=$2')) rows = rows.filter((e) => e.id === params[1]);
      if (sql.includes('ORDER BY c.id')) rows = [...rows].sort((a, b) => a.id - b.id);
      return rows;
    }
    if (sql.startsWith('SELECT r.id, r.customization_id')) {
      let rows = revs.filter((r) => r.project_id === params[0]);
      if (sql.includes('r.customization_id=$2')) rows = rows.filter((r) => r.customization_id === params[1]);
      rows = [...rows].sort((a, b) => a.revision - b.revision);
      return rows.map((r) => {
        const synced = (opts.commits ?? []).includes(r.revision);
        return {
          id: r.id,
          customization_id: r.customization_id,
          revision: r.revision,
          commit_author: synced ? 'zhang' : null,
          commit_date: synced ? new Date('2026-10-01T00:00:00Z') : null,
          commit_message: synced ? '[FF1] 测试提交' : null,
        };
      });
    }
    if (sql.includes('SELECT custom_id, models, to_char')) {
      return entries
        .filter((e) => e.project_id === params[0])
        .map((e) => ({ custom_id: e.custom_id, models: e.models, custom_date: e.custom_date }));
    }
    if (sql.includes('SELECT 1 FROM customizations WHERE project_id')) {
      const [pid, cid, models, date, excl] = params as [number, string, string[], string, number | undefined];
      const hit = entries.find(
        (e) =>
          e.project_id === pid &&
          e.custom_id === cid &&
          JSON.stringify(e.models) === JSON.stringify(models) &&
          e.custom_date === date &&
          (excl === undefined || e.id !== excl),
      );
      return hit ? [{}] : [];
    }
    if (sql.startsWith('INSERT INTO customizations')) {
      if (opts.forceUnique) {
        const e = new Error('unique');
        (e as { code?: string }).code = '23505';
        throw e;
      }
      const entry: FakeEntry = {
        id: nextEntryId++,
        project_id: params[0] as number,
        custom_id: params[1] as string,
        models: params[2] as string[],
        custom_date: params[3] as string,
        summary: params[4] as string | null,
        category: params[5] as string | null,
        customer: params[6] as string | null,
        status: params[7] as string,
        release_confirm_by: params[8] as string | null,
        release_publish_by: params[9] as string | null,
        release_firmware: params[10] as string | null,
        release_date: params[11] as string | null,
        doc_links: JSON.parse(String(params[12])),
        created_at: new Date(),
        updated_at: new Date(),
      };
      entries.push(entry);
      return [{ id: entry.id }];
    }
    if (sql.startsWith('UPDATE customizations')) {
      const e = entries.find((x) => x.id === params[12] && x.project_id === params[13]);
      if (e) {
        // SQL 占位符 $1..$14 → params[0..13]（0 起）
        e.custom_id = params[0] as string;
        e.models = params[1] as string[];
        e.custom_date = params[2] as string;
        e.summary = params[3] as string | null;
        e.category = params[4] as string | null;
        e.customer = params[5] as string | null;
        e.status = params[6] as string;
        e.release_confirm_by = params[7] as string | null;
        e.release_publish_by = params[8] as string | null;
        e.release_firmware = params[9] as string | null;
        e.release_date = params[10] as string | null;
        e.doc_links = JSON.parse(String(params[11]));
        e.updated_at = new Date();
      }
      return;
    }
    if (sql.startsWith('DELETE FROM customizations')) {
      const i = entries.findIndex((e) => e.id === params[0] && e.project_id === params[1]);
      let n = 0;
      if (i >= 0) {
        const [gone] = entries.splice(i, 1);
        for (let j = revs.length - 1; j >= 0; j--) if (revs[j].customization_id === gone.id) revs.splice(j, 1);
        n = 1;
      }
      // TypeORM 0.3.31 对 DELETE 的 raw 返回 [rows, rowCount] 元组（无 RETURNING 则 rows=[]；服务不消费，仅钉形状）
      return [[], n];
    }
    if (sql.includes('SELECT count(*)::int AS n FROM customization_revisions')) {
      return [{ n: revs.filter((r) => r.customization_id === params[0]).length }];
    }
    if (sql.startsWith('INSERT INTO customization_revisions')) {
      // 模拟 ux_customization_revisions_custom_rev 唯一约束
      if (
        opts.forceUnique ||
        revs.some((r) => r.customization_id === params[0] && r.revision === params[2])
      ) {
        const e = new Error('unique');
        (e as { code?: string }).code = '23505';
        throw e;
      }
      revs.push({ id: nextRevId++, customization_id: params[0] as number, project_id: params[1] as number, revision: params[2] as number });
      return;
    }
    if (sql.startsWith('DELETE FROM customization_revisions')) {
      // TypeORM 0.3.31 postgres driver 对 DELETE 的 query 返回 [rows, rowCount] 元组
      //（PostgresQueryRunner.js raw.command==='DELETE' 分支；INSERT/SELECT 直返行数组）——
      // 钉死真实形状：旧 fake 直返行数组，掩盖了服务按行数组消费元组的缺陷#2
      const i = revs.findIndex((r) => r.customization_id === params[0] && r.revision === params[1]);
      if (i < 0) return [[], 0];
      const [gone] = revs.splice(i, 1);
      return [[{ id: gone.id }], 1];
    }
    if (sql.includes('SELECT 1 FROM commits WHERE project_id')) {
      return (opts.commits ?? []).includes(params[1] as number) ? [{}] : [];
    }
    if (sql.includes('SELECT revision FROM commits WHERE project_id')) {
      return ((opts.commits ?? []) as number[]).filter((r) => (params[1] as number[]).includes(r)).map((r) => ({ revision: r }));
    }
    throw new Error(`fake 未路由的 SQL：${sql.slice(0, 80)}`);
  };
  return {
    entries, revs, audits, statements, queries,
    query: exec,
    transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>): Promise<T> => fn({ query: exec }),
  } as never;
}

// ⚠️ mkdtempSync 放 beforeAll（describe.skipIf 收集期执行坑）
let storageRoot: string;
beforeAll(() => { storageRoot = mkdtempSync(join(tmpdir(), 'kb-cust-spec-')); });
afterAll(() => rmSync(storageRoot, { recursive: true, force: true }));
const makeSvc = (d: ReturnType<typeof makeDs>) => new CustomizationsService(d as never, new DocStorageService(storageRoot));

const basePayload = {
  customId: 'FF625350002868BB',
  models: ['V200'],
  customDate: '2022-03-29',
};

describe('CustomizationsService.create', () => {
  it('写库 + 审计 kind=customization，detail 键严格等于白名单', async () => {
    const d = makeDs();
    const v = await makeSvc(d).create(1, { ...basePayload, summary: '河南协议' }, actor);
    expect(d.entries).toHaveLength(1);
    expect(d.entries[0]).toMatchObject({ project_id: 1, custom_id: 'FF625350002868BB', models: ['V200'], custom_date: '2022-03-29', status: 'in_progress' });
    expect(d.audits).toHaveLength(1);
    expect(d.audits[0]).toMatchObject({ project_id: 1, kind: 'customization', status: 'ok' });
    expect(Object.keys(d.audits[0].detail as object).sort()).toEqual(['action', 'actor', 'customDate', 'customId', 'models']);
    expect(JSON.stringify(d.audits[0].detail)).not.toMatch(/password|token|cred/i);
    expect(v.customId).toBe('FF625350002868BB');
  });

  it('三元组重复 → 409 且零审计', async () => {
    const d = makeDs();
    const svc = makeSvc(d);
    await svc.create(1, basePayload, actor);
    await expect(svc.create(1, basePayload, actor)).rejects.toBeInstanceOf(ConflictException);
    expect(d.entries).toHaveLength(1);
    expect(d.audits).toHaveLength(1);
  });

  it('并发撞 unique（23505）→ 409', async () => {
    const d = makeDs({ forceUnique: true });
    await expect(makeSvc(d).create(1, basePayload, actor)).rejects.toBeInstanceOf(ConflictException);
    expect(d.audits).toHaveLength(0);
  });

  it('必填与格式校验 → 400 中文', async () => {
    const d = makeDs();
    const svc = makeSvc(d);
    await expect(svc.create(1, { ...basePayload, customId: '   ' }, actor)).rejects.toMatchObject({ message: expect.stringContaining('定制号不能为空') });
    await expect(svc.create(1, { ...basePayload, models: [] }, actor)).rejects.toMatchObject({ message: expect.stringContaining('型号不能为空') });
    await expect(svc.create(1, { ...basePayload, customDate: '2022/13/99' }, actor)).rejects.toMatchObject({ message: expect.stringContaining('不是有效日期') });
    await expect(svc.create(1, { ...basePayload, status: '乱写' }, actor)).rejects.toMatchObject({ message: expect.stringContaining('进行中 / 已发布 / 已关闭') });
    await expect(svc.create(1, { ...basePayload, status: '__proto__' }, actor)).rejects.toBeInstanceOf(BadRequestException);
    expect(d.entries).toHaveLength(0);
  });

  it('models 归一：空白/重复项 trim 去重后排序落库；同号不同型号不冲突', async () => {
    const d = makeDs();
    const svc = makeSvc(d);
    const v = await svc.create(1, { ...basePayload, models: [' V9 ', 'V8', 'V9', ''] }, actor);
    expect(v.models).toEqual(['V8', 'V9']);
    const v2 = await svc.create(1, { ...basePayload, models: ['V8'] }, actor);
    expect(v2.models).toEqual(['V8']);
    expect(d.entries).toHaveLength(2);
  });

  it('已停用项目 → 409「项目已停用」', async () => {
    const d = makeDs({ disabled: true });
    await expect(makeSvc(d).create(1, basePayload, actor)).rejects.toMatchObject({ message: expect.stringContaining('项目已停用') });
  });
});

describe('CustomizationsService.createAs / via（customization-entry）', () => {
  const base = { customId: 'C-1', models: ['V8'], customDate: '2024-03-09' };

  it('createAs：INSERT 带 created_by=actor.id，审计 detail 带 via:entry', async () => {
    const d = makeDs();
    await makeSvc(d).createAs(1, base, actor);
    const insert = d.queries.find((q) => q.sql.startsWith('INSERT INTO customizations'));
    expect(insert?.params[13]).toBe(2);   // $14 = created_by（actor.id=2）
    expect(d.audits[0].detail).toMatchObject({ action: 'create', via: 'entry' });
  });

  it('create（项目侧）：created_by 保持 NULL 且审计 detail 无 via 键', async () => {
    const d = makeDs();
    await makeSvc(d).create(1, base, actor);
    const insert = d.queries.find((q) => q.sql.startsWith('INSERT INTO customizations'));
    expect(insert?.params[13]).toBeNull();
    expect(JSON.stringify(d.audits[0].detail)).not.toContain('"via"');
  });

  it('update 带 via：审计 detail 带 via:entry；不带则无 via 键', async () => {
    const d = makeDs();
    const svc = makeSvc(d);
    await svc.create(1, base, actor);
    await svc.update(1, d.entries[0].id, { ...base, summary: '改' }, actor, 'entry');
    const updAudit = d.audits[d.audits.length - 1].detail as Record<string, unknown>;
    expect(updAudit).toMatchObject({ action: 'update', via: 'entry' });
    await svc.update(1, d.entries[0].id, { ...base, summary: '再改' }, actor);
    const updAudit2 = d.audits[d.audits.length - 1].detail as Record<string, unknown>;
    expect(JSON.stringify(updAudit2)).not.toContain('"via"');
  });
});

describe('CustomizationsService.update/remove', () => {
  async function seeded() {
    const d = makeDs();
    const svc = makeSvc(d);
    await svc.create(1, { ...basePayload, summary: '旧摘要', customer: '河南电力' }, actor);
    return { d, svc };
  }

  it('行级 diff 只含变化字段；UPDATE 显式带 updated_at=now()', async () => {
    const { d, svc } = await seeded();
    await svc.update(1, d.entries[0].id, { ...basePayload, summary: '新摘要', customer: '河南电力' }, actor);
    const detail = d.audits[d.audits.length - 1].detail as { changed: Array<{ field: string }> };
    expect(detail.changed.map((c) => c.field)).toEqual(['summary']);
    const updateSql = d.statements.filter((s) => s.startsWith('UPDATE customizations'));
    expect(updateSql).toHaveLength(1);
    expect(updateSql[0]).toContain('updated_at=now()');
    expect(d.entries[0].summary).toBe('新摘要');
  });

  it('条目不存在 → 404；改三元组撞已有条目 → 409', async () => {
    const { d, svc } = await seeded();
    await expect(svc.update(1, 999, basePayload, actor)).rejects.toBeInstanceOf(NotFoundException);
    await svc.create(1, { ...basePayload, models: ['V8'] }, actor);
    // 把第一条改成与第二条相同的三元组 → 409
    await expect(svc.update(1, d.entries[0].id, { ...basePayload, models: ['V8'] }, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('删除：级联删修订关联 + 审计带 revisions 计数', async () => {
    const d = makeDs({ commits: [4050, 4051] });
    const svc = makeSvc(d);
    const v = await svc.create(1, basePayload, actor);
    await svc.addRevision(1, v.id, 4050, actor);
    await svc.addRevision(1, v.id, 4051, actor);
    expect(d.revs).toHaveLength(2);
    await svc.remove(1, v.id, actor);
    expect(d.entries).toHaveLength(0);
    expect(d.revs).toHaveLength(0);
    const del = d.audits[d.audits.length - 1].detail as { action: string; revisions: number };
    expect(del.action).toBe('delete');
    expect(del.revisions).toBe(2);
  });
});

describe('CustomizationsService 修订关联', () => {
  it('未同步修订 → 400 零写入零审计', async () => {
    const d = makeDs({ commits: [4050] });
    const svc = makeSvc(d);
    const v = await svc.create(1, basePayload, actor);
    await expect(svc.addRevision(1, v.id, 9999, actor)).rejects.toMatchObject({ message: expect.stringContaining('尚未同步') });
    expect(d.revs).toHaveLength(0);
    expect(d.audits).toHaveLength(1); // 仅 create 的审计
  });

  it('已同步 → 插入 + 审计 revision-add；重复关联 → 409', async () => {
    const d = makeDs({ commits: [4050] });
    const svc = makeSvc(d);
    const v = await svc.create(1, basePayload, actor);
    const after = await svc.addRevision(1, v.id, 4050, actor);
    expect(after.revisions).toHaveLength(1);
    expect(after.revisions[0]).toMatchObject({ revision: 4050, commit: { author: 'zhang', message: '[FF1] 测试提交' } });
    expect((d.audits[d.audits.length - 1].detail as { action: string }).action).toBe('revision-add');
    await expect(svc.addRevision(1, v.id, 4050, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('超出每条目 100 上限 → 400', async () => {
    const commits = Array.from({ length: 101 }, (_, i) => 4000 + i);
    const d = makeDs({ commits });
    const svc = makeSvc(d);
    const v = await svc.create(1, basePayload, actor);
    for (let i = 0; i < 100; i++) await svc.addRevision(1, v.id, commits[i], actor);
    await expect(svc.addRevision(1, v.id, commits[100], actor)).rejects.toMatchObject({ message: expect.stringContaining('最多关联 100') });
  });

  it('删除不存在的关联 → 404（fake 按真实形状回 [rows, rowCount] 元组，零行时 rows[0]=[] 恒 truthy——缺陷#2 回归）', async () => {
    const d = makeDs({ commits: [4050] });
    const svc = makeSvc(d);
    const v = await svc.create(1, basePayload, actor);
    await expect(svc.removeRevision(1, v.id, 4050, actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(d.audits).toHaveLength(1); // 仅 create：零行命中绝不写 revision-remove 审计
  });

  it('删除已存在的关联：解包元组取 RETURNING 行，删除 + 审计 revision-remove', async () => {
    const d = makeDs({ commits: [4050] });
    const svc = makeSvc(d);
    const v = await svc.create(1, basePayload, actor);
    await svc.addRevision(1, v.id, 4050, actor);
    const after = await svc.removeRevision(1, v.id, 4050, actor);
    expect(d.revs).toHaveLength(0);
    expect(after.revisions).toHaveLength(0);
    expect(d.audits[d.audits.length - 1].detail).toMatchObject({ action: 'revision-remove', revision: 4050 });
  });
});

describe('CustomizationsService.importRows', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    line: 2,
    customId: 'FF625350002868BB',
    models: ['V200'],
    customDate: '2022-03-29',
    category: '', customer: '', summary: '', status: '',
    releaseConfirmBy: '', releasePublishBy: '', releaseFirmware: '', releaseDate: '',
    revisions: [],
    ...over,
  });

  it('只新增跳过：新行插入保持顺序、已存在 skip、绝不 UPDATE', async () => {
    const d = makeDs();
    const svc = makeSvc(d);
    await svc.create(1, basePayload, actor); // 库内已有同三元组
    const r = await svc.importRows(
      1,
      [row(), row({ customId: 'FF625350007686EB', models: ['F9164-V200'] }), row({ customId: 'FF625350002868BB', models: ['V8'] })],
      actor,
    );
    expect(r.inserted).toEqual(['FF625350007686EB｜F9164-V200｜2022-03-29', 'FF625350002868BB｜V8｜2022-03-29']);
    expect(r.skipped).toEqual([{ entry: 'FF625350002868BB｜V200｜2022-03-29', reason: 'exists' }]);
    expect(r.failed).toEqual([]);
    // 「绝不改动现有数据」：整个导入过程没有发出任何 UPDATE
    expect(d.statements.some((s) => s.startsWith('UPDATE customizations'))).toBe(false);
    expect(d.entries).toHaveLength(3);
  });

  it('文件内重复三元组 → duplicate-in-file，第一条为准', async () => {
    const d = makeDs();
    const r = await makeSvc(d).importRows(1, [row({ summary: '第一份' }), row({ summary: '第二份' })], actor);
    expect(r.inserted).toHaveLength(1);
    expect(r.skipped).toEqual([{ entry: 'FF625350002868BB｜V200｜2022-03-29', reason: 'duplicate-in-file' }]);
    expect(d.entries[0].summary).toBe('第一份');
  });

  it('必填缺失 → 行失败含行号与中文原因，不阻塞其余行', async () => {
    const d = makeDs();
    const r = await makeSvc(d).importRows(
      1,
      [
        row({ line: 3, customId: '' }),
        row({ line: 4, customDate: 'not-a-date' }),
        row({ line: 5, customId: 'FF625350007686EB' }),
      ],
      actor,
    );
    expect(r.failed).toHaveLength(2);
    expect(r.failed[0]).toMatchObject({ line: 3, customId: null, reason: expect.stringContaining('定制号不能为空') });
    expect(r.failed[1]).toMatchObject({ line: 4, reason: expect.stringContaining('YYYY-MM-DD') });
    expect(r.inserted).toHaveLength(1);
    expect(d.entries).toHaveLength(1);
  });

  it('原型链键（__proto__/toString）不击穿状态映射 → 行失败而非 500（评审 Important#1 回归）', async () => {
    const d = makeDs();
    const r = await makeSvc(d).importRows(
      1,
      [row({ customId: 'P1', status: '__proto__' }), row({ customId: 'P2', status: 'toString' }), row({ customId: 'P3' })],
      actor,
    );
    expect(r.failed).toHaveLength(2);
    expect(r.failed.map((f) => f.reason)).toEqual([
      expect.stringContaining('进行中 / 已发布 / 已关闭'),
      expect.stringContaining('进行中 / 已发布 / 已关闭'),
    ]);
    expect(r.inserted).toHaveLength(1);   // 其余行不受污染行影响
  });

  it('状态词映射：中文词/enum 值收，未知词行失败', async () => {
    const d = makeDs();
    const r = await makeSvc(d).importRows(
      1,
      [row({ customId: 'A1', status: '已发布' }), row({ customId: 'A2', status: 'closed' }), row({ customId: 'A3', status: '暂停' })],
      actor,
    );
    expect(d.entries.map((e) => e.status)).toEqual(['released', 'closed']);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].reason).toContain('进行中 / 已发布 / 已关闭');
  });

  it('修订未同步 → 条目照建 + warnings；已同步的照挂', async () => {
    const d = makeDs({ commits: [4050] });
    const r = await makeSvc(d).importRows(1, [row({ revisions: ['4050', 'r4051', '9999'] })], actor);
    expect(r.inserted).toHaveLength(1);
    expect(r.failed).toEqual([]);
    expect(r.warnings.map((w) => w.reason)).toEqual(
      expect.arrayContaining([expect.stringContaining('r4051 尚未同步'), expect.stringContaining('r9999 尚未同步')]),
    );
    expect(d.revs.map((x) => x.revision)).toEqual([4050]);
  });

  it('非法修订号 → 行失败', async () => {
    const d = makeDs();
    const r = await makeSvc(d).importRows(1, [row({ revisions: ['abc'] })], actor);
    expect(r.failed[0].reason).toContain('非法修订号');
    expect(d.entries).toHaveLength(0);
  });

  it('导入审计：counts 汇总 + failed 明细有界', async () => {
    const d = makeDs();
    await makeSvc(d).importRows(1, [row(), row({ customId: '' })], actor);
    const detail = d.audits[d.audits.length - 1].detail as Record<string, unknown>;
    expect(detail).toMatchObject({ action: 'import', total: 2, insertedCount: 1, skippedCount: 0, failedCount: 1 });
    expect(detail.failed).toEqual([{ line: 2, reason: expect.stringContaining('定制号不能为空') }]);
  });

  it('日期容忍 YYYY/M/D 并归一', async () => {
    const d = makeDs();
    await makeSvc(d).importRows(1, [row({ customDate: '2022/3/9' })], actor);
    expect(d.entries[0].custom_date).toBe('2022-03-09');
  });

  it('文档关联列：合法项目相对路径与 URL 落 docLinks；穿越/绝对路径/反斜杠行失败（范围扩展）', async () => {
    const d = makeDs();
    const r = await makeSvc(d).importRows(
      1,
      [
        row({ customId: 'D1', docLinks: ['doc/定制/FF1-fg100-20261023/定制需求文档.doc', 'https://a.b/c'] }),
        row({ customId: 'D2', docLinks: ['../etc/passwd'] }),
        row({ customId: 'D3', docLinks: ['/trunk/文档/定制文档/x.doc'] }),
        row({ customId: 'D4', docLinks: ['a\\b.doc'] }),
      ],
      actor,
    );
    expect(r.inserted).toHaveLength(1);
    expect(d.entries[0].doc_links).toEqual([
      { ref: 'doc/定制/FF1-fg100-20261023/定制需求文档.doc', note: null },
      { ref: 'https://a.b/c', note: null },
    ]);
    expect(r.failed.map((f) => f.reason.join?.('') ?? f.reason)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('项目相对路径'),
        expect.stringContaining('不要以 / 开头'),
        expect.stringContaining('/ 分隔'),
      ]),
    );
  });

  it('表单路径穿越拒绝（create 路径共用同一校验）', async () => {
    const d = makeDs();
    await expect(
      makeSvc(d).create(1, { ...basePayload, docLinks: [{ ref: '../x', note: null }] }, actor),
    ).rejects.toMatchObject({ message: expect.stringContaining('不得含 .. 空段') });
  });

  it('已停用项目 → 409（BadRequestException 族之外的写闸）', async () => {
    const d = makeDs({ disabled: true });
    await expect(makeSvc(d).importRows(1, [row()], actor)).rejects.toMatchObject({ message: expect.stringContaining('项目已停用') });
  });
});

describe('CustomizationsService.list 装配', () => {
  it('修订按条目聚合，未同步的 commit 为 null（前端灰标不可点）', async () => {
    const d = makeDs({ commits: [4050] });
    const svc = makeSvc(d);
    const a = await svc.create(1, basePayload, actor);
    await svc.addRevision(1, a.id, 4050, actor);
    const list = await svc.list(1);
    expect(list).toHaveLength(1);
    expect(list[0].revisions).toHaveLength(1);
    expect(list[0].revisions[0].commit).toMatchObject({ author: 'zhang' });
    // 直接塞一条未同步修订（绕过校验）验证 LEFT JOIN 语义
    (d.revs as FakeRev[]).push({ id: 999, customization_id: a.id, project_id: 1, revision: 8888 });
    const list2 = await svc.list(1);
    expect(list2[0].revisions.find((r) => r.revision === 8888)?.commit).toBeNull();
  });

  it('docsCount 投影：SELECT_ENTRY 行带 docs_count → docFiles 直传；缺省 → 0（装配层 ?? 兜底）', async () => {
    const d = makeDs();
    const svc = makeSvc(d);
    await svc.create(1, basePayload, actor);
    (d.entries[0] as FakeEntry).docs_count = 2;   // fake 行携带投影列（真库由 LEFT JOIN coalesce 产出）
    expect((await svc.list(1))[0].docFiles).toBe(2);
    (d.entries[0] as FakeEntry).docs_count = undefined;
    expect((await svc.list(1))[0].docFiles).toBe(0);
  });
});
