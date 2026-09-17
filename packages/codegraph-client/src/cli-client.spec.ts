import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a) }));

import { CliCodegraphClient } from './cli-client';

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

describe('CliCodegraphClient', () => {
  afterEach(() => spawnMock.mockReset());

  it('indexAll：调用 codegraph index <dir>（force 时加 -f）', async () => {
    spawnMock.mockImplementation(() => ok('done'));
    const c = new CliCodegraphClient('codegraph');
    await c.indexAll('/repo/products/surveillance/fgv100');
    expect(spawnMock.mock.calls[0][1]).toEqual(['index', '/repo/products/surveillance/fgv100']);
    await c.indexAll('/x', { force: true });
    expect(spawnMock.mock.calls[1][1]).toEqual(['index', '-f', '/x']);
  });

  it('init：调用 codegraph init <dir>', async () => {
    spawnMock.mockImplementation(() => ok('init ok'));
    await new CliCodegraphClient('codegraph').init('/x');
    expect(spawnMock.mock.calls[0][1]).toEqual(['init', '/x']);
  });

  it('status：解析 -j JSON 输出；healthy 判定 ok=true', async () => {
    // existsSync 快速路径需要真实存在的 .codegraph 目录
    const { mkdirSync, rmSync } = await import('node:fs');
    const dir = `/tmp/kb-cg-mock-${process.pid}`;
    mkdirSync(`${dir}/.codegraph`, { recursive: true });
    try {
      spawnMock.mockImplementation(() => ok(JSON.stringify({ status: 'ready', files: 120 })));
      const st = await new CliCodegraphClient('codegraph').status(dir);
      expect(st.ok).toBe(true);
      expect(st.exists).toBe(true);
      expect(st.raw).toMatchObject({ status: 'ready' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('status：非零退出（无索引）→ exists=false, ok=false，不抛错', async () => {
    const p = new EventEmitter() as ChildProcess;
    (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
    (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
    queueMicrotask(() => p.emit('close', 1));
    spawnMock.mockImplementation(() => p);
    const st = await new CliCodegraphClient('codegraph').status('/empty');
    expect(st).toMatchObject({ ok: false, exists: false });
  });
});
