export interface CodegraphStatusResult { ok: boolean; exists: boolean; raw: unknown }
export interface CodegraphIndexOptions { force?: boolean }

export interface CodegraphClient {
  init(dir: string): Promise<void>;
  indexAll(dir: string, opts?: CodegraphIndexOptions): Promise<void>;
  /** 增量同步：只追「上次索引之后的文件变更」（`codegraph sync`），不重建 */
  sync(dir: string): Promise<void>;
  status(dir: string): Promise<CodegraphStatusResult>;
}
