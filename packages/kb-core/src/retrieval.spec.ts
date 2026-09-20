import { describe, expect, it, vi } from 'vitest';
import type { ImpactRef, SearchHit, SymbolRef } from '@kb/codegraph-client';
import { FtsUnavailableError } from './fts';
import { assertIndexReady, IndexNotReadyError, Retrieval, toHitDto } from './retrieval';

/**
 * retrieval.ts 检索核用例（T3，自 api SearchService 抽取）：fake cg 记录调用，真 Semaphore
 * 不 mock 时间。toHitDto / assertIndexReady 是 api 侧 DTO 与 409 契约的唯一出口（§3）；
 * 信号量语义（每项目 ≤maxPerProject、项目间不互斥）除随迁的 semaphore.spec.ts 外，
 * 在 Retrieval 层再钉一条「调用确实到达 cg.query」的接线断言。
 */

/** fake codegraph 客户端：与 Pick<CodegraphQueryClient, 'query'|'callers'|'callees'|'impact'> 同构 */
function makeCg() {
  return {
    query: vi.fn(async () => [] as SearchHit[]),
    callers: vi.fn(async () => [] as SymbolRef[]),
    callees: vi.fn(async () => [] as SymbolRef[]),
    impact: vi.fn(async () => [] as ImpactRef[]),
  };
}

describe('toHitDto：hit→DTO 映射唯一出口（buildBrowseUrl 三元定位链接）', () => {
  it('ctx 为 surveillance/fgv100 → url 形如 /browse/surveillance/fgv100/<path>#L<line>', () => {
    expect(
      toHitDto({ productSlug: 'surveillance', projectSlug: 'fgv100' }, 'picStore_DISK', 'method', 'libStore/StorePicMgr.c', 513),
    ).toEqual({
      name: 'picStore_DISK',
      kind: 'method',
      path: 'libStore/StorePicMgr.c',
      line: 513,
      url: '/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513',
    });
  });
});

describe('assertIndexReady：统一就绪判定（非 ready 抛 IndexNotReadyError，api 映射 409）', () => {
  it("index_status='ready' 不抛", () => {
    expect(() => assertIndexReady({ index_status: 'ready' })).not.toThrow();
  });

  it("index_status='indexing' 抛 IndexNotReadyError", () => {
    expect(() => assertIndexReady({ index_status: 'indexing' })).toThrow(IndexNotReadyError);
  });
});

describe('Retrieval：信号量（每项目 ≤maxPerProject、项目间不互斥）包裹 CLI', () => {
  it('symbolSearch 走信号量：同项目第 4 个并发挂起（未到达 cg.query），项目间不互斥', async () => {
    const cg = makeCg();
    const gates: Array<() => void> = [];
    cg.query.mockImplementation(
      () => new Promise<SearchHit[]>((resolve) => { gates.push(() => resolve([])); }),
    );
    const r = new Retrieval(cg, 3);

    const same = [r.symbolSearch(1, '/w', 'a', 10), r.symbolSearch(1, '/w', 'b', 10), r.symbolSearch(1, '/w', 'c', 10)];
    const fourth = r.symbolSearch(1, '/w', 'd', 10);   // 同项目第 4 个：必须排队
    const other = r.symbolSearch(2, '/w', 'e', 10);    // 项目 2：不受项目 1 打满影响
    await new Promise((resolve) => setTimeout(resolve, 0));   // 真 Semaphore：不 mock 时间

    // gates 里只有「真正进入 fn（到达 cg.query）」的调用：前 3 个（项目 1）+ 项目 2 的 1 个；
    // 第 4 个仍在信号量上等待，证明它没到 cg.query。
    expect(gates.length).toBe(4);

    for (const fn of gates.splice(0)) fn();
    await new Promise((resolve) => setTimeout(resolve, 0));   // 第 4 个此时才获准进入
    for (const fn of gates.splice(0)) fn();
    await Promise.all([...same, fourth, other]);
    expect(cg.query).toHaveBeenCalledTimes(5);
  });

  it('impact 透传 depth：默认 { depth: 2 }，显式值原样传', async () => {
    const cg = makeCg();
    const r = new Retrieval(cg);
    await r.impact(1, '/w', 'symA');
    expect(cg.impact).toHaveBeenCalledWith('/w', 'symA', { depth: 2 });
    await r.impact(1, '/w', 'symA', 3);
    expect(cg.impact).toHaveBeenCalledWith('/w', 'symA', { depth: 3 });
  });

  it('callers/callees 透传到同名客户端方法（共享同一信号量池）', async () => {
    const cg = makeCg();
    const r = new Retrieval(cg);
    await r.callers(1, '/w', 'symB', 5);
    expect(cg.callers).toHaveBeenCalledWith('/w', 'symB', { limit: 5 });
    await r.callees(1, '/w', 'symB', 7);
    expect(cg.callees).toHaveBeenCalledWith('/w', 'symB', { limit: 7 });
  });

  it('fullTextSearch：索引库打不开 → FtsUnavailableError 原样上抛（api 映射 409）', () => {
    const r = new Retrieval(makeCg());
    expect(() => r.fullTextSearch(1, '/nonexistent-kb-core-t3/idx.db', 'q', 5)).toThrow(FtsUnavailableError);
  });
});
