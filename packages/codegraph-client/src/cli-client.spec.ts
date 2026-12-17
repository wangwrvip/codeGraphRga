import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a) }));

import { CliCodegraphClient, DEFAULT_BUILD_TIMEOUT_MS, DEFAULT_SYNC_TIMEOUT_MS } from './cli-client';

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

/** 以退出码 1 结束、stderr 带指定错误（模拟 codegraph 的锁冲突硬失败）。 */
function fail(stderr: string): ChildProcess {
  const p = new EventEmitter() as ChildProcess;
  (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
  (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
  queueMicrotask(() => {
    (p.stderr as EventEmitter).emit('data', Buffer.from(stderr));
    p.emit('close', 1);
  });
  return p;
}

describe('CliCodegraphClient', () => {
  afterEach(() => {
    spawnMock.mockReset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('indexAll：调用 codegraph index <dir>（force 时加 -f）', async () => {
    spawnMock.mockImplementation(() => ok('done'));
    const c = new CliCodegraphClient('codegraph');
    await c.indexAll('/repo/products/surveillance/fgv100');
    expect(spawnMock.mock.calls[0][1]).toEqual(['index', '/repo/products/surveillance/fgv100']);
    await c.indexAll('/x', { force: true });
    expect(spawnMock.mock.calls[1][1]).toEqual(['index', '-f', '/x']);
  });

  it('indexAll：spawn 关闭 codegraph 内层存活性看门狗（本客户端的超时才是兜底）', async () => {
    // 大仓库上 CLI index 在单线程跑 SQLite，一段长同步语句就会让事件循环静默 >10 分钟，
    // codegraph 自带的 liveness watchdog 按「硬上限 = 10×60s 连续无心跳」把**健康**的索引
    // SIGKILL（fg100 实测：216k 文件树每轮跑到 26–28 分钟被杀，DB 一直在增长）。本客户端
    // 每个调用都有自己的超时 SIGKILL，不受看门狗保护，故在 spawn 环境里显式关掉它。
    spawnMock.mockImplementation(() => ok('done'));
    await new CliCodegraphClient('codegraph').indexAll('/repo/x');
    expect(spawnMock.mock.calls[0][2]).toMatchObject({
      env: { LC_ALL: 'C.UTF-8', CODEGRAPH_NO_WATCHDOG: '1' },
    });
  });

  it('超时：detached 起独立进程组，杀整组（-pid）且默认全量构建超时 4h；错误带最后输出', async () => {
    // `/usr/local/bin/codegraph` 是 JS shim，真身是它 fork 的平台二进制。只杀 shim 会让真身
    // 被 init 收养继续吃 I/O（fg100 实测：三个孤儿占全盘读 41%，队列深度≈16）。因此必须
    // detached 起独立进程组，超时时按负 pid 杀整组。
    // TASK-054：init/indexAll 默认 4h（不再是 30 分钟），超时错误带 stdout 尾部的最后进度。
    expect(DEFAULT_BUILD_TIMEOUT_MS).toBe(4 * 60 * 60_000);
    vi.useFakeTimers();
    const groupKill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const child = hang(4242);
    spawnMock.mockImplementation(() => child);
    const p = new CliCodegraphClient('codegraph').indexAll('/repo/x');
    const failure = expect(p).rejects.toThrow(/最后输出：.*Resolving refs 42\/100/);
    // 超时前 stdout 收到最后进度行（带 ANSI 颜色），错误里应剥离颜色并保留末尾进度
    (child.stdout as EventEmitter).emit('data', Buffer.from('\u001b[32mScanning\u001b[0m\nResolving refs 42/100'));
    await vi.advanceTimersByTimeAsync(4 * 60 * 60_000);
    await failure;
    expect(spawnMock.mock.calls[0][2]).toMatchObject({ detached: true });
    expect(groupKill).toHaveBeenCalledWith(-4242, 'SIGKILL');
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('init/indexAll：可用 buildTimeoutMs 覆盖超时（非正数回退默认）', async () => {
    vi.useFakeTimers();
    const groupKill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const child = hang(4242);
    spawnMock.mockImplementation(() => child);
    const p = new CliCodegraphClient('codegraph', { buildTimeoutMs: 1_000 }).init('/x');
    const failure = expect(p).rejects.toThrow(/超时（1000ms）/);
    await vi.advanceTimersByTimeAsync(1_000);
    await failure;
    expect(groupKill).toHaveBeenCalledWith(-4242, 'SIGKILL');

    // 非法值（0）不生效：仍使用默认 4h；推进 30 分钟不应触发（原硬编码上限已移除）
    const groupKill2 = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const child2 = hang(4244);
    spawnMock.mockImplementation(() => child2);
    const p2 = new CliCodegraphClient('codegraph', { buildTimeoutMs: 0 }).indexAll('/x');
    let done = false;
    p2.then(() => { done = true; }, () => { done = true; });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(done).toBe(false);
    expect(groupKill2).not.toHaveBeenCalledWith(-4244, 'SIGKILL');
    await vi.advanceTimersByTimeAsync(4 * 60 * 60_000 - 30 * 60_000);
    await expect(p2).rejects.toThrow(/超时（14400000ms）/);
  });

  it('非零退出错误带 stderr/stdout 尾部并去除 ANSI，供失败审计排查', async () => {
    spawnMock.mockImplementation(() => {
      const p = new EventEmitter() as ChildProcess;
      (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
      (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
      queueMicrotask(() => {
        (p.stdout as EventEmitter).emit('data', Buffer.from('\u001b[33mScanning files...\u001b[0m\nParsing 99%\n'));
        (p.stderr as EventEmitter).emit('data', Buffer.from('\u001b[31mFailed to index: boom detail\u001b[0m\n'));
        p.emit('close', 1);
      });
      return p;
    });
    await expect(new CliCodegraphClient('codegraph').indexAll('/x'))
      .rejects.toThrow(/stderr=Failed to index: boom detail.*stdout=Scanning files\.\.\. Parsing 99%/);
  });

  it('init：调用 codegraph init <dir>', async () => {
    spawnMock.mockImplementation(() => ok('init ok'));
    await new CliCodegraphClient('codegraph').init('/x');
    expect(spawnMock.mock.calls[0][1]).toEqual(['init', '/x']);
  });

  it('sync：调用 codegraph sync <dir>（不传 -q，保留底层失败 stderr；只追变更，不重建）', async () => {
    // 实测：fgv100 无变更 1.06s、fg100（216k 文件）18.63s，且持写者锁时在线查询仍 OK。
    // 不传 -q：quiet 分支会吞掉真实错误后直接 exit(1)，失败日志只剩空 stderr。
    spawnMock.mockImplementation(() => ok(''));
    await new CliCodegraphClient('codegraph').sync('/repo/x');
    expect(spawnMock.mock.calls[0][1]).toEqual(['sync', '/repo/x']);
  });

  it('sync：默认超时 4 小时，可通过 syncTimeoutMs 覆盖（每日凌晨批量任务默认窗口）', async () => {
    expect(DEFAULT_SYNC_TIMEOUT_MS).toBe(4 * 60 * 60_000);
    vi.useFakeTimers();
    const groupKill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const child = hang(4243);
    spawnMock.mockImplementation(() => child);
    const p = new CliCodegraphClient('codegraph', { syncTimeoutMs: 1_000 }).sync('/repo/x');
    const failure = expect(p).rejects.toThrow(/超时/);
    await vi.advanceTimersByTimeAsync(1_000);
    await failure;
    expect(groupKill).toHaveBeenCalledWith(-4243, 'SIGKILL');
  });

  it('sync：撞上索引写者锁 → 退避后重试一次（实测 fgv100 上会短暂撞锁，直接失败会白欠一轮）', async () => {
    vi.useFakeTimers();
    let n = 0;
    spawnMock.mockImplementation(() => (++n === 1
      ? fail('Sync could not acquire the file lock; retry when the index is available. CodeGraph database is locked by another process (PID 4361).')
      : ok('')));
    const p = new CliCodegraphClient('codegraph').sync('/repo/x');
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(p).resolves.toBeUndefined();
    expect(spawnMock).toHaveBeenCalledTimes(2);
  });

  it('sync：非锁冲突的失败不重试（参数/初始化错误重试无意义）', async () => {
    spawnMock.mockImplementation(() => fail('CodeGraph not initialized in /x'));
    await expect(new CliCodegraphClient('codegraph').sync('/x')).rejects.toThrow(/not initialized/);
    expect(spawnMock).toHaveBeenCalledTimes(1);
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
