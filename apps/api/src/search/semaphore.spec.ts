import { describe, expect, it } from 'vitest';
import { createProjectSemaphores, Semaphore } from './semaphore';

describe('Semaphore：同项目 CLI 查询并发 ≤3', () => {
  it('超发排队：并发峰值不超过 max', async () => {
    const s = new Semaphore(3);
    let active = 0; let peak = 0;
    const task = async (n: number) => s.run(async () => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, n));
      active--;
      return n;
    });
    await Promise.all([task(10), task(10), task(10), task(1), task(1)]);
    expect(peak).toBe(3);
  });

  it('按项目隔离：项目 A 打满不影响项目 B', async () => {
    const reg = createProjectSemaphores(1);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let bDone = false;
    const a = reg.run(1, () => gate.then(() => 'a'));
    const b = reg.run(2, async () => { bDone = true; return 'b'; });
    await new Promise((r) => setTimeout(r, 20));
    expect(bDone).toBe(true);   // 项目 1 被闸住，项目 2 不受影响
    release();
    await Promise.all([a, b]);
  });
});
