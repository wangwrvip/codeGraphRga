import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
// node:sqlite 在 vite 下被误解析为 'sqlite' 包，测试夹具同样经 createRequire 加载
const { DatabaseSync } = createRequire(__filename)('node:' + 'sqlite') as { DatabaseSync: new (p: string) => { exec(s: string): void; close(): void } };
import { sanitizeFtsQuery, searchFullText, FtsUnavailableError } from './fts';

describe('sanitizeFtsQuery：用户输入包成 phrase，防 FTS5 语法注入', () => {
  it('双引号转义', () => {
    expect(sanitizeFtsQuery('移动窗口')).toBe('"移动窗口"');
    expect(sanitizeFtsQuery('a"b OR c')).toBe('"a""b OR c"');   // OR 不再生效
  });
});

describe('searchFullText：FTS5 只读查询（临时库夹具）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-fts-'));
  const dbPath = join(dir, 'idx.db');

  it('MATCH 命中 docstring 并 JOIN 出符号元信息', () => {
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE nodes(rowid INTEGER PRIMARY KEY, name TEXT, kind TEXT, file_path TEXT, start_line INTEGER);
      CREATE VIRTUAL TABLE nodes_fts USING fts5(name, docstring, signature);
      INSERT INTO nodes(rowid, name, kind, file_path, start_line) VALUES (1, 'mouseMoveEvent', 'method', 'NVR_UI/SoftKeyBoard.cpp', 925);
      INSERT INTO nodes_fts(rowid, name, docstring, signature) VALUES (1, 'mouseMoveEvent', '移动窗口，在此程序中设置为不可移动', '');`);
    db.close();
    const rows = searchFullText(dbPath, '移动窗口', 10);
    expect(rows).toEqual([{ name: 'mouseMoveEvent', kind: 'method', path: 'NVR_UI/SoftKeyBoard.cpp', line: 925 }]);
  });

  it('库打不开 → FtsUnavailableError', () => {
    expect(() => searchFullText(join(dir, 'missing.db'), 'x', 5)).toThrow(FtsUnavailableError);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});
