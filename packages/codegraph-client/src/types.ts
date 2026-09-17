export interface CodegraphStatusResult { ok: boolean; exists: boolean; raw: unknown }
export interface CodegraphIndexOptions { force?: boolean }

export interface CodegraphClient {
  init(dir: string): Promise<void>;
  indexAll(dir: string, opts?: CodegraphIndexOptions): Promise<void>;
  status(dir: string): Promise<CodegraphStatusResult>;
}
