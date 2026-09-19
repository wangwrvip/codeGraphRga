import { describe, expect, it } from 'vitest';
import { buildBrowseUrl, type DiffFile } from '@kb/shared';
import { computeImpact, type ImpactDeps } from './compute';
import type { NodeLookup, NodeRow } from './node-lookup';

/**
 * computeImpact 是纯函数：本文件一律用 fake lookup / fake callers，绝不触碰真实 codegraph。
 * 三级降级（symbol / file / unavailable）各有必红用例——文件级那两条守着「行区间匹配必须带
 * kind <> 'file'」这条实测事实（见 node-lookup.spec.ts）。
 */

const PROJECT = { productSlug: 'surveillance', projectSlug: 'fgv100' };
/** 生产注入的是 buildBrowseUrl（apps/worker 装配处），这里直接用它以断言定位链接形态 */
const url = (loc: { path: string; line: number }): string => buildBrowseUrl({ ...PROJECT, ...loc });

const FILE = 'libStore/StorePicMgr.c';

const row = (name: string, start: number, end: number, path = FILE, kind = 'function'): NodeRow => ({
  name,
  kind,
  qualified_name: name,
  file_path: path,
  start_line: start,
  end_line: end,
});

/** 由行区间造 DiffFile：hunks 只需 newStart/newLines 参与 changedRanges */
const diffFile = (path: string, ranges: Array<[number, number]>): DiffFile => ({
  path,
  additions: 1,
  deletions: 0,
  hunks: ranges.map(([from, to]) => ({
    oldStart: from,
    oldLines: to - from + 1,
    newStart: from,
    newLines: to - from + 1,
    lines: [],
  })),
});

interface FakeLookup extends NodeLookup {
  inRangeCalls: number;
  allInFileCalls: number;
}

function lookupOf(map: { range?: NodeRow[]; file?: NodeRow[]; throws?: Error }): FakeLookup {
  const l: FakeLookup = {
    inRangeCalls: 0,
    allInFileCalls: 0,
    async inRange() {
      l.inRangeCalls += 1;
      if (map.throws) throw map.throws;
      return map.range ?? [];
    },
    async allInFile() {
      l.allInFileCalls += 1;
      if (map.throws) throw map.throws;
      return map.file ?? [];
    },
  };
  return l;
}

/** 按文件路径区分的 fake（用于「多个文件、各自降级」的整体 level 用例） */
const lookupByPath = (hits: Record<string, NodeRow[]>, whole: Record<string, NodeRow[]>): NodeLookup => ({
  async inRange(p) {
    return hits[p] ?? [];
  },
  async allInFile(p) {
    return whole[p] ?? [];
  },
});

const noCallers = async (): Promise<never[]> => [];

describe('computeImpact：行区间命中符号 → level=symbol', () => {
  it('symbols 带 name/path/line/kind/url，callers 按 (name,path,line) 去重', async () => {
    const lookup = lookupOf({ range: [row('picStore_DISK', 513, 577)] });
    const deps: ImpactDeps = {
      lookup,
      callers: async () => [
        { name: 'picStoreFromFile', kind: 'function', path: FILE, line: 583 },
        { name: 'picStoreFromFile', kind: 'function', path: FILE, line: 583 }, // 重复项
        { name: 'ff_pic_capture', kind: 'function', path: 'hi_dvr_bs_svn/src/dvr/dvr_pic.c', line: 34 },
      ],
      url,
    };

    const impact = await computeImpact([diffFile(FILE, [[515, 520]])], deps);

    expect(impact.level).toBe('symbol');
    expect(impact.reason).toBeUndefined();
    expect(impact.computed_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(impact.files).toHaveLength(1);
    expect(impact.files[0].level).toBe('symbol');
    expect(impact.files[0].symbols).toEqual([
      { name: 'picStore_DISK', path: FILE, line: 513, kind: 'function', url: `/browse/surveillance/fgv100/${FILE}#L513` },
    ]);
    expect(impact.files[0].callers.map((c) => c.name)).toEqual(['picStoreFromFile', 'ff_pic_capture']);
    // lookup 收到的是「变更后」的闭区间 [from,to]
    expect(lookup.inRangeCalls).toBe(1);
    expect(lookup.allInFileCalls).toBe(0);
  });

  it('url 由注入的 buildBrowseUrl 生成：/browse/<产品>/<项目>/<path>#L<line>', async () => {
    const deps: ImpactDeps = {
      lookup: lookupOf({ range: [row('picStore_DISK', 513, 577)] }),
      callers: async () => [{ name: 'caller', kind: 'function', path: 'a/b.c', line: 7 }],
      url,
    };

    const impact = await computeImpact([diffFile(FILE, [[515, 520]])], deps);

    expect(impact.files[0].symbols[0].url).toBe(`/browse/surveillance/fgv100/${FILE}#L513`);
    expect(impact.files[0].callers[0].url).toBe('/browse/surveillance/fgv100/a/b.c#L7');
  });

  it('空 diff（纯属性提交）→ level=symbol 且 files=[]，不报错', async () => {
    const impact = await computeImpact([], { lookup: lookupOf({}), callers: noCallers, url });

    expect(impact).toMatchObject({ level: 'symbol', files: [] });
    expect(impact.reason).toBeUndefined();
  });
});

describe('computeImpact：行区间不命中 → 整文件降级', () => {
  it('level=file 且带回该文件的全部符号', async () => {
    const lookup = lookupOf({ range: [], file: [row('a', 1, 5), row('b', 10, 20)] });

    const impact = await computeImpact([diffFile(FILE, [[900, 910]])], { lookup, callers: noCallers, url });

    expect(lookup.allInFileCalls).toBe(1);
    expect(impact.level).toBe('file');
    expect(impact.files[0]).toMatchObject({ path: FILE, level: 'file' });
    expect(impact.files[0].symbols.map((s) => s.name)).toEqual(['a', 'b']);
  });

  it('文件级也取不到符号 → 该文件 level=file + symbols:[]，不抛错', async () => {
    const impact = await computeImpact([diffFile('gen/empty.c', [[1, 2]])], {
      lookup: lookupOf({ range: [], file: [] }),
      callers: noCallers,
      url,
    });

    expect(impact.level).toBe('file');
    expect(impact.files[0]).toMatchObject({ path: 'gen/empty.c', level: 'file', symbols: [], callers: [] });
    expect(impact.files[0].reason).toBeTruthy();
  });

  it('文件级降级不取调用方（callers:[] + reason 标注），callers 一次都不许调', async () => {
    let calls = 0;
    const impact = await computeImpact([diffFile(FILE, [[900, 910]])], {
      lookup: lookupOf({ range: [], file: [row('a', 1, 5), row('b', 10, 20)] }),
      callers: async () => {
        calls += 1;
        return [{ name: 'caller', kind: 'function', path: 'p.c', line: 1 }];
      },
      url,
    });

    // 整文件符号可达 200 个 × 单符号 20 条 = 4000 条 caller 落一个 jsonb；文件级置信度最低，直接不取
    expect(impact.files[0].callers).toEqual([]);
    expect(calls).toBe(0);
    expect(impact.files[0].reason).toContain('文件级');
  });
});

describe('computeImpact：异常 → level=unavailable', () => {
  it('lookup 抛错（索引缺失）→ 整个 impact unavailable + reason，files 为空数组', async () => {
    const impact = await computeImpact([diffFile(FILE, [[515, 520]])], {
      lookup: lookupOf({ throws: new Error('项目索引库不可读：unable to open database file') }),
      callers: noCallers,
      url,
    });

    expect(impact.level).toBe('unavailable');
    expect(impact.reason).toContain('项目索引库不可读');
    expect(impact.files).toEqual([]);
    expect(impact.computed_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('callers 抛错 → 仅该符号的调用方省略，文件仍是 symbol（局部降级不影响整份 impact）', async () => {
    const impact = await computeImpact([diffFile(FILE, [[515, 520]])], {
      lookup: lookupOf({ range: [row('picStore_DISK', 513, 577)] }),
      callers: async () => {
        throw new Error('codegraph impact 超时（60s）');
      },
      url,
    });

    expect(impact.files[0].callers).toEqual([]);
    expect(impact.files[0].level).toBe('symbol');
    expect(impact.files[0].symbols).toHaveLength(1);
    expect(impact.level).toBe('symbol');
  });
});

describe('computeImpact：整体 level 口径', () => {
  it('任一文件 symbol → symbol；全部文件 file → file；异常 → unavailable', async () => {
    const hit = { 'a.c': [row('s', 1, 10, 'a.c')] };
    const both = await computeImpact([diffFile('a.c', [[1, 2]]), diffFile('b.c', [[1, 2]])], {
      lookup: lookupByPath(hit, { 'b.c': [row('t', 1, 3, 'b.c')] }),
      callers: noCallers,
      url,
    });
    expect(both.files.map((f) => f.level)).toEqual(['symbol', 'file']);
    expect(both.level).toBe('symbol');

    const allFile = await computeImpact([diffFile('b.c', [[1, 2]])], {
      lookup: lookupByPath({}, { 'b.c': [row('t', 1, 3, 'b.c')] }),
      callers: noCallers,
      url,
    });
    expect(allFile.files[0].level).toBe('file');
    expect(allFile.level).toBe('file');

    const broken = await computeImpact([diffFile('b.c', [[1, 2]])], {
      lookup: lookupOf({ throws: new Error('索引库缺失') }),
      callers: noCallers,
      url,
    });
    expect(broken.level).toBe('unavailable');
  });

  it('单符号 callers 去重后取前 20 条', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ name: `c${i}`, kind: 'function', path: 'p.c', line: i + 1 }));

    const impact = await computeImpact([diffFile('a.c', [[1, 2]])], {
      lookup: lookupOf({ range: [row('s', 1, 10, 'a.c')] }),
      callers: async () => many,
      url,
    });

    expect(impact.files[0].callers).toHaveLength(20);
    expect(impact.files[0].callers.map((c) => c.name)).toEqual(many.slice(0, 20).map((c) => c.name));
  });
});

describe('computeImpact：自指剔除按 (name,path,line) 身份，而不是只比 name（T21 D3）', () => {
  /**
   * T21 实测形态（真实 FGV100 索引，`codegraph impact --json -p products/surveillance/fgv100 -d 2 -- liveDataTransferThread`）：
   *
   *   affected[0] = liveDataTransferThread @ sip_new/code/Datatransferforsip/dataInterface.cpp:113
   *   affected[1] = liveDataTransferThread @ sip_shareMeory/code/Datatransferforsip/dataInterface.cpp:108  ← 被查符号自身
   *
   * 适配器只按 **name** 丢首项（`query-client.impact`），于是丢掉的是**别处同名**的那个节点，
   * 而真正的自身留在了调用方列表里（r4155 落库共 35 条 (name,path,line) 完全相同的自指）。
   * 本组用例钉住 compute 侧的判据：**身份 = (name,path,line) 三元组**。
   */
  const SELF = 'sip_shareMeory/code/Datatransferforsip/dataInterface.cpp';
  const TWIN = 'sip_new/code/Datatransferforsip/dataInterface.cpp';

  it('同名不同文件的节点必须留下（它是别处的另一个节点），真正的自身必须剔除', async () => {
    const deps: ImpactDeps = {
      lookup: lookupOf({ range: [row('liveDataTransferThread', 108, 130, SELF)] }),
      callers: async () => [
        { name: 'liveDataTransferThread', kind: 'function', path: TWIN, line: 113 }, // 同名不同文件
        { name: 'liveDataTransferThread', kind: 'function', path: SELF, line: 108 }, // 真自身（自指）
        { name: 'sipTransferStart', kind: 'function', path: 'sip_shareMeory/code/main.c', line: 20 },
      ],
      url,
    };

    const impact = await computeImpact([diffFile(SELF, [[110, 115]])], deps);

    // 只比 name 的实现会同时剔掉 TWIN（误伤），又把 SELF 留下来（误留）——两个方向都错
    expect(impact.files[0].callers.map((c) => `${c.name}@${c.path}:${c.line}`)).toEqual([
      `liveDataTransferThread@${TWIN}:113`,
      'sipTransferStart@sip_shareMeory/code/main.c:20',
    ]);
  });

  it('自身出现在列表中间（不只是首项）同样剔除', async () => {
    const deps: ImpactDeps = {
      lookup: lookupOf({ range: [row('f', 10, 20, 'a.c')] }),
      callers: async () => [
        { name: 'x', kind: 'function', path: 'a.c', line: 100 },
        { name: 'f', kind: 'function', path: 'a.c', line: 10 }, // 自身在中间
        { name: 'y', kind: 'function', path: 'a.c', line: 200 },
      ],
      url,
    };

    const impact = await computeImpact([diffFile('a.c', [[10, 12]])], deps);

    expect(impact.files[0].callers.map((c) => c.name)).toEqual(['x', 'y']);
  });

  it('自指不占 20 条名额：先剔自身再截断，真调用方不被挤掉', async () => {
    // 25 条真调用方 + 排在最前的自身：只比 name 或「先截断再剔」都会只剩 19 条真调用方
    const many = Array.from({ length: 25 }, (_, i) => ({ name: `c${i}`, kind: 'function', path: 'p.c', line: i + 1 }));
    const deps: ImpactDeps = {
      lookup: lookupOf({ range: [row('s', 1, 10, 'a.c')] }),
      callers: async () => [{ name: 's', kind: 'function', path: 'a.c', line: 1 }, ...many],
      url,
    };

    const impact = await computeImpact([diffFile('a.c', [[1, 2]])], deps);

    expect(impact.files[0].callers).toHaveLength(20);
    expect(impact.files[0].callers.map((c) => c.name)).toEqual(many.slice(0, 20).map((c) => c.name));
  });
});
