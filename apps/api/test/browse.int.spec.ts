import 'reflect-metadata';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('浏览 REST（集成）：夹具边界 + FGV100 真实只读', () => {
  let app: INestApplication;
  let ds: DataSource;
  let cookie: string;
  let fixturePid: number;
  let fgvPid: number;
  // 夹具临时目录在 beforeAll 内创建（实测 vitest 2.1.9 跳过套件的 describe 体仍会执行——
  // 放 describe 体会在 skipIf 跳过时留 /tmp 孤儿目录；beforeAll 跳过时不执行，才真正杜绝）。
  // afterAll 在 beforeAll 失败时仍会执行，故 rmSync 需判空。
  let fixtureRoot = '';
  let fixtureWd = '';

  beforeAll(async () => {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'kb-browse-'));
    fixtureWd = join(fixtureRoot, 'it-browse', 'it-browse-fixture');   // 与 workdirOf 的 products/<产品>/<项目> 拼接一致
    // 夹具工作副本：大文件(>1MB)、二进制(含 NUL)、文本、子目录、外指 symlink（指向真实存在的外部目录）
    mkdirSync(join(fixtureWd, 'sub'), { recursive: true });
    mkdirSync(join(fixtureRoot, 'outside'), { recursive: true });
    writeFileSync(join(fixtureRoot, 'outside', 'secret.txt'), 'x');
    writeFileSync(join(fixtureWd, 'hello.c'), 'int main(void) {\n    return 0;\n}\n');
    writeFileSync(join(fixtureWd, 'big.txt'), 'x'.repeat(1_048_577));
    writeFileSync(join(fixtureWd, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02]));
    symlinkSync(join(fixtureRoot, 'outside'), join(fixtureWd, 'evil-link'));
    // 指向 workdir 内**文件**的符号链接：realpath 收口会放行，但 readdir 会 ENOTDIR（应映射 404 而非 500）
    symlinkSync(join(fixtureWd, 'hello.c'), join(fixtureWd, 'link-to-file'));

    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 8).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('ba', $1, 'admin')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4)]);
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-browse', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-browse-fixture', 'x', 'https://svn.example/x', 'ready', 'ready' FROM products WHERE slug='it-browse'`);
    fixturePid = (await ds.query(`SELECT id FROM projects WHERE slug='it-browse-fixture'`))[0].id;

    // 最后提交索引的读侧种子：commits（作者/时间/日志）+ file_last_commits（项目相对路径 → revision）
    // + 一条 kind='svn' status='ok' 的同步事件（queryAsOf 只认这个组合）。
    // 注意 changed_files 不参与 /tree 的读路径（只读 file_last_commits join commits）。
    await ds.query(
      `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
       VALUES ($1, 1, 'alice', '2026-10-01T10:00:00Z', $2, $3),
              ($1, 2, 'bob',   '2026-10-02T10:00:00Z', 'dir change', $4)`,
      [fixturePid, 'first line\nsecond line', JSON.stringify(['/x/hello.c']), JSON.stringify(['/x/sub'])],
    );
    await ds.query(
      `INSERT INTO file_last_commits (project_id, path, revision)
       VALUES ($1, 'hello.c', 1), ($1, 'sub', 2), ($1, 'sub/nested.c', 2)`,
      [fixturePid],
    );
    await ds.query(
      `INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1, 'svn', 'ok', '{}')`,
      [fixturePid],
    );

    await ds.query(`INSERT INTO products (slug, name) VALUES ('surveillance', '监控') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'fgv100', 'FGV100', 'https://svn.example/fgv100', 'ready', 'ready' FROM products WHERE slug='surveillance'
      ON CONFLICT DO NOTHING`);
    fgvPid = (await ds.query(`SELECT p.id FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='surveillance' AND p.slug='fgv100'`))[0].id;
    // 测 FGV100 用例内动态设 KB_PRODUCTS_ROOT（workdirOf 实时读 env，无需重启 app）
    process.env.KB_PRODUCTS_ROOT = fixtureRoot;

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = await request(app.getHttpServer()).post('/auth/login').send({ username: 'ba', password: 'pw1' });
    cookie = login.headers['set-cookie'][0].split(';')[0];
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM projects WHERE slug IN ('it-browse-fixture','fgv100')`).catch(() => undefined);
    if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
    delete process.env.KB_PRODUCTS_ROOT;
    await app?.close();
    await ds?.destroy();
  });

  it('未登录 → 401', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/tree`)).status).toBe(401);
  });

  it('tree：根层只回直接子项，目录在前、隐藏目录(.svn/.codegraph)不出现', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${fixturePid}/tree`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.dirs).toEqual(['sub']);
    expect(r.body.files.map((f: { name: string }) => f.name)).toEqual(['big.txt', 'bin.dat', 'hello.c']);
    expect(r.body.files[0].size).toBe(1_048_577);
  });

  it('tree：返回 lastCommit / dirLastCommits / asOf，未版本化文件为 null', async () => {
    const r = await request(app.getHttpServer())
      .get(`/projects/${fixturePid}/tree`)
      .set('Cookie', cookie);

    expect(r.status).toBe(200);
    expect(r.body.dirs).toEqual(['sub']);
    expect(typeof r.body.dirs[0]).toBe('string');

    const byName = Object.fromEntries(
      (r.body.files as Array<{ name: string; lastCommit: unknown }>).map((f) => [f.name, f.lastCommit]),
    );
    expect(byName['hello.c']).toMatchObject({
      revision: 1,
      author: 'alice',
      date: '2026-10-01T10:00:00.000Z',
      message: 'first line\nsecond line',
    });
    expect(byName['big.txt']).toBeNull();
    expect(r.body.dirLastCommits.sub).toMatchObject({
      revision: 2,
      author: 'bob',
      date: '2026-10-02T10:00:00.000Z',
      message: 'dir change',
    });
    expect(typeof r.body.asOf).toBe('string');
    expect(Number.isNaN(Date.parse(r.body.asOf))).toBe(false);
  });

  it('file：文本返回 content/size/lineCount', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=hello.c`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ size: r.body.content.length, lineCount: 3 });
    expect(r.body.content).toContain('int main');
  });

  it('file：>1MB → 413；含 NUL → 415', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=big.txt`).set('Cookie', cookie)).status).toBe(413);
    const bin = await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=bin.dat`).set('Cookie', cookie);
    expect(bin.status).toBe(415);
  });

  it('防穿越：../ 与绝对路径 → 403；workdir 内 symlink 外指 → 403；不存在 → 404；path 缺省 → 400', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=../../.env`).set('Cookie', cookie)).status).toBe(403);
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=${encodeURIComponent('/etc/passwd')}`).set('Cookie', cookie)).status).toBe(403);
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=${encodeURIComponent('sub/../../..')}`).set('Cookie', cookie)).status).toBe(403);
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=${encodeURIComponent('evil-link')}`).set('Cookie', cookie)).status).toBe(403);
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file?path=nope.c`).set('Cookie', cookie)).status).toBe(404);
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/file`).set('Cookie', cookie)).status).toBe(400);
  });

  it('tree 也做 realpath 收口：symlink 外指 → 403（不列目录内容）；不存在 → 404；指向文件 → 404', async () => {
    // 回归：tree 曾只做词法 safeAbs、漏掉物理 realpath 收口，readdir 会跟随符号链接
    // 列出 workdir 之外的目录内容（本夹具的目标目录里就有 secret.txt）。
    const esc = await request(app.getHttpServer()).get(`/projects/${fixturePid}/tree?path=evil-link`).set('Cookie', cookie);
    expect(esc.status).toBe(403);
    expect(JSON.stringify(esc.body)).not.toContain('secret.txt');

    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/tree?path=nope`).set('Cookie', cookie)).status).toBe(404);
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/tree?path=${encodeURIComponent('../../..')}`).set('Cookie', cookie)).status).toBe(403);
    // 指向文件的 symlink：realpath 在 workdir 内故放行，readdir 报 ENOTDIR → 404（曾为 500）
    expect((await request(app.getHttpServer()).get(`/projects/${fixturePid}/tree?path=link-to-file`).set('Cookie', cookie)).status).toBe(404);
  });

  it('FGV100 真实只读：tree 根层含 libStore；file StorePicMgr.c lineCount≥513', async () => {
    process.env.KB_PRODUCTS_ROOT = join(__dirname, '../../../products');
    try {
      const t = await request(app.getHttpServer()).get(`/projects/${fgvPid}/tree`).set('Cookie', cookie);
      expect(t.status).toBe(200);
      expect(t.body.dirs).toContain('libStore');
      const f = await request(app.getHttpServer()).get(`/projects/${fgvPid}/file?path=libStore/StorePicMgr.c`).set('Cookie', cookie);
      expect(f.status).toBe(200);
      expect(f.body.lineCount).toBeGreaterThanOrEqual(513);
    } finally {
      process.env.KB_PRODUCTS_ROOT = fixtureRoot;
    }
  });
});
