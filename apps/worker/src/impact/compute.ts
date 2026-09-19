import { changedRanges, type CommitImpact, type DiffFile, type ImpactFile, type ImpactSymbol } from '@kb/shared';
import type { ImpactRef } from '@kb/codegraph-client';
import type { NodeLookup, NodeRow } from './node-lookup';

/**
 * 影响面计算（design §2.1/§2.2）：把「变更文件 + diff 行区间」映射成「变更符号 → 其调用方」。
 *
 * 纯函数：不碰 IO、不读配置、不带时钟之外的全局状态，全部外部能力经 ImpactDeps 注入。
 * 三级降级：
 * - 行区间命中不到任何符号 → 整文件降级（取该文件全部符号，level='file'，**不取调用方**，见下）；
 * - 文件级也取不到符号 → 该文件 level='file' + symbols:[]（不报错）；
 * - 索引/查询整体失败 → 整份 impact level='unavailable' + reason（files 为空数组，不阻塞通知）。
 * 单符号 callers 查询失败属**局部**降级：只省略该符号的调用方，文件仍是 symbol 级。
 */
export interface ImpactDeps {
  lookup: NodeLookup;
  /** 生产 = queryClient.impact(workdir, symbol, { depth: 2 })（影响半径，不是 affected） */
  callers: (symbol: string) => Promise<ImpactRef[]>;
  /** 生产 = buildBrowseUrl 绑定当前项目的 product/project slug */
  url: (loc: { path: string; line: number }) => string;
}

/** 单符号调用方上限：影响半径是 d=2 的传递闭包，热点符号可能上千条，落库体积必须有闸 */
const MAX_CALLERS_PER_SYMBOL = 20;
/** reason 落库截断长度（与审计/告警侧的 300 对齐） */
const REASON_MAX = 300;
/** 文件级降级的标注：让前端/评审页知道「这个文件没做调用方分析」不是漏算，而是刻意不取 */
const FILE_LEVEL_REASON = '文件级降级：行区间未命中符号，未取调用方';

export async function computeImpact(files: DiffFile[], deps: ImpactDeps): Promise<CommitImpact> {
  const computed_at = new Date().toISOString();
  try {
    const out: ImpactFile[] = [];
    for (const f of files) {
      let rows = await lookupRanges(f, deps.lookup);
      let fileLevel: 'symbol' | 'file' = 'symbol';
      let reason: string | undefined;
      if (rows.length === 0) {
        // 降级①：宏、生成代码、纯新增空行等——行区间命中不到符号，退化成整文件符号
        rows = await deps.lookup.allInFile(f.path);
        fileLevel = 'file';
        reason = FILE_LEVEL_REASON;
      }
      const symbols = toSymbols(dedupe(rows, (r) => r.file_path, (r) => r.start_line), deps);
      out.push({
        path: f.path,
        level: fileLevel,
        symbols,
        // 扇出闸：文件级降级**不取调用方**。整文件最多 200 个符号 × 单符号 20 条 = 4000 条 caller
        // 会塞进一个 jsonb；而文件级本就不知道哪些符号真变了，取出来的调用方面上噪声大于信息
        callers: fileLevel === 'symbol' ? await collectCallers(symbols, deps) : [],
        ...(reason === undefined ? {} : { reason }),
      });
    }
    // 空 diff（纯属性提交）没有任何文件降级 → 按 symbol 记；全部文件都降级 → file
    const level = out.length === 0 || out.some((f) => f.level === 'symbol') ? 'symbol' : 'file';
    return { level, computed_at, files: out };
  } catch (e) {
    // 降级③：索引缺失 / CLI 失败 / 路径查询异常 → 整份 unavailable，通知里省略影响面段落
    return { level: 'unavailable', computed_at, reason: String((e as Error).message).slice(0, REASON_MAX), files: [] };
  }
}

/** 用变更后的行区间取符号：多个 hunk 的结果合并（同一符号可能被多个 hunk 命中，稍后按 (name,path,line) 去重） */
async function lookupRanges(f: DiffFile, lookup: NodeLookup): Promise<NodeRow[]> {
  const ranges = changedRanges(f);
  if (ranges.length === 0) return []; // 纯删除/无 hunk：留着给整文件降级判定
  const hits = await Promise.all(ranges.map((r) => lookup.inRange(f.path, r.from, r.to)));
  return hits.flat();
}

/** 去重键 = (name, path, line) 的 JSON 元组：路径里的分隔符不会撞键 */
const keyOf = (name: string, path: string, line: number): string => JSON.stringify([name, path, line]);

/** 保序去重（键 = name/path/line），索引行与调用方引用共用一套语义 */
function dedupe<T extends { name: string }>(rows: T[], pathOf: (r: T) => string, lineOf: (r: T) => number): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = keyOf(r.name, pathOf(r), lineOf(r));
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const toSymbols = (rows: NodeRow[], deps: ImpactDeps): ImpactSymbol[] =>
  rows.map((r) => ({
    name: r.name,
    path: r.file_path,
    line: r.start_line,
    kind: r.kind,
    url: deps.url({ path: r.file_path, line: r.start_line }),
  }));

/**
 * 逐符号取调用方：单符号失败只跳过它（局部降级），不把整份 impact 打成 unavailable。
 *
 * **自指剔除按 (name,path,line) 身份，而不是按 name**（T21 D3）：索引里同名不同文件是**两个真实节点**
 * （FGV100 实测：`liveDataTransferThread` 同时存在于 `sip_new/` 与 `sip_shareMeory/`），只比 name 会
 * 把「别处同名的那个节点」一起剔掉、又把自己留成「调用方」（r4155 落库共 35 条自指）。
 * 适配器（`query-client.impact`）按 name 丢首项解决不了这件事——它拿不到被查符号的 (path,line)，
 * 只做了「丢掉 CLI 解析出的同名根节点」这一件事；真正的身份判据只有这里知道。
 */
async function collectCallers(symbols: ImpactSymbol[], deps: ImpactDeps): Promise<ImpactSymbol[]> {
  const out: ImpactSymbol[] = [];
  const seen = new Set<string>();
  for (const s of symbols) {
    const self = keyOf(s.name, s.path, s.line);
    let refs: ImpactRef[];
    try {
      refs = await deps.callers(s.name);
    } catch {
      continue;
    }
    // 顺序要紧：**先剔自身再截断**，否则一条自指会白占 20 个名额（真调用方被挤掉一条）
    const capped = dedupe(refs, (r) => r.path, (r) => r.line)
      .filter((r) => keyOf(r.name, r.path, r.line) !== self)
      .slice(0, MAX_CALLERS_PER_SYMBOL);
    for (const r of capped) {
      const k = keyOf(r.name, r.path, r.line);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ name: r.name, path: r.path, line: r.line, kind: r.kind, url: deps.url({ path: r.path, line: r.line }) });
    }
  }
  return out;
}
