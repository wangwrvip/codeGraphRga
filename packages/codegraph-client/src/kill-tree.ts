import type { ChildProcess } from 'node:child_process';

/**
 * 杀掉整棵进程树，而不只是直接子进程。
 *
 * 背景：`codegraph` 是 npm 包装器（/usr/local/bin/codegraph 是 JS shim），它会再 fork 出真正的
 * 平台二进制。`child.kill()` 只杀得到 shim，真身被 init 收养后继续跑、继续吃 I/O——fg100 实测
 * 三个这样的孤儿占全盘读 41%，把 docker build 卡死 15 分钟。配合 spawn 时的 `detached: true`
 * （让子进程成为独立进程组组长），这里用负 pid 把整组一起杀掉。
 *
 * win32 不支持负 pid 进程组；pid 缺失（spawn 失败竞态）或进程组已不存在（ESRCH）时，
 * 回退到只杀直接子进程。
 */
export function killTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGKILL'): void {
  const pid = child.pid;
  if (process.platform !== 'win32' && typeof pid === 'number' && pid > 0) {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // ESRCH（进程组已不存在）/ EPERM 等：回退到直接杀子进程
    }
  }
  child.kill(signal);
}
