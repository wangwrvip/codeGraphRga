import type { DataSource } from 'typeorm';
import { logWarn } from '@kb/shared';

export type ReviewerSource = 'list' | 'route';
export interface LinkRow { userId: number; ownsSubscription: boolean }
export interface ReviewerSyncPlan {
  toSubscribe: number[]; toLinkOnly: number[]; toUnsubscribe: number[]; toUnlinkOnly: number[];
}

/** 四象限（Design §4.2）：目标集里没映射的 → 补订或只记映射；映射里不在目标集的 →
 *  owns=true 连订阅一起删、owns=false 只删映射（用户自建永不误删）。 */
export function planReviewerSync(links: LinkRow[], selfSubscribedIds: number[], targetIds: number[]): ReviewerSyncPlan {
  const owns = new Map(links.map((l) => [l.userId, l.ownsSubscription]));
  const selfSet = new Set(selfSubscribedIds);
  const targets = new Set(targetIds);
  const plan: ReviewerSyncPlan = { toSubscribe: [], toLinkOnly: [], toUnsubscribe: [], toUnlinkOnly: [] };
  for (const id of targets) {
    if (!owns.has(id)) (selfSet.has(id) ? plan.toLinkOnly : plan.toSubscribe).push(id);
  }
  for (const [userId, isOwner] of owns) {
    if (!targets.has(userId)) (isOwner ? plan.toUnsubscribe : plan.toUnlinkOnly).push(userId);
  }
  const asc = (a: number, b: number): number => a - b;
  plan.toSubscribe.sort(asc); plan.toLinkOnly.sort(asc); plan.toUnsubscribe.sort(asc); plan.toUnlinkOnly.sort(asc);
  return plan;
}

/** null 与 [] 是两个语义：名单从「未配置」到「清空」也是实际变化 */
export function sameIdSet(a: number[] | null | undefined, b: number[] | null | undefined): boolean {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) return aNull === bNull;
  const sa = new Set(a as number[]);
  const sb = new Set(b as number[]);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

/** 现存路由规则成员并集（路由保存先落库，这里读到的即保存后状态）。 */
async function routeMembersOf(
  mgr: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, projectId: number,
): Promise<number[]> {
  const rows = (await mgr.query(
    `SELECT reviewer_ids FROM review_routes WHERE project_id=$1`, [projectId],
  )) as Array<{ reviewer_ids: number[] | null }>;
  return rows.flatMap((r) => r.reviewer_ids ?? []);
}

/** 项目当前默认评审名单（未配置 → 空集）。 */
async function defaultListOf(
  mgr: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, projectId: number,
): Promise<number[]> {
  const rows = (await mgr.query(
    `SELECT default_reviewer_ids FROM projects WHERE id=$1`, [projectId],
  )) as Array<{ default_reviewer_ids: number[] | null }>;
  return rows[0]?.default_reviewer_ids ?? [];
}

export async function syncReviewerSubscriptions(
  ds: DataSource, projectId: number, reviewerIds: number[], source: ReviewerSource,
): Promise<void> {
  // 本面集合（本次保存面）：source 刷新只作用于它；删留判定用两面并集（见下）。
  const face = [...new Set(reviewerIds)];
  await ds.transaction(async (mgr) => {
    // 不变式（5.1 审查 IMPORTANT）：被自动订阅 ⇔ 在「默认名单 ∪ 任一现存路由规则成员」。
    // 四象限的删留判定必须取两面并集——只看本面会把「仅在另一面」的成员当移出者，
    // 连订阅带映射误删（保存路由删掉仅在默认名单者的订阅，反向同理）：
    // - source='list'：并上全部现存路由成员（PUT 路由先落库，此处读到的即保存后状态）；
    // - source='route'：并上项目当前 default_reviewer_ids。
    const other = source === 'list' ? await routeMembersOf(mgr, projectId) : await defaultListOf(mgr, projectId);
    const targets = [...new Set([...face, ...other])];
    const linkRows = (await mgr.query(
      `SELECT user_id, owns_subscription FROM reviewer_subscription_links WHERE project_id=$1`, [projectId],
    )) as Array<{ user_id: number; owns_subscription: boolean }>;
    const selfRows = (await mgr.query(
      `SELECT user_id FROM subscriptions WHERE project_id=$1 AND path_pattern=''`, [projectId],
    )) as Array<{ user_id: number }>;
    const links = linkRows.map((r) => ({ userId: r.user_id, ownsSubscription: r.owns_subscription }));
    const plan = planReviewerSync(links, selfRows.map((r) => r.user_id), targets);
    for (const uid of plan.toSubscribe) {
      await mgr.query(
        `INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1,$2,'') ON CONFLICT DO NOTHING`,
        [uid, projectId],
      );
      await upsertLink(mgr, projectId, uid, source, true);
    }
    for (const uid of plan.toLinkOnly) await upsertLink(mgr, projectId, uid, source, false);
    // 留任者（映射行已在且仍在**本面**）：四象限不涉及、订阅状态一律不动，仅刷新 source（后写胜出）。
    // 只遍历本面集合——来自另一面的成员映射行保持原样（不删、不改 source、不动订阅）。
    // owns_subscription 沿用存量——自建订阅者恒保持 false，之后被移出才只会删映射、不误删订阅。
    const ownsOf = new Map(links.map((l) => [l.userId, l.ownsSubscription]));
    for (const uid of face) {
      const own = ownsOf.get(uid);
      if (own !== undefined) await upsertLink(mgr, projectId, uid, source, own);
    }
    for (const uid of plan.toUnsubscribe) {
      await mgr.query(`DELETE FROM subscriptions WHERE user_id=$1 AND project_id=$2 AND path_pattern=''`, [uid, projectId]);
      await mgr.query(`DELETE FROM reviewer_subscription_links WHERE project_id=$1 AND user_id=$2`, [projectId, uid]);
    }
    for (const uid of plan.toUnlinkOnly) {
      await mgr.query(`DELETE FROM reviewer_subscription_links WHERE project_id=$1 AND user_id=$2`, [projectId, uid]);
    }
  });
}

async function upsertLink(
  mgr: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  projectId: number, userId: number, source: ReviewerSource, owns: boolean,
): Promise<void> {
  await mgr.query(
    `INSERT INTO reviewer_subscription_links (project_id, user_id, source, owns_subscription) VALUES ($1,$2,$3,$4)
     ON CONFLICT (project_id, user_id) DO UPDATE SET source = EXCLUDED.source, owns_subscription = EXCLUDED.owns_subscription`,
    [projectId, userId, source, owns],
  );
}

/** 保存面专用：同步失败只告警，不阻塞设置保存（D5） */
export async function syncReviewerSubscriptionsSafe(
  ds: DataSource, projectId: number, reviewerIds: number[], source: ReviewerSource,
): Promise<void> {
  try {
    await syncReviewerSubscriptions(ds, projectId, reviewerIds, source);
  } catch (e) {
    logWarn('reviewer-subscriptions', `项目 ${projectId} 的评审人自动订阅同步失败（不阻塞保存）：${e instanceof Error ? e.message : String(e)}`);
  }
}
