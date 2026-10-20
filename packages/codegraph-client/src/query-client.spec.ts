import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a) }));

import { CodegraphQueryClient, parseImpactJson, parseQueryJson, parseRefsJson } from './query-client';

function ok(stdout: string): ChildProcess {
  const p = new EventEmitter() as ChildProcess;
  (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
  (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
  queueMicrotask(() => {
    (p.stdout as EventEmitter).emit('data', Buffer.from(stdout));
    p.emit('close', 0);
  });
  return p;
}

/** 永不退出的子进程（模拟超时现场）：带 pid 与可断言的 kill。 */
function hang(pid: number): ChildProcess & { kill: ReturnType<typeof vi.fn> } {
  const p = new EventEmitter() as unknown as ChildProcess & { kill: ReturnType<typeof vi.fn> };
  (p as unknown as { pid: number }).pid = pid;
  (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
  (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
  (p as unknown as { kill: ReturnType<typeof vi.fn> }).kill = vi.fn();
  return p;
}

// 以下 stdout 为 2026-09-17 FGV100 实测样本（缩节）
const QUERY_JSON = JSON.stringify([{ node: { id: 'function:x', kind: 'function', name: 'picStore_DISK', qualifiedName: 'picStore_DISK', filePath: 'libStore/StorePicMgr.c', language: 'c', startLine: 513, endLine: 577 }, score: 127.7 }]);
const CALLERS_JSON = JSON.stringify({ symbol: 'picStore_DISK', callers: [{ name: 'picStoreFromFile', kind: 'function', filePath: 'libStore/StorePicMgr.c', startLine: 583 }] });

describe('CodegraphQueryClient：只读查询面（spawn 每查询）', () => {
  afterEach(() => {
    spawnMock.mockReset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('query：命令组装（--json 前置、-- 分隔、limit/kind）', async () => {
    spawnMock.mockImplementation(() => ok(QUERY_JSON));
    const hits = await new CodegraphQueryClient('codegraph').query('/dir', 'picStore_DISK', { limit: 5, kind: 'function' });
    expect(spawnMock.mock.calls[0][1]).toEqual(['query', '--json', '-p', '/dir', '-l', '5', '-k', 'function', '--', 'picStore_DISK']);
    expect(hits[0]).toEqual({ name: 'picStore_DISK', kind: 'function', path: 'libStore/StorePicMgr.c', line: 513, endLine: 577, language: 'c', score: 127.7 });
  });

  it('query：默认 limit=20、无 kind', async () => {
    spawnMock.mockImplementation(() => ok(QUERY_JSON));
    await new CodegraphQueryClient().query('/dir', 'x');
    expect(spawnMock.mock.calls[0][1]).toEqual(['query', '--json', '-p', '/dir', '-l', '20', '--', 'x']);
  });

  it('callers/callees：命令组装与解析', async () => {
    spawnMock.mockImplementation(() => ok(CALLERS_JSON));
    const refs = await new CodegraphQueryClient().callers('/dir', 'picStore_DISK', { limit: 50 });
    expect(spawnMock.mock.calls[0][1]).toEqual(['callers', '--json', '-p', '/dir', '-l', '50', '--', 'picStore_DISK']);
    expect(refs[0]).toEqual({ name: 'picStoreFromFile', kind: 'function', path: 'libStore/StorePicMgr.c', line: 583 });

    spawnMock.mockImplementation(() => ok(JSON.stringify({ symbol: 'a', callees: [{ name: 'b', kind: 'function', filePath: 'p.c', startLine: 1 }] })));
    const out = await new CodegraphQueryClient().callees('/dir', 'a');
    expect(spawnMock.mock.calls[1][1][0]).toBe('callees');
    expect(out[0].name).toBe('b');
  });

  it('超时：detached 起独立进程组，并杀整组（-pid），不留平台二进制孤儿', async () => {
    // 查询走同一套 shim → 平台二进制进程链；只杀 shim 时真身被 init 收养继续吃 I/O，
    // impact 超时每次泄漏一个孤儿（fg100 实测）。必须按进程组杀。
    vi.useFakeTimers();
    const groupKill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const child = hang(5151);
    spawnMock.mockImplementation(() => child);
    const p = new CodegraphQueryClient().query('/dir', 'x');
    const failure = expect(p).rejects.toThrow(/超时/);
    await vi.advanceTimersByTimeAsync(60_000);
    await failure;
    expect(spawnMock.mock.calls[0][2]).toMatchObject({ detached: true });
    expect(groupKill).toHaveBeenCalledWith(-5151, 'SIGKILL');
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('非零退出 → reject 且带 stderr 片段', async () => {
    const p = new EventEmitter() as ChildProcess;
    (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
    (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
    queueMicrotask(() => p.emit('close', 1));
    spawnMock.mockImplementation(() => p);
    await expect(new CodegraphQueryClient().query('/nope', 'x')).rejects.toThrow(/exit=1/);
  });

  it('stdout 非 JSON → 抛错（按错误处理，不静默）', async () => {
    spawnMock.mockImplementation(() => ok('plain text'));
    await expect(new CodegraphQueryClient().query('/dir', 'x')).rejects.toThrow(/非 JSON/);
  });
});

describe('解析纯函数', () => {
  it('parseQueryJson/parseRefsJson', () => {
    expect(parseQueryJson(QUERY_JSON)[0].line).toBe(513);
    expect(parseRefsJson(CALLERS_JSON, 'callers')[0].path).toBe('libStore/StorePicMgr.c');
    expect(() => parseQueryJson('bad')).toThrow(/非 JSON/);
  });
});

// 2026-09-18 FGV100 实测：`codegraph impact <符号> -d 2 --json` 输出形如下（缩节）。
// 注意数组字段名叫 affected —— 但命令是 impact（affected 的语义是「受影响的测试文件」，与影响半径无关）。
const IMPACT_JSON = JSON.stringify({
  symbol: 'picStore_DISK',
  depth: 2,
  nodeCount: 10,
  edgeCount: 9,
  affected: [
    { name: 'picStore_DISK', kind: 'function', filePath: 'libStore/StorePicMgr.c', startLine: 513 },
    { name: 'picStoreFromFile', kind: 'function', filePath: 'libStore/StorePicMgr.c', startLine: 583 },
    { name: 'ff_pic_capture', kind: 'function', filePath: 'hi_dvr_bs_svn/src/dvr/dvr_pic.c', startLine: 34 },
  ],
});

describe('CodegraphQueryClient.impact：影响半径（impact，不是 affected）', () => {
  afterEach(() => {
    spawnMock.mockReset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('命令组装：impact --json -p dir -d depth -- 符号；并丢弃首项（被查询符号自身）', async () => {
    spawnMock.mockImplementation(() => ok(IMPACT_JSON));
    const refs = await new CodegraphQueryClient('codegraph').impact('/dir', 'picStore_DISK', { depth: 2 });

    expect(spawnMock.mock.calls[0][1]).toEqual(['impact', '--json', '-p', '/dir', '-d', '2', '--', 'picStore_DISK']);
    expect(refs).toEqual([
      { name: 'picStoreFromFile', kind: 'function', path: 'libStore/StorePicMgr.c', line: 583 },
      { name: 'ff_pic_capture', kind: 'function', path: 'hi_dvr_bs_svn/src/dvr/dvr_pic.c', line: 34 },
    ]);
  });

  it('默认 depth=2；首项非自身时原样保留', async () => {
    spawnMock.mockImplementation(() => ok(IMPACT_JSON));
    await new CodegraphQueryClient().impact('/dir', '别的符号');
    expect(spawnMock.mock.calls[0][1]).toEqual(['impact', '--json', '-p', '/dir', '-d', '2', '--', '别的符号']);
  });

  it('非 JSON 输出 → 抛错（不静默成空影响面）', async () => {
    spawnMock.mockImplementation(() => ok('plain text'));
    await expect(new CodegraphQueryClient().impact('/dir', 'x')).rejects.toThrow(/非 JSON/);
  });
});

describe('parseImpactJson', () => {
  it('读 obj.affected[]，映射 filePath→path、startLine→line', () => {
    expect(parseImpactJson(IMPACT_JSON)[0]).toEqual({ name: 'picStore_DISK', kind: 'function', path: 'libStore/StorePicMgr.c', line: 513 });
    expect(parseImpactJson(JSON.stringify({ symbol: 'x' }))).toEqual([]);
    expect(() => parseImpactJson('bad')).toThrow(/非 JSON/);
  });
});
