import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CustomizationsService, type StagedUpload } from './customizations.service';
import { DocStorageService } from './doc-storage.service';

const actor = { id: 9, username: 'czhang', role: 'customizer' } as never;
const ledgerActor = { id: 2, username: 'padmin', role: 'user' } as never;

/** 内存 fake：条目 {id,project_id,created_by} + docs 行 + 审计。路由键取自服务实际 SQL 原文。
 *  ⚠️ $N 占位符从 1 起、params 下标从 0 起——每条路由的参数序逐处标注。 */
interface FakeEntry { id: number; project_id: number; created_by: number | null }
interface FakeDoc { id: number; customization_id: number; filename: string; storage_key: string; size_bytes: number; content_type: string | null; sha256: string; uploaded_by: number; created_at: Date }

function makeDs(opts: { entries?: FakeEntry[]; docs?: FakeDoc[]; disabled?: boolean; knowUsers?: boolean } = {}) {
  const entries = opts.entries ?? [{ id: 42, project_id: 3, created_by: 9 }];
  const docs = [...(opts.docs ?? [])];
  const audits: Array<Record<string, unknown>> = [];
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let nextDocId = 1;
  const exec = async (sql: string, params: unknown[] = []): Promise<unknown> => {
    queries.push({ sql, params });
    if (sql.includes('INSERT INTO sync_events')) {
      // writeAudit：$1=project_id(params[0])、$2=kind(1)、$3=status(2)、$4=detail(3)
      audits.push({ project_id: params[0], kind: params[1], status: params[2], detail: JSON.parse(String(params[3])) });
      return;
    }
    if (sql.includes('FOR UPDATE OF c') && sql.includes('c.created_by = $2')) {
      // 录入面闸门：$1=cid(params[0])、$2=actor.id(params[1])
      return entries.filter((e) => e.id === params[0] && e.created_by === params[1])
        .map((e) => ({ id: e.id, project_id: e.project_id, disabled_at: opts.disabled ? new Date() : null }));
    }
    if (sql.includes('FOR UPDATE OF c')) {
      // 台账面闸门：$1=cid(params[0])、$2=projectId(params[1])
      return entries.filter((e) => e.id === params[0] && e.project_id === params[1])
        .map((e) => ({ id: e.id, disabled_at: opts.disabled ? new Date() : null }));
    }
    if (sql.includes('SELECT count(*)::int AS n FROM customization_docs')) {
      return [{ n: docs.filter((d) => d.customization_id === params[0]).length }];   // $1=cid(params[0])
    }
    if (sql.startsWith('INSERT INTO customization_docs')) {
      // INSERT 参数序：$1=cid(0)、$2=filename(1)、$3=storage_key(2)、$4=size_bytes(3)、$5=content_type(4)、$6=sha256(5)、$7=uploaded_by(6)
      const row: FakeDoc = { id: nextDocId++, customization_id: params[0] as number, filename: params[1] as string,
        storage_key: params[2] as string, size_bytes: params[3] as number, content_type: params[4] as string | null,
        sha256: params[5] as string, uploaded_by: params[6] as number, created_at: new Date() };
      docs.push(row);
      return [{ id: row.id, created_at: row.created_at }];
    }
    if (sql.startsWith('DELETE FROM customization_docs')) {
      // $1=docId(params[0])、$2=cid(params[1])
      const i = docs.findIndex((d) => d.id === params[0] && d.customization_id === params[1]);
      return i < 0 ? [] : [docs.splice(i, 1)[0]].map((d) => ({ filename: d.filename, size_bytes: d.size_bytes, storage_key: d.storage_key }));
    }
    if (sql.includes('FROM customization_docs d LEFT JOIN users')) {
      // 列表：$1=cid(params[0])；uploaded_by_name 由 knowUsers 决定命中与否
      return docs.filter((d) => d.customization_id === params[0])
        .map((d) => ({ id: d.id, filename: d.filename, size_bytes: d.size_bytes, content_type: d.content_type,
          uploaded_by_name: opts.knowUsers ? `u${d.uploaded_by}` : null, created_at: d.created_at }));
    }
    if (sql.includes('FROM customization_docs WHERE id = $1 AND customization_id = $2')) {
      // 下载单行：$1=docId(params[0])、$2=cid(params[1])
      return docs.filter((d) => d.id === params[0] && d.customization_id === params[1]);
    }
    if (sql.includes('SELECT id FROM customizations WHERE id = $1 AND created_by = $2')) {
      // 录入面读闸（列表/下载/删除前置）：$1=cid(params[0])、$2=actor.id(params[1])
      return entries.filter((e) => e.id === params[0] && e.created_by === params[1]).map((e) => ({ id: e.id }));
    }
    if (sql.startsWith('SELECT c.id, c.custom_id')) {
      // requireEntry/SELECT_ENTRY 族：$1=projectId(params[0])、$2=cid(params[1])（WHERE 变体由原文 includes 区分）
      let rows = entries.filter((e) => e.project_id === params[0]);
      if (sql.includes('AND c.id=$2')) rows = rows.filter((e) => e.id === params[1]);
      return rows.map((e) => ({ id: e.id, custom_id: 'FF1', models: ['V200'], custom_date: '2026-01-01', summary: null, category: null,
        customer: null, status: 'in_progress', release_confirm_by: null, release_publish_by: null, release_firmware: null,
        release_date: null, doc_links: [], created_at: new Date(), updated_at: new Date(), docs_count: docs.filter((d) => d.customization_id === e.id).length }));
    }
    if (sql.includes('SELECT id, disabled_at FROM projects')) return [{ id: params[0], disabled_at: opts.disabled ? new Date() : null }];
    if (sql.includes('SELECT id FROM projects')) return [{ id: params[0] }];
    throw new Error(`fake 未路由的 SQL：${sql.slice(0, 60)}`);
  };
  return { docs, audits, queries, query: exec,
    transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>): Promise<T> => fn({ query: exec }) } as never;
}

// ⚠️ mkdtempSync 放 beforeAll（describe.skipIf 收集期执行坑）
let root: string;
let storage: DocStorageService;
beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'kb-docs-svc-')); storage = new DocStorageService(root); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** 造一个已落 staging 的合法上传体（docx = zip 容器魔数） */
function stageDocx(name = '定制需求文档.docx', size = 100): StagedUpload {
  mkdirSync(join(root, '.staging'), { recursive: true });
  const p = join(root, '.staging', randomUUID());
  writeFileSync(p, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(size, 0x41)]));
  return { path: p, originalname: name, mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: size + 4 };
}
// vitest 是 ESM（swc es6）：无 require——existsSync 顶层导入（brief 的 require 写法等价替换）
const exists = (p: string) => existsSync(p);

describe('docUploadLedger（design §2 顺序：魔数→事务{FOR UPDATE/闸/count/insert/审计}→rename）', () => {
  it('成功：行落库、文件落最终键、审计 detail 键严格等于白名单（无 via）', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    const staged = stageDocx();
    const view = await svc.docUploadLedger(3, 42, staged, ledgerActor);
    expect(view.filename).toBe('定制需求文档.docx');
    expect(view.uploadedByName).toBe('padmin');
    expect(d.docs).toHaveLength(1);
    expect(d.docs[0].storage_key).toMatch(/^customizations\/3\/42\/[0-9a-f-]+\.docx$/);   // 路径段全服务端生成
    expect(exists(staged.path)).toBe(false);            // staging 已 rename 走
    expect(exists(storage.absOf(d.docs[0].storage_key))).toBe(true);
    expect(Object.keys(d.audits[0].detail as object).sort()).toEqual(['action', 'actor', 'bytes', 'filename', 'sha256']);
    expect(d.audits[0].detail).toMatchObject({ action: 'doc-upload', filename: '定制需求文档.docx', bytes: 104,
      sha256: (d.docs[0].sha256 as string).slice(0, 8) });
  });
  it('魔数不符：400 + staging 回收 + 零插库零审计', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    mkdirSync(join(root, '.staging'), { recursive: true });
    const p = join(root, '.staging', randomUUID());
    writeFileSync(p, Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(50, 0x41)]));   // OLE2 冒充 docx
    await expect(svc.docUploadLedger(3, 42, { path: p, originalname: 'fake.docx', mimetype: 'x', size: 54 }, ledgerActor))
      .rejects.toMatchObject({ message: '文件内容与扩展名不符' });
    expect(exists(p)).toBe(false);
    expect(d.docs).toHaveLength(0);
    expect(d.audits).toHaveLength(0);
  });
  it('FOR UPDATE 闸门 SQL 路由（串行化锚点，design §2.1）', async () => {
    const d = makeDs();
    await new CustomizationsService(d as never, storage).docUploadLedger(3, 42, stageDocx(), ledgerActor);
    expect(d.queries.some((q) => q.sql.includes('FOR UPDATE OF c') && q.params[0] === 42 && q.params[1] === 3)).toBe(true);
  });
  it('停用 409：事务内闸门拒绝 + staging 回收', async () => {
    const d = makeDs({ disabled: true });
    const svc = new CustomizationsService(d as never, storage);
    const staged = stageDocx();
    await expect(svc.docUploadLedger(3, 42, staged, ledgerActor))
      .rejects.toMatchObject({ message: '项目已停用，无法维护定制台账；请先恢复' });
    expect(exists(staged.path)).toBe(false);
    expect(d.docs).toHaveLength(0);
  });
  it('count 已满 20：400 + staging 回收', async () => {
    const docs = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, customization_id: 42, filename: `a${i}.txt`,
      storage_key: `customizations/3/42/k${i}.txt`, size_bytes: 1, content_type: null, sha256: '0'.repeat(64), uploaded_by: 9, created_at: new Date() }));
    const d = makeDs({ docs });
    const svc = new CustomizationsService(d as never, storage);
    const staged = stageDocx();
    await expect(svc.docUploadLedger(3, 42, staged, ledgerActor)).rejects.toMatchObject({ message: '每条定制最多上传 20 个文档' });
    expect(exists(staged.path)).toBe(false);
    expect(d.docs).toHaveLength(20);
  });
});

describe('docUploadEntry（录入员面）', () => {
  it('成功：审计带 via:entry；他人条目 404 同形且零写', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    await svc.docUploadEntry(42, stageDocx(), actor);
    expect(Object.keys(d.audits[0].detail as object).sort()).toEqual(['action', 'actor', 'bytes', 'filename', 'sha256', 'via']);
    expect(d.audits[0].detail).toMatchObject({ via: 'entry' });
    const other = makeDs({ entries: [{ id: 43, project_id: 3, created_by: 8 }] });
    const svc2 = new CustomizationsService(other as never, storage);
    const staged = stageDocx();
    await expect(svc2.docUploadEntry(43, staged, actor)).rejects.toMatchObject({ message: '定制条目不存在' });
    expect(exists(staged.path)).toBe(false);
    expect(other.docs).toHaveLength(0);
  });
});
