import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CustomizationsService, type StagedUpload } from './customizations.service';
import { contentDispositionValue, DocStorageService } from './doc-storage.service';

const actor = { id: 9, username: 'czhang', role: 'customizer' } as never;
const ledgerActor = { id: 2, username: 'padmin', role: 'user' } as never;

/** 内存 fake：条目 {id,project_id,created_by} + docs 行 + 审计。路由键取自服务实际 SQL 原文。
 *  ⚠️ $N 占位符从 1 起、params 下标从 0 起——每条路由的参数序逐处标注。 */
interface FakeEntry { id: number; project_id: number; created_by: number | null }
interface FakeDoc { id: number; customization_id: number; filename: string; storage_key: string; size_bytes: number; content_type: string | null; sha256: string; uploaded_by: number; created_at: Date }

function makeDs(opts: { entries?: FakeEntry[]; docs?: FakeDoc[]; disabled?: boolean; knowUsers?: boolean; snapshotMissKeys?: string[] } = {}) {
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
    if (sql.includes('FROM customizations c JOIN projects p') && sql.includes('c.created_by = $2')) {
      // docDeleteEntry 闸门（无行锁版，与上传 FOR UPDATE 版仅差尾部锁子句——FOR UPDATE 已在上面的路由先行消费）：
      // $1=cid(params[0])、$2=actor.id(params[1])
      return entries.filter((e) => e.id === params[0] && e.created_by === params[1])
        .map((e) => ({ id: e.id, project_id: e.project_id, disabled_at: opts.disabled ? new Date() : null }));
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
      // $1=docId(params[0])、$2=cid(params[1])。
      // TypeORM 0.3.31 postgres driver 对 DELETE 的 query 返回 [rows, rowCount] 元组
      //（PostgresQueryRunner.js raw.command==='DELETE' 分支；INSERT/SELECT 直返行数组）——
      // 钉死真实形状：旧 fake 直返行数组，掩盖了 docDelete 按行数组消费元组的缺陷#2
      //（元组下 rows[0]=内层行数组恒 truthy → 零行不 404、字段全 undefined、absOf(undefined) 同步抛）。
      const i = docs.findIndex((d) => d.id === params[0] && d.customization_id === params[1]);
      const hit = i < 0 ? null : docs.splice(i, 1)[0];
      const rows = hit
        ? [{ filename: hit.filename, size_bytes: hit.size_bytes, storage_key: hit.storage_key }]
        : [];
      return [rows, rows.length];
    }
    if (sql.includes('FROM customization_docs WHERE storage_key = ANY($1)')) {
      // N1 删前重查：$1=受害者键数组(params[0])——回命中（=库行已提交）的子集，供 sweep 剔除
      const wanted = new Set(params[0] as string[]);
      return docs.filter((d) => wanted.has(d.storage_key)).map((d) => ({ storage_key: d.storage_key }));
    }
    if (sql.includes('SELECT storage_key FROM customization_docs')) {
      // sweepOrphanDocs 全量键快照（无参）；snapshotMissKeys 模拟「快照后才提交的行」（终审 N1 用例）
      const miss = new Set(opts.snapshotMissKeys ?? []);
      return docs.filter((d) => !miss.has(d.storage_key)).map((d) => ({ storage_key: d.storage_key }));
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

/** 造一个已落 staging 的合法上传体（docx = zip 容器魔数）；mimetype 可覆写（终审 N4 用例） */
function stageDocx(name = '定制需求文档.docx', size = 100, mimetype = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'): StagedUpload {
  mkdirSync(join(root, '.staging'), { recursive: true });
  const p = join(root, '.staging', randomUUID());
  writeFileSync(p, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(size, 0x41)]));
  return { path: p, originalname: name, mimetype, size: size + 4 };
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

describe('docList / docDownload / docDelete（design §4/§5）', () => {
  it('docList：join users 取 uploadedByName；size_bytes Number 归一', async () => {
    const d = makeDs({ knowUsers: true, docs: [{ id: 7, customization_id: 42, filename: '需求.pdf', storage_key: 'customizations/3/42/x.pdf',
      size_bytes: 2048, content_type: 'application/pdf', sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date('2026-10-27T08:00:00Z') }] });
    const svc = new CustomizationsService(d as never, storage);
    const list = await svc.docListLedger(3, 42);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 7, filename: '需求.pdf', sizeBytes: 2048, uploadedByName: 'u9' });
    expect(typeof list[0].createdAt).toBe('string');
  });
  it('docList 边界：跨项目 cid → 404 同形；录入面他人条目 → 404 同形', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    await expect(svc.docListLedger(999, 42)).rejects.toMatchObject({ message: '定制条目不存在' });
    const other = makeDs({ entries: [{ id: 43, project_id: 3, created_by: 8 }] });
    await expect(new CustomizationsService(other as never, storage).docListEntry(43, actor))
      .rejects.toMatchObject({ message: '定制条目不存在' });
  });
  it('docDownload：正常返回流与元数据；库行在而盘缺 → 410 中文', async () => {
    const d = makeDs({ docs: [{ id: 7, customization_id: 42, filename: '需求.pdf', storage_key: 'customizations/3/42/gone.pdf',
      size_bytes: 10, content_type: 'application/pdf', sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date() }] });
    const svc = new CustomizationsService(d as never, storage);
    await expect(svc.docDownloadLedger(3, 42, 7)).rejects.toMatchObject({ status: 410, message: '文件已不在服务器上（可能已被清理），请联系管理员核对' });
    const ok = makeDs({ docs: [{ id: 8, customization_id: 42, filename: '需求.pdf', storage_key: 'customizations/3/42/ok.pdf',
      size_bytes: 10, content_type: null, sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date() }] });
    mkdirSync(join(root, 'customizations/3/42'), { recursive: true });
    writeFileSync(join(root, 'customizations/3/42/ok.pdf'), Buffer.from('%PDF-1.4xxxxx'));
    const dl = await new CustomizationsService(ok as never, storage).docDownloadLedger(3, 42, 8);
    expect(dl.filename).toBe('需求.pdf');
    expect(dl.contentType).toBeNull();
    expect(dl.sizeBytes).toBe(13);   // '%PDF-1.4xxxxx' 实测 13 字节（brief 原文写 14 系笔误）
  });
  it('docDelete：事务删行+审计（含 bytes/filename/via）→ 提交后 unlink 物理文件', async () => {
    const d = makeDs({ docs: [{ id: 7, customization_id: 42, filename: '需求.pdf', storage_key: 'customizations/3/42/x.pdf',
      size_bytes: 2048, content_type: null, sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date() }] });
    mkdirSync(join(root, 'customizations/3/42'), { recursive: true });
    const abs = join(root, 'customizations/3/42/x.pdf');
    writeFileSync(abs, Buffer.from('%PDF-1.4'));
    await new CustomizationsService(d as never, storage).docDeleteLedger(3, 42, 7, ledgerActor);
    expect(d.docs).toHaveLength(0);
    expect(d.audits[0].detail).toMatchObject({ action: 'doc-delete', filename: '需求.pdf', bytes: 2048 });
    expect(Object.keys(d.audits[0].detail as object).sort()).toEqual(['action', 'actor', 'bytes', 'filename']);
    expect(exists(abs)).toBe(false);
  });
  it('docDelete best-effort：物理删除失败不误报（响应仍正确，清扫兜底——spec ④）', async () => {
    const d = makeDs({ docs: [{ id: 7, customization_id: 42, filename: 'x.txt', storage_key: 'customizations/3/42/y.txt',
      size_bytes: 5, content_type: null, sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date() }] });
    class FailDiscard extends DocStorageService { async discard(): Promise<void> { throw new Error('EACCES 模拟'); } }
    const svc = new CustomizationsService(d as never, new FailDiscard(root) as DocStorageService);
    await expect(svc.docDeleteLedger(3, 42, 7, ledgerActor)).resolves.toBeUndefined();
    expect(d.docs).toHaveLength(0);   // 库行已删、审计已写——物理残留由清扫回收
  });
  it('docDelete 404：无行 →「文档不存在」；录入面他人条目 →「定制条目不存在」', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    await expect(svc.docDeleteLedger(3, 42, 999, ledgerActor)).rejects.toMatchObject({ message: '文档不存在' });
    const other = makeDs({ entries: [{ id: 43, project_id: 3, created_by: 8 }] });
    await expect(new CustomizationsService(other as never, storage).docDeleteEntry(43, actor, 1))
      .rejects.toMatchObject({ message: '定制条目不存在' });
  });
  it('contentDispositionValue：RFC 5987，ASCII 段兜底', () => {
    expect(contentDispositionValue('定制需求文档.doc'))
      .toBe(`attachment; filename="download"; filename*=UTF-8''${encodeURIComponent('定制需求文档.doc')}`);
  });
});

describe('sweepOrphanDocs（design §7：全量 storage_key → sweep；不写审计）', () => {
  it('库行键保护盘上文件、孤儿删、行在盘丢不动库、零审计', async () => {
    // 清掉早前用例在共用 root 下的残留（sweep 扫整棵 customizations/ 子树）
    rmSync(join(root, 'customizations'), { recursive: true, force: true });
    const docs = [
      { id: 7, customization_id: 42, filename: 'keep.pdf', storage_key: 'customizations/3/42/keep.pdf',
        size_bytes: 1, content_type: null, sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date() },
      { id: 8, customization_id: 42, filename: 'ghost.pdf', storage_key: 'customizations/3/42/ghost.pdf',
        size_bytes: 1, content_type: null, sha256: 'b'.repeat(64), uploaded_by: 9, created_at: new Date() },   // 行在盘丢
    ];
    const d = makeDs({ docs });
    mkdirSync(join(root, 'customizations/3/42'), { recursive: true });
    writeFileSync(join(root, 'customizations/3/42/keep.pdf'), 'x');
    writeFileSync(join(root, 'customizations/3/42/orphan.pdf'), 'x');
    const report = await new CustomizationsService(d as never, storage).sweepOrphanDocs();
    expect(exists(join(root, 'customizations/3/42/keep.pdf'))).toBe(true);    // 行有盘留
    expect(exists(join(root, 'customizations/3/42/orphan.pdf'))).toBe(false); // 盘无行删
    expect(report.deletedFiles).toBe(1);
    expect(report.running).toBe(false);
    expect(d.docs).toHaveLength(2);        // 绝不动库：行在盘丢的 ghost 行原样保留（下载 410 暴露，镜像规则）
    expect(d.audits).toHaveLength(0);      // 清扫不写审计（design §7：回报即结果）
  });
  it('TOCTOU 闭竞态（终审 N1）：快照不含某键、删前重查含 → 并发提交的活文件保留', async () => {
    // 清掉早前用例在共用 root 下的残留（sweep 扫整棵 customizations/ 子树）
    rmSync(join(root, 'customizations'), { recursive: true, force: true });
    const raceKey = 'customizations/3/42/race.pdf';
    const d = makeDs({
      docs: [{ id: 9, customization_id: 42, filename: 'race.pdf', storage_key: raceKey,
        size_bytes: 1, content_type: null, sha256: 'c'.repeat(64), uploaded_by: 9, created_at: new Date() }],
      snapshotMissKeys: [raceKey],   // 模拟：全量快照 SELECT 时该行尚未提交（事务在 SELECT 后、walk 前落定）
    });
    mkdirSync(join(root, 'customizations/3/42'), { recursive: true });
    writeFileSync(join(root, 'customizations/3/42/race.pdf'), 'x');     // rename 已落盘（不变量：后于事务提交）
    writeFileSync(join(root, 'customizations/3/42/orphan.pdf'), 'x');
    const report = await new CustomizationsService(d as never, storage).sweepOrphanDocs();
    expect(exists(join(root, 'customizations/3/42/race.pdf'))).toBe(true);    // 删前重查命中 → 从受害者剔除
    expect(exists(join(root, 'customizations/3/42/orphan.pdf'))).toBe(false); // 真孤儿照删
    expect(report.scannedFiles).toBe(2);   // race.pdf 计入 scanned（walk 已见）
    expect(report.deletedFiles).toBe(1);   // 但不计 deleted（被重查剔除——SweepReport 语义，终审 N1）
  });
});

describe('边界矩阵补全（tasks 3.3）', () => {
  it('大小写后缀 .PDF → 落键小写 .pdf 且魔数按 pdf 校验', async () => {
    const d = makeDs();
    mkdirSync(join(root, '.staging'), { recursive: true });
    const p = join(root, '.staging', randomUUID());
    writeFileSync(p, Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(20, 0x41)]));
    const view = await new CustomizationsService(d as never, storage)
      .docUploadLedger(3, 42, { path: p, originalname: '报告.PDF', mimetype: 'application/pdf', size: 25 }, ledgerActor);
    expect(view.filename).toBe('报告.PDF');                       // 展示名保留原大小写（sanitize 不动大小写）
    expect(d.docs[0].storage_key).toMatch(/\.pdf$/);              // 键后缀小写化：extOf 统一小写后进白名单/魔数表/键拼装
  });
  it('台账面跨项目 cid → 404 同形「定制条目不存在」+ 零写', async () => {
    const d = makeDs();
    const staged = stageDocx();
    await expect(new CustomizationsService(d as never, storage).docUploadLedger(999, 42, staged, ledgerActor))
      .rejects.toMatchObject({ message: '定制条目不存在' });
    expect(exists(staged.path)).toBe(false);    // catch-all 回收（service 面语义；与 multer 自回收的区分见 doc-upload-http.spec）
    expect(d.docs).toHaveLength(0);
    expect(d.audits).toHaveLength(0);
  });
  it('白名单外后缀（service 纵深）：400 中文 + 零插库；precheck 拒绝即时回收（终审 N2 收口）', async () => {
    const d = makeDs();
    mkdirSync(join(root, '.staging'), { recursive: true });
    const p = join(root, '.staging', randomUUID());
    writeFileSync(p, Buffer.from('MZ exe payload'));
    await expect(new CustomizationsService(d as never, storage)
      .docUploadLedger(3, 42, { path: p, originalname: 'tool.exe', mimetype: 'x', size: 13 }, ledgerActor))
      .rejects.toMatchObject({ message: '不支持的文件类型，仅允许办公文档与常用归档格式' });
    expect(d.docs).toHaveLength(0);
    expect(d.audits).toHaveLength(0);
    // 终审 N2：precheckUpload 已移入 catch-all try，拒绝分支同样走 discard 即时回收（staging 零残留）。
    // 翻转 Task 9 钉定的旧断言（exists→true + 手工 rmSync 清残留）——HTTP 面同后缀仍由 fileFilter 落盘前拦。
    expect(exists(p)).toBe(false);
  });
  it('超长 mimetype 截 128 落库（终审 N4）：不再 22001/500，content_type ≤128 字节', async () => {
    const d = makeDs();
    const longMt = `application/vnd.custom; padding=${'x'.repeat(200)}`;   // 200+ 字节的构造型 Content-Type
    const view = await new CustomizationsService(d as never, storage)
      .docUploadLedger(3, 42, stageDocx('a.docx', 100, longMt), ledgerActor);
    expect(d.docs).toHaveLength(1);                       // 正常落库（不撞 VARCHAR(128) 22001）
    expect(Buffer.byteLength(d.docs[0].content_type as string)).toBeLessThanOrEqual(128);
    expect(Buffer.byteLength(d.docs[0].content_type as string)).toBe(128);  // 纯 ASCII 截到整 128
    expect(view.contentType).toBe(d.docs[0].content_type);                    // 回显与落库同值
  });
  it('空文件 → 400「不能上传空文件」；>50MB → 400「单个文件不能超过 50MB」（precheck 纵深）', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    await expect(svc.docUploadLedger(3, 42, { path: '/nonexistent-ok', originalname: 'a.txt', mimetype: 't', size: 0 }, ledgerActor))
      .rejects.toMatchObject({ message: '不能上传空文件' });
    await expect(svc.docUploadLedger(3, 42, { path: '/nonexistent-ok', originalname: 'a.txt', mimetype: 't', size: 50 * 1024 * 1024 + 1 }, ledgerActor))
      .rejects.toMatchObject({ message: '单个文件不能超过 50MB' });
    expect(d.queries).toHaveLength(0);   // 两类拒绝都发生在任何 DB 交互之前（path 无需真实存在——precheck 不触盘）
  });
  it('同名文件两个条目各自上传：键位互不覆盖（同号多变体隔离，spec ①）', async () => {
    const d = makeDs({ entries: [{ id: 42, project_id: 3, created_by: null }, { id: 43, project_id: 3, created_by: null }] });
    const svc = new CustomizationsService(d as never, storage);
    await svc.docUploadLedger(3, 42, stageDocx('定制需求文档.docx'), ledgerActor);
    await svc.docUploadLedger(3, 43, stageDocx('定制需求文档.docx'), ledgerActor);
    expect(d.docs).toHaveLength(2);
    expect(d.docs[0].storage_key).not.toBe(d.docs[1].storage_key);   // 键含 cid 段：customizations/3/<cid>/<uuid>.docx
    expect(d.docs.map((x) => x.storage_key).every((k) => exists(storage.absOf(k)))).toBe(true);
  });
  it('录入面删除审计带 via:entry；台账面删除无 via 键（白名单严格相等已在 Task 5 钉）', async () => {
    const d = makeDs({ docs: [{ id: 7, customization_id: 42, filename: 'x.txt', storage_key: 'customizations/3/42/e.txt',
      size_bytes: 3, content_type: null, sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date() }] });
    await new CustomizationsService(d as never, storage).docDeleteEntry(42, actor, 7);   // entry 面 mock 参序：(cid, actor, docId)
    expect(d.audits[0].detail).toMatchObject({ via: 'entry' });
    expect(Object.keys(d.audits[0].detail as object).sort()).toEqual(['action', 'actor', 'bytes', 'filename', 'via']);
  });
});
