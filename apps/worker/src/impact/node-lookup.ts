import { createRequire } from 'node:module';

// node:sqlite 为实验内建：vitest(vite) 会把 'node:sqlite' 字面量误解析为 'sqlite' 包，
// 故经 createRequire 动态加载，且不在源码保留该字符串的字面类型引用（与 apps/api/src/search/fts.ts 同款）。
interface SqliteStmt {
  all(...params: unknown[]): unknown[];
}
interface SqliteDb {
  prepare(sql: string): SqliteStmt;
  close(): void;
}
const nodeRequire = createRequire(__filename);
const DatabaseSync = nodeRequire('node:' + 'sqlite').DatabaseSync as new (
  path: string,
  opts?: { readOnly?: boolean },
) => SqliteDb;

/** nodes 表的一行（只取影响面要用的列；file_path 是项目相对 POSIX 路径） */
export interface NodeRow {
  name: string;
  kind: string;
  qualified_name: string;
  file_path: string;
  start_line: number;
  end_line: number;
}

/** 符号查询面：compute 只依赖这个接口，单测可注入 fake（不碰真实索引库） */
export interface NodeLookup {
  inRange(path: string, from: number, to: number): Promise<NodeRow[]>;
  allInFile(path: string): Promise<NodeRow[]>;
}

const COLUMNS = 'name, kind, qualified_name, file_path, start_line, end_line';

/**
 * 直读项目自己的 `.codegraph/codegraph.db` 的 nodes 表（design §2.1 第 2 步）。
 *
 * 两条实测事实（2026-09-18 本机核实）：
 * - 索引为每个文件额外建了一个 **kind='file' 的整文件节点**（全库 3043 个，如 `StorePicMgr.c(1-846)`）：
 *   不加 `kind <> 'file'` 的话**任何行区间都会命中它**，符号级永远「有命中」，文件级降级永不触发。
 * - `file_path` 是项目相对 POSIX 路径（与 svn diff 剥前缀后的路径同一坐标系）。
 *
 * 只读打开：索引库属于数据区，worker 只查不写。
 */
export class SqliteNodeLookup implements NodeLookup {
  private readonly db: SqliteDb;

  constructor(dbPath: string) {
    try {
      this.db = new DatabaseSync(dbPath, { readOnly: true });
    } catch (e) {
      // 不静默成空数组：索引缺失必须在 compute 里表现为 unavailable，而不是「这个提交没有影响面」
      throw new Error(`项目索引库不可读（${dbPath}）：${String((e as Error).message).slice(0, 120)}`);
    }
  }

  /** 行区间命中的符号：[start_line, end_line] 与 [from, to] 相交（闭区间，含边界） */
  async inRange(path: string, from: number, to: number): Promise<NodeRow[]> {
    return this.select(
      `SELECT ${COLUMNS} FROM nodes
        WHERE file_path = ? AND kind <> 'file' AND start_line <= ? AND end_line >= ?
        ORDER BY start_line`,
      [path, to, from],
    );
  }

  /** 整文件符号（文件级降级用）：LIMIT 200 防单文件符号过多时一次拉爆内存/落库体积 */
  async allInFile(path: string): Promise<NodeRow[]> {
    return this.select(
      `SELECT ${COLUMNS} FROM nodes WHERE file_path = ? AND kind <> 'file' ORDER BY start_line LIMIT 200`,
      [path],
    );
  }

  close(): void {
    this.db.close();
  }

  private select(sql: string, params: unknown[]): NodeRow[] {
    return this.db.prepare(sql).all(...params) as unknown as NodeRow[];
  }
}
