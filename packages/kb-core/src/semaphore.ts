/** 简单计数信号量：design doc 第 7 节"api 侧对同项目查询并发 ≤3，防用户狂点打满子进程" */
export class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try { return await fn(); } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

export function createProjectSemaphores(max = 3) {
  const map = new Map<number, Semaphore>();
  return {
    run<T>(projectId: number, fn: () => Promise<T>): Promise<T> {
      let s = map.get(projectId);
      if (!s) { s = new Semaphore(max); map.set(projectId, s); }
      return s.run(fn);
    },
  };
}
