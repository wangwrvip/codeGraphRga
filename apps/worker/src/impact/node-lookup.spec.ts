import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, describe, expect, it } from 'vitest';
import { SqliteNodeLookup } from './node-lookup';

// node:sqlite 在 vite 下被 'sqlite' 包误解析（同 apps/api/src/search/fts.spec.ts），夹具经 createRequire 加载
const { DatabaseSync } = createRequire(__filename)('node:' + 'sqlite') as {
  DatabaseSync: new (p: string) => { exec(s: string): void; close(): void };
};

const dir = mkdtempSync(join(tmpdir(), 'kb-node-lookup-'));
const dbPath = join(dir, 'codegraph.db');

/** 真实 nodes 表的列集合（2026-09-18 实测 FGV100 索引库） */
const DDL = `CREATE TABLE nodes (
  id INTEGER PRIMARY KEY, kind TEXT, name TEXT, qualified_name TEXT, file_path TEXT, language TEXT,
  start_line INTEGER, end_line INTEGER, start_column INTEGER, end_column INTEGER, docstring TEXT,
  signature TEXT, visibility TEXT, is_exported INTEGER, is_async INTEGER, is_static INTEGER,
  is_abstract INTEGER, decorators TEXT, type_parameters TEXT, return_type TEXT, updated_at TEXT);`;

const insert = (rows: Array<Record<string, unknown>>): void => {
  const db = new DatabaseSync(dbPath);
  const values = rows
    .map(
      (r) =>
        `('${r.kind}','${r.name}','${r.qualified_name}','${r.file_path}',${r.start_line},${r.end_line})`,
    )
    .join(',');
  db.exec(
    `INSERT INTO nodes (kind,name,qualified_name,file_path,start_line,end_line) VALUES ${values};`,
  );
  db.close();
};

describe('SqliteNodeLookup：只读打开 codegraph 索引库，按文件+行区间取符号', () => {
  it('库文件不存在 → 抛错（由 compute 捕获转 unavailable），不静默返回空数组', () => {
    expect(() => new SqliteNodeLookup(join(dir, 'missing.db'))).toThrow();
  });

  it('inRange 排除 kind=\'file\'：整文件节点(1-846)不得吞掉行区间查询', async () => {
    const db = new DatabaseSync(dbPath);
    db.exec(DDL);
    db.close();
    insert([
      { kind: 'file', name: 'StorePicMgr.c', qualified_name: 'libStore/StorePicMgr.c', file_path: 'libStore/StorePicMgr.c', start_line: 1, end_line: 846 },
      { kind: 'function', name: 'picStore_DISK', qualified_name: 'picStore_DISK', file_path: 'libStore/StorePicMgr.c', start_line: 513, end_line: 577 },
      { kind: 'function', name: 'other', qualified_name: 'other', file_path: 'libStore/StorePicMgr.c', start_line: 900, end_line: 950 },
    ]);
    const lookup = new SqliteNodeLookup(dbPath);
    try {
      const rows = await lookup.inRange('libStore/StorePicMgr.c', 515, 520);
      expect(rows.map((r) => r.name)).toEqual(['picStore_DISK']);
      expect(rows[0]).toMatchObject({ kind: 'function', file_path: 'libStore/StorePicMgr.c', start_line: 513, end_line: 577 });

      // 区间完全不命中 → []
      expect(await lookup.inRange('libStore/StorePicMgr.c', 600, 700)).toEqual([]);
      // 另一文件不误命中
      expect(await lookup.inRange('libStore/Other.c', 515, 520)).toEqual([]);
    } finally {
      lookup.close();
    }
  });

  it('allInFile：只回符号（排除 kind=\'file\'）且 LIMIT 200', async () => {
    // 205 个符号 → 期望恰好 200（单文件过大时防一次取回整个文件）
    insert(
      Array.from({ length: 205 }, (_, i) => ({
        kind: 'function',
        name: `f${i}`,
        qualified_name: `f${i}`,
        file_path: 'libStore/Big.c',
        start_line: i + 1,
        end_line: i + 1,
      })),
    );
    // 同时给 Big.c 一个整文件节点：它不得出现在结果里
    insert([{ kind: 'file', name: 'Big.c', qualified_name: 'libStore/Big.c', file_path: 'libStore/Big.c', start_line: 1, end_line: 205 }]);

    const lookup = new SqliteNodeLookup(dbPath);
    try {
      const rows = await lookup.allInFile('libStore/Big.c');
      expect(rows).toHaveLength(200);
      expect(rows.every((r) => r.kind !== 'file')).toBe(true);
      expect(rows.every((r) => r.file_path === 'libStore/Big.c')).toBe(true);
      // 文件级降级用：StorePicMgr.c 的全部符号（不含整文件节点）
      expect((await lookup.allInFile('libStore/StorePicMgr.c')).map((r) => r.name)).toEqual(['picStore_DISK', 'other']);
    } finally {
      lookup.close();
    }
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});
