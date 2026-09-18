import { matchAny } from '@kb/shared';

/**
 * 订阅行（`subscriptions` 表的最小投影：id 与 project_id 在查询时已按项目过滤掉）。
 * `pathPattern` 为空串 = 订阅整个项目。
 */
export interface SubscriptionRow {
  userId: number;
  pathPattern: string;
}

/**
 * 从订阅行里挑出本批次该通知的收件人（design §3.3）：
 * 批次内**任一** revision 的**任一**变更文件命中订阅 pattern 即入选；
 * 同一用户命中多条订阅只出现一次（按 userId 去重，保持首次出现的顺序）。
 *
 * glob 语义与评审路由共用同一个匹配器（`@kb/shared` 的 matchAny）。
 * 收件人顺序即入参顺序，便于调用方与审计日志对照。
 */
export function selectSubscribers(subs: SubscriptionRow[], changedFilesByRev: string[][]): number[] {
  // 聚合单位是「一次 watch 批次」，故订阅过滤看的是批次内的全部变更文件
  const changedFiles = changedFilesByRev.flat();
  const selected: number[] = [];
  const seen = new Set<number>();

  for (const sub of subs) {
    if (seen.has(sub.userId)) continue;
    if (matchAny(sub.pathPattern ?? '', changedFiles)) {
      seen.add(sub.userId);
      selected.push(sub.userId);
    }
  }
  return selected;
}
