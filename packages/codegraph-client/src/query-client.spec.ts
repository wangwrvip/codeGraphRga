import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a) }));

import { CodegraphQueryClient, parseQueryJson, parseRefsJson } from './query-client';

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

// 以下 stdout 为 2026-09-17 FGV100 实测样本（缩节）
const QUERY_JSON = JSON.stringify([{ node: { id: 'function:x', kind: 'function', name: 'picStore_DISK', qualifiedName: 'picStore_DISK', filePath: 'libStore/StorePicMgr.c', language: 'c', startLine: 513, endLine: 577 }, score: 127.7 }]);
const CALLERS_JSON = JSON.stringify({ symbol: 'picStore_DISK', callers: [{ name: 'picStoreFromFile', kind: 'function', filePath: 'libStore/StorePicMgr.c', startLine: 583 }] });

describe('CodegraphQueryClient：只读查询面（spawn 每查询）', () => {
  afterEach(() => spawnMock.mockReset());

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
