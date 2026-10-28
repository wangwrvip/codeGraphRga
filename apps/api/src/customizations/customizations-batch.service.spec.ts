import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CustomizationsService, type BatchFolderItem, type StagedUpload } from './customizations.service';
import { DocStorageService } from './doc-storage.service';

const actor = { id: 2, username: 'padmin', role: 'user' } as never;

/** 最小 fake：只覆盖 importFolder 走到的 SQL。
 *  ⚠️ $N 从 1 起、params 下标从 0 起——每条路由逐处标注（本仓已知静默错列故障模式）。 */
interface FakeEntry { id: number; custom_id: string; models: string[]; custom_date: string; project_id: number; created_by: number | null }
interface FakeDoc { id: number; customization_id: number; filename: string; storage_key: string; size_bytes: number; content_type: string | null; sha256: string; uploaded_by: number; created_at: Date }

function makeDs(opts: { entries?: FakeEntry[]; docs?: FakeDoc[] } = {}) {
  const entries = [...(opts.entries ?? [])];
  const docs = [...(opts.docs ?? [])];
  const audits: Array<Record<string, unknown>> = [];
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let nextEntryId = 100;
  let nextDocId = 1;

  const exec = async (sql: string, params: unknown[] = []): Promise<unknown> => {
    queries.push({ sql, params });

    // ---- 审计 ----
    if (sql.includes('INSERT INTO sync_events')) {
      // $1=project_id(0)、$2=kind(1)、$3=status(2)、$4=detail(3)
      audits.push({ project_id: params[0], kind: params[1], status: params[2], detail: JSON.parse(String(params[3])) });
      return undefined;
    }

    // ---- 项目闸（assertWritable：SELECT id FROM projects WHERE id=$1 AND disabled_at IS NULL）----
    if (sql.includes('FROM projects') && sql.includes('disabled_at')) return [{ id: params[0] }];
    if (sql.includes('FROM projects')) return [{ id: params[0] }];

    // ---- importRows 用到的：已有三元组 ----
    if (sql.includes('SELECT custom_id, models, to_char(custom_date')) {
      // 无参（WHERE project_id=$1 → params[0]=projectId）
      return entries.filter((e) => e.project_id === params[0])
        .map((e) => ({ custom_id: e.custom_id, models: e.models, custom_date: e.custom_date }));
    }
    // ---- importFolder 用到的：三元组 → cid 索引（带 id 列）----
    if (sql.includes('SELECT id, custom_id, models, to_char(custom_date')) {
      return entries.filter((e) => e.project_id === params[0])
        .map((e) => ({ id: e.id, custom_id: e.custom_id, models: e.models, custom_date: e.custom_date }));
    }
    // ---- 重名判定 ----
    if (sql.includes('SELECT 1 FROM customization_docs WHERE customization_id = $1 AND filename = $2')) {
      // $1=cid(0)、$2=filename(1)
      return docs.some((d) => d.customization_id === params[0] && d.filename === params[1]) ? [{ ok: 1 }] : [];
    }
    // ---- 修订同步校验（importRows 内部，仅在 rows 带 revisions 时触发）----
    if (sql.includes('SELECT revision FROM commits')) return [];

    // ---- 插入条目 ----
    if (sql.startsWith('INSERT INTO customizations ')) {
      // $1=projectId(0)、$2=custom_id(1)、$3=models(2)、$4=custom_date(3)
      const row: FakeEntry = { id: nextEntryId++, project_id: params[0] as number, custom_id: params[1] as string,
        models: params[2] as string[], custom_date: params[3] as string, created_by: null };
      entries.push(row);
      return [{ id: row.id }];
    }

    // ---- 上传：闸门 / count / insert ----
    if (sql.includes('FOR UPDATE OF c')) {
      // $1=cid(0)、$2=projectId(1)
      return entries.filter((e) => e.id === params[0] && e.project_id === params[1]).map((e) => ({ id: e.id, disabled_at: null }));
    }
    if (sql.includes('SELECT count(*)::int AS n FROM customization_docs')) {
      return [{ n: docs.filter((d) => d.customization_id === params[0]).length }];   // $1=cid(0)
    }
    if (sql.startsWith('INSERT INTO customization_docs')) {
      // $1=cid(0)、$2=filename(1)、$3=storage_key(2)、$4=size(3)、$5=content_type(4)、$6=sha256(5)、$7=uploaded_by(6)
      const row: FakeDoc = { id: nextDocId++, customization_id: params[0] as number, filename: params[1] as string,
        storage_key: params[2] as string, size_bytes: params[3] as number, content_type: params[4] as string | null,
        sha256: params[5] as string, uploaded_by: params[6] as number, created_at: new Date() };
      docs.push(row);
      return [{ id: row.id, created_at: row.created_at }];
    }

    throw new Error(`fake 未路由的 SQL：${sql.slice(0, 70)}`);
  };

  return {
    entries, docs, audits, queries, query: exec,
    transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>): Promise<T> => fn({ query: exec }),
  } as never;
}

// ⚠️ mkdtempSync 放 beforeAll（vitest describe.skipIf 收集期执行坑）
let root: string;
let storage: DocStorageService;
beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'kb-batch-')); storage = new DocStorageService(root); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** 造一个已落 staging 的上传体；ext 决定魔数（docx=PK 头，pdf=%PDF-） */
function stage(name: string, ext: 'docx' | 'pdf' | 'exe' = 'docx', size = 100): StagedUpload {
  mkdirSync(join(root, '.staging'), { recursive: true });
  const p = join(root, '.staging', randomUUID());
  const magic = ext === 'pdf' ? [0x25, 0x50, 0x44, 0x46, 0x2d] : [0x50, 0x4b, 0x03, 0x04];
  writeFileSync(p, Buffer.concat([Buffer.from(magic), Buffer.alloc(size, 0x41)]));
  return { path: p, originalname: name, mimetype: 'application/octet-stream', size: size + magic.length };
}

const exists = (p: string) => existsSync(p);
const ent = (id: number, custom_id: string, models: string[], date: string): FakeEntry =>
  ({ id, custom_id, models, custom_date: date, project_id: 3, created_by: null });

describe('importFolder（brief：总量闸 → 路径闸 → 建档 → 挂文件）', () => {
  it('完整成功：先建档再挂文件，两条目各 1 个上传件', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    const items: BatchFolderItem[] = [
      { path: 'NVR/backlog.csv', staged: stage('backlog.csv', 'docx'), csvRows: [
        { line: 2, customId: 'FF001', models: ['M1'], customDate: '2026-07-03' },
        { line: 3, customId: 'FF002', models: ['M2'], customDate: '2026-07-04' },
      ] },
      { path: 'NVR/FF001/M1/20260703/需求.docx', staged: stage('需求.docx') },
      { path: 'NVR/FF002/M2/2026-07-04/附件/方案.pdf', staged: stage('方案.pdf', 'pdf') },
    ];
    const out = await svc.importFolder(3, items, actor);
    expect(out.create?.inserted).toHaveLength(2);
    expect(out.create?.failed).toHaveLength(0);
    expect(out.files.total).toBe(2);
    expect(out.files.succeeded).toHaveLength(2);
    expect(d.docs).toHaveLength(2);
    // 日期两种写法都归一命中
    expect(out.files.succeeded.map((f) => f.entry)).toEqual(['FF001｜M1｜2026-07-03', 'FF002｜M2｜2026-07-04']);
  });

  it('总量超限：整批拒绝，零写入', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    const items: BatchFolderItem[] = [{ path: 'NVR/backlog.csv', staged: stage('backlog.csv'), csvRows: [] }];
    for (let i = 0; i < 500; i++) items.push({ path: `NVR/FF/M/20260703/f${i}.docx`, staged: stage(`f${i}.docx`) });
    await expect(svc.importFolder(3, items, actor)).rejects.toMatchObject({ message: expect.stringContaining('最多导入 500 个文件') });
    expect(d.docs).toHaveLength(0);
    expect(d.audits).toHaveLength(0);
  });

  it('缺根 backlog.csv：整批拒绝', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    await expect(svc.importFolder(3, [{ path: 'NVR/FF/M/20260703/a.docx', staged: stage('a.docx') }], actor))
      .rejects.toMatchObject({ message: '未找到根目录 backlog.csv' });
    expect(d.docs).toHaveLength(0);
  });

  it('路径穿越：../ 与绝对路径都整批拒绝', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    // 相对形态的恶意路径带文件夹前缀发（真实形态）；绝对路径本来就不可能有前缀，原样发
    for (const bad of ['NVR/../evil.docx', 'NVR/a//b.docx', '/etc/passwd', 'C:\\win\\a.docx']) {
      await expect(svc.importFolder(3, [
        { path: 'NVR/backlog.csv', staged: stage('backlog.csv'), csvRows: [] },
        { path: bad, staged: stage('x.docx') },
      ], actor)).rejects.toMatchObject({ message: expect.stringContaining('导入路径不合法') });
    }
    expect(d.docs).toHaveLength(0);
  });

  it('条目不存在 / 目录层级不足 / 类型不符：逐项失败且不阻塞其余', async () => {
    const d = makeDs({ entries: [ent(42, 'FF001', ['M1'], '2026-07-03')] });
    const svc = new CustomizationsService(d as never, storage);
    const exePath = stage('bad.exe', 'exe');
    const out = await svc.importFolder(3, [
      { path: 'NVR/backlog.csv', staged: stage('backlog.csv'), csvRows: [] },
      { path: 'NVR/FF001/M1/20260703/ok.docx', staged: stage('ok.docx') },          // 命中
      { path: 'NVR/FF999/M9/20260703/no.docx', staged: stage('no.docx') },          // 条目不存在
      { path: 'NVR/FF001/onlytwo.docx', staged: stage('onlytwo.docx') },            // 层级不足
      { path: 'NVR/FF001/M1/20260703/bad.exe', staged: exePath },                   // 类型不符（fileFilter 已拦，service 纵深再拒）
    ], actor);
    expect(out.files.succeeded).toHaveLength(1);
    expect(out.files.failed).toHaveLength(3);
    expect(out.files.failed.map((f) => f.path).sort()).toEqual([
      'NVR/FF001/M1/20260703/bad.exe', 'NVR/FF001/onlytwo.docx', 'NVR/FF999/M9/20260703/no.docx',
    ]);
    expect(out.files.failed.find((f) => f.path.includes('no.docx'))?.reason).toContain('定制条目不存在');
    // 失败项一律零残留（staging 已回收）
    expect(exists(exePath.path)).toBe(false);
  });

  it('重名跳过：同条目已有同名文件', async () => {
    const d = makeDs({
      entries: [ent(42, 'FF001', ['M1'], '2026-07-03')],
      docs: [{ id: 1, customization_id: 42, filename: '需求.docx', storage_key: 'customizations/3/42/x.docx',
        size_bytes: 10, content_type: null, sha256: 'a'.repeat(64), uploaded_by: 2, created_at: new Date() }],
    });
    const svc = new CustomizationsService(d as never, storage);
    const out = await svc.importFolder(3, [
      { path: 'NVR/backlog.csv', staged: stage('backlog.csv'), csvRows: [] },
      { path: 'NVR/FF001/M1/20260703/需求.docx', staged: stage('需求.docx') },
    ], actor);
    expect(out.files.succeeded).toHaveLength(0);
    expect(out.files.skipped).toHaveLength(1);
    expect(out.files.skipped[0].reason).toBe('同名文件已存在');
  });

  it('重复提交幂等：第二次建档全 exists、文件全重名跳过', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    const build = (): BatchFolderItem[] => [
      { path: 'NVR/backlog.csv', staged: stage('backlog.csv'), csvRows: [{ line: 2, customId: 'FF001', models: ['M1'], customDate: '2026-07-03' }] },
      { path: 'NVR/FF001/M1/20260703/需求.docx', staged: stage('需求.docx') },
    ];
    const first = await svc.importFolder(3, build(), actor);
    expect(first.create?.inserted).toHaveLength(1);
    expect(first.files.succeeded).toHaveLength(1);
    const second = await svc.importFolder(3, build(), actor);
    expect(second.create?.inserted).toHaveLength(0);
    expect(second.create?.skipped).toHaveLength(1);
    expect(second.files.succeeded).toHaveLength(0);
    expect(second.files.skipped).toHaveLength(1);
    expect(d.docs).toHaveLength(1);   // 无重复行
  });

  it('条目已存在但文件是新的：建档跳过，文件照挂', async () => {
    const d = makeDs({ entries: [ent(42, 'FF001', ['M1'], '2026-07-03')] });
    const svc = new CustomizationsService(d as never, storage);
    const out = await svc.importFolder(3, [
      { path: 'NVR/backlog.csv', staged: stage('backlog.csv'), csvRows: [{ line: 2, customId: 'FF001', models: ['M1'], customDate: '2026-07-03' }] },
      { path: 'NVR/FF001/M1/20260703/新文件.pdf', staged: stage('新文件.pdf', 'pdf') },
    ], actor);
    expect(out.create?.skipped).toHaveLength(1);
    expect(out.files.succeeded).toHaveLength(1);
    expect(d.docs).toHaveLength(1);
  });

  it('审计：import-folder 计数正确且失败明细有界', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    await svc.importFolder(3, [
      { path: 'NVR/backlog.csv', staged: stage('backlog.csv'), csvRows: [] },
      { path: 'NVR/FF/M/20260703/x.docx', staged: stage('x.docx') },
    ], actor);
    expect(d.audits[0].detail).toMatchObject({ action: 'import-folder', fileFailedCount: 1 });
  });
});
