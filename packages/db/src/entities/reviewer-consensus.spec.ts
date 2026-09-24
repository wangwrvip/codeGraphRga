import { describe, expect, it } from 'vitest';
import { beforeAll } from 'vitest';
import { DataSource } from 'typeorm';
import { ReviewVerdictEntity } from './review-verdict.entity';
import { ReviewerSubscriptionLinkEntity } from './reviewer-subscription-link.entity';

// 元数据级断言：不起连接，只校验装饰器落出的 schema 形状与 Design §2 SQL 逐字一致
const ds = new DataSource({
  type: 'postgres',
  entities: [ReviewVerdictEntity, ReviewerSubscriptionLinkEntity],
});

// typeorm 0.3.x 的 entityMetadatasMap 仅在 initialize() 内构建；不起连接时须显式
// 调 buildMetadatas()（即 initialize 中构建元数据的同一步，纯内存、零网络）
beforeAll(async () => {
  await (ds as unknown as { buildMetadatas: () => Promise<void> }).buildMetadatas();
});

describe('reviewer-consensus 实体元数据', () => {
  it('review_verdicts 表名与列名', () => {
    const m = ds.getMetadata(ReviewVerdictEntity);
    expect(m.tableName).toBe('review_verdicts');
    expect(m.columns.map((c) => c.databaseName).sort()).toEqual(
      ['created_at', 'id', 'review_id', 'user_id', 'verdict'].sort(),
    );
  });
  it('唯一约束 (review_id,user_id) + 普通索引 review_id', () => {
    const m = ds.getMetadata(ReviewVerdictEntity);
    const uniq = m.indices.find((i) => i.isUnique); // typeorm 0.3.x 字段名为 isUnique
    expect(uniq?.columns.map((c) => c.databaseName)).toEqual(['review_id', 'user_id']);
    const idx = m.indices.find((i) => !i.isUnique);
    expect(idx?.columns.map((c) => c.databaseName)).toEqual(['review_id']);
  });
  it('verdict varchar(16)；reviewer_subscription_links 形状', () => {
    // typeorm 元数据把 length 规范化为字符串
    expect(ds.getMetadata(ReviewVerdictEntity).findColumnWithDatabaseName('verdict')?.length).toBe('16');
    const m = ds.getMetadata(ReviewerSubscriptionLinkEntity);
    expect(m.tableName).toBe('reviewer_subscription_links');
    expect(m.findColumnWithDatabaseName('source')?.length).toBe('8');
    const owns = m.findColumnWithDatabaseName('owns_subscription');
    expect(owns?.type).toBe('boolean');
    expect(String(owns?.default)).toContain('true');
  });
});
