import { describe, expect, it, vi } from 'vitest';
import { planReviewerSync, sameIdSet, syncReviewerSubscriptions, syncReviewerSubscriptionsSafe } from './reviewer-subscriptions';

describe('planReviewerSync 四象限', () => {
  const links = (rows: Array<[number, boolean]>) => rows.map(([userId, ownsSubscription]) => ({ userId, ownsSubscription }));

  it('新进者：无订阅 → toSubscribe；自建订阅 → toLinkOnly', () => {
    // 新进者 = 无映射行（brief 原稿此处给 9 塞了 links([[9,true]])，与「新进者」及同文件
    // 「留任者不动」（5 有映射、在名单 → 四桶皆空）矛盾；按函数 doc 注释「目标集里没映射的」为准修正夹具）
    expect(planReviewerSync(links([]), [8], [8, 9])).toEqual({
      toSubscribe: [9], toLinkOnly: [8], toUnsubscribe: [], toUnlinkOnly: [],
    });
  });
  it('移出者：owns=true → toUnsubscribe；owns=false → toUnlinkOnly', () => {
    expect(planReviewerSync(links([[7, true], [8, false]]), [], [])).toEqual({
      toSubscribe: [], toLinkOnly: [], toUnsubscribe: [7], toUnlinkOnly: [8],
    });
  });
  it('留任者不动；输出各桶升序', () => {
    expect(planReviewerSync(links([[5, true]]), [], [5, 3, 4])).toEqual({
      toSubscribe: [3, 4], toLinkOnly: [], toUnsubscribe: [], toUnlinkOnly: [],
    });
  });
});

describe('sameIdSet', () => {
  it('null==null true；null 与 [] 是两个语义（false）', () => {
    expect(sameIdSet(null, null)).toBe(true);
    expect(sameIdSet(undefined, null)).toBe(true);
    expect(sameIdSet(null, [])).toBe(false);
    expect(sameIdSet([], null)).toBe(false);
  });
  it('集合等价（顺序/重复无关），长度不同 false', () => {
    expect(sameIdSet([1, 2], [2, 1, 1])).toBe(true);
    expect(sameIdSet([1, 2], [1, 3])).toBe(false);
  });
});

describe('syncReviewerSubscriptions（内存 fake）', () => {
  /** fake：维护 links 行 {user_id, owns_subscription, source} 与 空 pattern 订阅行 set */
  function makeFake(init: { links: Array<[number, boolean]>; selfSubs: number[] }) {
    const links = new Map(init.links);
    const subs = new Set(init.selfSubs);
    const log: string[] = [];
    const exec = async (sql: string, params: unknown[] = []): Promise<unknown> => {
      // 路由键取自服务实际 SQL 原文；DELETE 与 SELECT 同含「FROM reviewer_subscription_links」，
      // 故 SELECT 键必须带上列清单前缀，否则 DELETE 会被这里遮蔽成查询（删除永不生效）
      if (sql.includes('SELECT user_id, owns_subscription FROM reviewer_subscription_links')) {
        return [...links].map(([user_id, owns_subscription]) => ({ user_id, owns_subscription }));
      }
      if (sql.includes('FROM subscriptions WHERE project_id')) {
        return [...subs].map((user_id) => ({ user_id }));
      }
      // 并集口径（5.1）新增的两个收敛输入：单面场景夹具恒为「无路由、名单未配置」⇒ 并集=本面
      if (sql.includes('FROM review_routes WHERE project_id')) return [];
      if (sql.includes('FROM projects WHERE id=$1')) return [{ default_reviewer_ids: null }];
      if (sql.startsWith('INSERT INTO subscriptions')) { subs.add(params[0] as number); log.push(`sub+${params[0]}`); return; }
      if (sql.startsWith('DELETE FROM subscriptions')) { subs.delete(params[0] as number); log.push(`sub-${params[0]}`); return; }
      if (sql.includes('ON CONFLICT (project_id, user_id) DO UPDATE')) {
        links.set(params[1] as number, params[3] as boolean); log.push(`link=${params[1]}:${params[3]}`); return;
      }
      if (sql.startsWith('DELETE FROM reviewer_subscription_links')) { links.delete(params[1] as number); log.push(`link-${params[1]}`); return; }
      throw new Error(`fake 未路由的 SQL：${sql.slice(0, 60)}`);
    };
    const ds = {
      query: exec,
      transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>) => fn({ query: exec }),
    } as never;
    const snapshot = () => ({ links: [...links.entries()].sort(), subs: [...subs].sort() });
    return { ds, log, snapshot };
  }

  it('幂等：同一名单连跑两次，第二次状态快照不变（断言只钉状态，不钉写动作次数）', async () => {
    const f = makeFake({ links: [], selfSubs: [] });
    await syncReviewerSubscriptions(f.ds as never, 1, [7, 8], 'list');
    const s1 = f.snapshot();
    await syncReviewerSubscriptions(f.ds as never, 1, [7, 8], 'list');
    expect(f.snapshot()).toEqual(s1);
  });
  it('自建订阅只记映射 owns=false，移出后订阅行保留', async () => {
    const f = makeFake({ links: [], selfSubs: [8] });
    await syncReviewerSubscriptions(f.ds as never, 1, [8], 'route');
    expect(f.snapshot().links).toEqual([[8, false]]);
    await syncReviewerSubscriptions(f.ds as never, 1, [], 'route');
    expect(f.snapshot().subs).toEqual([8]);          // 自建订阅永不误删
    expect(f.snapshot().links).toEqual([]);          // 映射行删除
  });
  it('safe 形态吞错并 warn，不向调用方抛', async () => {
    const broken = { transaction: async () => { throw new Error('db down'); } } as never;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(syncReviewerSubscriptionsSafe(broken, 1, [7], 'list')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
