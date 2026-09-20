import { describe, expect, it } from 'vitest';
import {
  UnparsableCodegraphOutputError,
  codegraphNode,
  codegraphNodeArgs,
  parseCodegraphNodeOutput,
  spawnCliRunner,
  type CliRunner,
} from './source';

/**
 * `codegraph node` 输出格式的**适配层**。夹具是 2026-09-18 对 FGV100 实测输出的逐字拷贝
 * （`codegraph node picStore_DISK -p products/surveillance/fgv100`），不再依赖真实产品库
 * （慢且脆，且真实输出会随索引变化）。
 *
 * 为什么要有这个文件：本层一旦漂移，`contextProvider` 会**静默返回空上下文**——初审照常跑、
 * 只是永远没有源码可看，没有任何信号。因此：
 * 1. **识别到 codegraph 的输出（有 Location）但抠不出源码 → 抛错**（可观测，由 contextProvider 记日志）；
 * 2. **不是 codegraph 的输出（无 Location）→ 返回 []**（「没这个符号」是正常答案，不是故障）。
 * 两类失败的区分由 `UnparsableCodegraphOutputError` 承担，下面的用例逐条钉住。
 */

/** 实测输出（节选，行号前缀是 TAB；已含中文注释列错位、空行、行号位数变化、末尾 Trail 段） */
const REAL_OUTPUT = [
  '**picStore_DISK** (function)',
  '',
  '**Location:** libStore/StorePicMgr.c:513',
  '',
  '```c',
  '513\tint picStore_DISK(char *picBuff,int picLen,int chn,unsigned char cType  ,unsigned int warntype,time_t captime)',
  '514\t{',
  '515\t    ',
  '516\t    FILE *fpic;',
  '517\t\tstruct tm ptm;',
  '518\t    char filename[100]={0};',
  '519\t    ffSECTION_INFO_PIC_S stSectionInfo = { 0 };',
  '520\t',
  '521\t    if(GetPicAvailableContainer( captime) == -1)',
  '522\t    {',
  '523\t        APP_TRACE(global_printf_error,PROCESS_PRINTF_LOG_DVR,"error\\n");',
  '524\t        return -1;',
  '525\t    }',
  '```',
  '**Trail — codegraph_node any of these to follow it (no Read needed)**',
  '**Calls →** GetPicAvailableContainer (libStore/StorePicMgr.c:300), UpdatePicSectionInfo (libStore/StorePicMgr.c:253)',
  '**Called by ←** picStoreFromFile (libStore/StorePicMgr.c:583)',
].join('\n');

describe('parseCodegraphNodeOutput', () => {
  it('实测输出 → 一个片段：path/起始行号来自 Location，text 是剥掉行号前缀的多行源码', () => {
    const snippets = parseCodegraphNodeOutput(REAL_OUTPUT);

    expect(snippets).toEqual([
      {
        path: 'libStore/StorePicMgr.c',
        line: 513,
        text: [
          'int picStore_DISK(char *picBuff,int picLen,int chn,unsigned char cType  ,unsigned int warntype,time_t captime)',
          '{',
          '    ',
          '    FILE *fpic;',
          '\tstruct tm ptm;',
          '    char filename[100]={0};',
          '    ffSECTION_INFO_PIC_S stSectionInfo = { 0 };',
          '',
          '    if(GetPicAvailableContainer( captime) == -1)',
          '    {',
          '        APP_TRACE(global_printf_error,PROCESS_PRINTF_LOG_DVR,"error\\n");',
          '        return -1;',
          '    }',
        ].join('\n'),
      },
    ]);
  });

  it('剥的是「行号 + TAB」这一对：源码自身的首尾空白与内嵌 TAB 一字不改', () => {
    const snippets = parseCodegraphNodeOutput(REAL_OUTPUT);

    // 517 行以 TAB 开头（源码缩进），剥完前缀后仍在
    expect(snippets[0].text.split('\n')[4]).toBe('\tstruct tm ptm;');
    // 515 行源码是四个空格（缩进被保留，不能 trim 掉）
    expect(snippets[0].text.split('\n')[2]).toBe('    ');
    // 空行也必须保留（UE 前的空行是源码结构，吞掉会让行号与内容错位）
    expect(snippets[0].text.split('\n')[7]).toBe('');
  });

  it('Trail 段（Calls → / Called by ←）不进源码，也不生成第二个片段', () => {
    const snippets = parseCodegraphNodeOutput(REAL_OUTPUT);

    expect(snippets).toHaveLength(1);
    expect(snippets[0].text).not.toContain('Called by');
    expect(snippets[0].text).not.toContain('Calls →');
  });

  it('无语言标记的围栏同样能解析', () => {
    const raw = ['**Location:** a/b.c:7', '```', '7\tint x;', '8\tint y;', '```'].join('\n');

    expect(parseCodegraphNodeOutput(raw)).toEqual([{ path: 'a/b.c', line: 7, text: 'int x;\nint y;' }]);
  });

  it('换行符为 CRLF 时行号前缀仍被剥掉（不把 \\r 带进 text）', () => {
    // 真实 CRLF 文档：行尾只有一个 \r\n（不能写成 ['…\\r','…'].join('\r\n')，那样会多出一个 \r）
    const raw = '**Location:** a/b.c:7\r\n```c\r\n7\tint x;\r\n8\tint y;\r\n```\r\n';

    expect(parseCodegraphNodeOutput(raw)).toEqual([{ path: 'a/b.c', line: 7, text: 'int x;\nint y;' }]);
  });

  it('码位随行数增长的尾行（行号位数不同）不被截错', () => {
    const raw = ['**Location:** a/b.c:98', '```c', '98\tint x;', '99\tint y;', '100\tint z;', '```'].join('\n');

    expect(parseCodegraphNodeOutput(raw)).toEqual([{ path: 'a/b.c', line: 98, text: 'int x;\nint y;\nint z;' }]);
  });

  it('无 Location 输出（Symbol "X" not found）→ [] —— 「没这个符号」是正常答案，不是故障', () => {
    expect(parseCodegraphNodeOutput('Symbol "NOSUCHSYMBOL_XYZ" not found in the codebase')).toEqual([]);
  });

  it('空输出 → []', () => {
    expect(parseCodegraphNodeOutput('')).toEqual([]);
    expect(parseCodegraphNodeOutput('   \n  ')).toEqual([]);
  });

  it('有 Location 但围栏缺失 / 围栏内无源码行 → 抛 UnparsableCodegraphOutputError（格式漂移必须可观测）', () => {
    // 老格式：Location 直接在源码行前，没有围栏
    expect(() => parseCodegraphNodeOutput('**Location:** a/b.c:7\n7\tint x;')).toThrow(/codegraph/);
    // 围栏在，但里面是空的
    expect(() => parseCodegraphNodeOutput('**Location:** a/b.c:7\n```c\n```')).toThrow(/codegraph/);
  });

  it('围栏内某一行没有行号前缀 → 抛错（宁可失败也不产出错位的行号）', () => {
    const raw = ['**Location:** a/b.c:7', '```c', '7\tint x;', 'int y;', '```'].join('\n');

    expect(() => parseCodegraphNodeOutput(raw)).toThrow(/codegraph/);
  });

  it('格式漂移的可观测性：解析失败不会静默退化成空数组', () => {
    const drifted = '**Location:** a/b.c:7\n```c\n@@@ int x;\n```';

    let caught: unknown;
    try {
      parseCodegraphNodeOutput(drifted);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe('UnparsableCodegraphOutputError');
  });
});

describe('codegraphNodeArgs', () => {
  it('命令与实测用法一致：node <symbol> -p <项目目录>', () => {
    expect(codegraphNodeArgs('picStore_DISK', '/kb/products/surveillance/fgv100')).toEqual([
      'node',
      'picStore_DISK',
      '-p',
      '/kb/products/surveillance/fgv100',
    ]);
  });
});

describe('codegraphNode（执行封装）', () => {
  it('实测形态输出 → 1 个 ContextSnippet（path/line/text 正确），且以 codegraphNodeArgs 的形态调用 runner', async () => {
    const calls: string[][] = [];
    const run: CliRunner = async (args) => {
      calls.push(args);
      return ['**picStore_DISK** (function)', '**Location:** libStore/StorePicMgr.c:513', '```c', '513\tint picStore_DISK(void);', '514\tint next;', '```', '**Calls →** foo'].join('\n');
    };

    const snippets = await codegraphNode(run, '/data/products/surveillance/fgv100', 'picStore_DISK');

    expect(calls).toEqual([['node', 'picStore_DISK', '-p', '/data/products/surveillance/fgv100']]);
    expect(snippets).toEqual([{ path: 'libStore/StorePicMgr.c', line: 513, text: 'int picStore_DISK(void);\nint next;' }]);
  });

  it('Symbol "X" not found → []（正常答案，不抛错——QA 的「没这段源码」不是故障）', async () => {
    const run: CliRunner = async () => 'Symbol "NOSUCH_SYMBOL_XYZ" not found in the codebase';

    await expect(codegraphNode(run, '/data/products/surveillance/fgv100', 'NOSUCH_SYMBOL_XYZ')).resolves.toEqual([]);
  });

  it('命令失败 → 原样上抛（吞错与记审计是调用方职责，本层不碰）', async () => {
    const run: CliRunner = async () => {
      throw new Error('codegraph node 失败（exit=1）：boom');
    };

    await expect(codegraphNode(run, '/data/products/surveillance/fgv100', 'x')).rejects.toThrow('boom');
  });

  it('有 Location 无围栏 → UnparsableCodegraphOutputError 上抛（唯一解析器纪律：格式漂移必须可观测）', async () => {
    const run: CliRunner = async () => '**Location:** a/b.c:7\n7\tint x;';

    const caught: unknown = await codegraphNode(run, '/data/products/surveillance/fgv100', 'x').catch((e) => e);
    expect(caught).toBeInstanceOf(UnparsableCodegraphOutputError);
  });
});

describe('spawnCliRunner（真实 spawn 封装）', () => {
  it('正常退出 → resolve 整段 stdout', async () => {
    const run = spawnCliRunner('echo');

    await expect(run(['kb-spawn-probe-ok'])).resolves.toContain('kb-spawn-probe-ok');
  });

  it('二进制不存在 → reject（error 事件原样上抛，不吞）', async () => {
    const run = spawnCliRunner('__no_such_binary_kb__');

    await expect(run(['node', 'x'])).rejects.toThrow();
  });
});
