import { createRequire } from 'node:module';

// node:sqlite 为实验内建：vitest(vite) 会把 'node:sqlite' 字面量误解析为 'sqlite' 包，
// 故经 createRequire 动态加载，且不在源码保留该字符串的字面类型引用。
// 最小类型面（与 node:sqlite.DatabaseSync 子集对齐）：
interface SqliteDb {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
  exec(sql: string): void;
  close(): void;
}
const nodeRequire = createRequire(__filename);
const DatabaseSync = nodeRequire('node:' + 'sqlite').DatabaseSync as new (
  path: string,
  opts?: { readOnly?: boolean },
) => SqliteDb;

/** 全文检索（design doc 第 2 节 mode=full）：直读项目自己的 .codegraph/codegraph.db（FTS5）。
 *  只读打开、每次开关连接（与"spawn 每查询、不进程内常驻"的取舍一致）；CLI 无全文命令，此为唯一路径。 */
export class FtsUnavailableError extends Error {}

export interface FtsRow { name: string; kind: string; path: string; line: number }

/** 用户输入包成 FTS5 phrase（内部双引号翻倍），查询词里的 AND/OR/NEAR 等操作符全部失效 */
export function sanitizeFtsQuery(q: string): string {
  return `"${q.replaceAll('"', '""')}"`;
}

export function searchFullText(dbPath: string, q: string, limit: number): FtsRow[] {
  let db: InstanceType<typeof DatabaseSync>;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (e) {
    throw new FtsUnavailableError(`项目索引库不可读：${String((e as Error).message).slice(0, 120)}`);
  }
  try {
    return db.prepare(
      `SELECT n.name, n.kind, n.file_path AS path, n.start_line AS line
       FROM nodes_fts f JOIN nodes n ON n.rowid = f.rowid
       WHERE nodes_fts MATCH ? ORDER BY rank LIMIT ?`,
    ).all(sanitizeFtsQuery(q), limit) as unknown as FtsRow[];
  } finally {
    db.close();
  }
}
