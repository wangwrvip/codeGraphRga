import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { killTree } from './kill-tree';

function fakeChild(pid?: number): ChildProcess & { kill: ReturnType<typeof vi.fn> } {
  return { pid, kill: vi.fn() } as unknown as ChildProcess & { kill: ReturnType<typeof vi.fn> };
}

describe('killTree：超时必须杀整棵进程树，而不只是直接子进程', () => {
  afterEach(() => vi.restoreAllMocks());

  it('POSIX：按进程组杀（负 pid），而不是只杀 shim', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const child = fakeChild(4242);
    killTree(child);
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL');
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('进程组已不存在（ESRCH）→ 回退杀直接子进程', () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    });
    const child = fakeChild(4242);
    killTree(child);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('win32 不支持负 pid 进程组 → 直接杀子进程', () => {
    const orig = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
      const child = fakeChild(4242);
      killTree(child);
      expect(kill).not.toHaveBeenCalled();
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    } finally {
      Object.defineProperty(process, 'platform', { value: orig, configurable: true });
    }
  });

  it('没有 pid（spawn 失败前的竞态）→ 直接杀子进程', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const child = fakeChild(undefined);
    killTree(child);
    expect(kill).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });
});
