import { describe, expect, it, vi } from 'vitest';
import type { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import type { SvnClient } from '@kb/svn-client';
import type { AiReviewJobData, ReviewTimeoutJobData } from '@kb/shared';
import { ReviewProcessor } from './review.processor';
import type { NotifyProcessor } from '../notify/notify.processor';

/**
 * 真实 FGV100 形态的 svn_url：**项目目录本身**（分支 URL，不是仓库根）。
 * 而 `svn log` 落进 `commits.changed_files` 的路径是**仓库根锚定**的 `/trunk/...`（FGV100 dev 库实测）。
 * 这两个坐标系不一致，正是 T20 暴露的跨任务接缝：不归一则路由 pattern 永不命中，指派静默回落到默认评审人。
 */
const SVN_URL = 'https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple';
/** 仓库根锚定的改动路径（项目段 `projectMixmultiple` 只是路径中间的一段） */
const REPO_ANCHORED = '/trunk/NVR_APP/branches/projectMixmultiple/libStore/StorePicMgr.c';

interface DsScript {
  project?: Array<Record<string, unknown>>;
  routes?: Array<Record<string, unknown>>;
  commits?: Array<Record<string, unknown>>;
  /** INSERT INTO reviews 命中唯一约束（RETURNING 空）→ existing 分支（ensureFiles 的重放场景） */
  conflict?: boolean;
  /** existing 分支反查 reviews 拿到的行（含 reviewState 的复合查询，共用此脚本） */
  existingReview?: Array<Record<string, unknown>>;
  /** countReviewFiles 的返回值（ensureFiles 据此决定要不要补拉） */
  reviewFileCount?: number;
}

/**
 * 脚本化 DataSource：只认本处理器会发的那几条 SQL，其余一律抛错——未脚本化的查询是**测试失效**
 * 而不是静默返回空数组（否则新加的查询会表现为「查不到数据」而不是「没断言到」，与
 * notify.processor.spec 的既有纪律同款）。
 *
 * `order` 记录跨依赖的副作用顺序（reviews 落库 / 文件落库 / 超时 / 通知 / AI 入队），
 * 供「storeFiles 必须先于 enqueueAi」一类时序断言用。
 */
function makeDs(script: DsScript, order?: string[]) {
  /** 捕获 INSERT INTO reviews 的实参：指派结果就是本组用例要断言的真值 */
  const inserted: Array<{ revision: unknown; assignees: unknown; defaultReviewers: unknown; aiState: unknown }> = [];
  /** 捕获 INSERT INTO review_files（变更文件落库面） */
  const fileInserts: Array<{ sql: string; params: unknown[] }> = [];
  /** 捕获 INSERT INTO sync_events（writeAudit：落库成功 ok / 失败 files-store-failed） */
  const audits: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (/INSERT INTO review_files/i.test(sql)) {
      fileInserts.push({ sql, params });
      order?.push('review-files');
      return [];
    }
    if (/INSERT INTO sync_events/i.test(sql)) {
      audits.push({ sql, params });
      return [];
    }
    if (/INSERT INTO reviews/i.test(sql)) {
      inserted.push({
        revision: params[1],
        assignees: params[2],
        defaultReviewers: params[3],
        aiState: params[4],
      });
      if (script.conflict) return []; // ON CONFLICT DO NOTHING 不 RETURNING → existing 分支
      order?.push('reviews-insert');
      return [{ id: inserted.length }];
    }
    if (/FROM review_files/i.test(sql)) return [{ n: script.reviewFileCount ?? 0 }];
    if (/FROM reviews/i.test(sql)) return script.existingReview ?? [];
    if (/FROM projects/i.test(sql)) return script.project ?? [];
    if (/FROM review_routes/i.test(sql)) return script.routes ?? [];
    if (/FROM commits/i.test(sql)) return script.commits ?? [];
    throw new Error(`未脚本化的 SQL（测试夹具需要补一条分支）：${sql}`);
  });
  const ds = {
    query,
    // insertPlan 的分块 INSERT 走事务管理器；夹具直通（回滚语义由 PG 保证，真实回滚不需要在这里模拟）
    transaction: async (fn: (tm: { query: typeof query }) => Promise<void>) => fn({ query }),
    // storeReviewFiles 经实体仓库读项目行（svnUrl / 凭据密文）；匿名项目 credEnc=null
    getRepository: () => ({ findOneBy: async () => ({ id: 1, svnUrl: SVN_URL, credEnc: null }) }),
  } as unknown as DataSource;
  return { ds, inserted, fileInserts, audits, query };
}

/** projects 行投影（列名与 `ReviewProcessor.project()` 的 SELECT 对齐） */
const projectRow = (over: Record<string, unknown> = {}) => ({
  id: 1,
  name: '监控平台',
  svn_url: SVN_URL,
  auto_review: true,
  default_reviewer_ids: [9],
  review_timeout_hours: null,
  review_escalate_hours: null,
  ai_review_enabled: false,
  ai_engine: 'llm-rag',
  ...over,
});

const routeRow = (pattern: string, reviewerIds: number[], priority = 10) => ({
  pattern,
  reviewer_ids: reviewerIds,
  priority,
});

const fakeNotify = (order?: string[]) => {
  const notifyUsers = vi.fn(async () => {
    order?.push('notify');
    return { subscribers: 0, pushed: 0, fallbackInbox: 0, quiet: false, failures: [] };
  });
  return { notifyUsers, notify: { notifyUsers } as unknown as NotifyProcessor };
};

const fakeTimeoutQueue = (order?: string[]) => {
  // getJob：existing 分支的 ensureTimeoutJobs 要查 delayed job 存在性（查不到才补排）
  const q = {
    add: vi.fn(async () => {
      order?.push('timeout');
      return {};
    }),
    getJob: vi.fn(async () => undefined),
  };
  return q as unknown as Queue<ReviewTimeoutJobData>;
};

/** 默认假 svn：拉回空 diff（解析出零文件 → 不 INSERT 文件行；不关心落库面的既有用例零打扰） */
const fakeSvn = () => ({ diffRaw: vi.fn(async () => Buffer.alloc(0)) }) as unknown as SvnClient;

function makeProcessor(
  script: DsScript,
  over: { aiQueue?: Queue<AiReviewJobData> | null; svn?: SvnClient } = {},
) {
  const order: string[] = [];
  const fake = makeDs(script, order);
  const { notify, notifyUsers } = fakeNotify(order);
  const timeoutQueue = fakeTimeoutQueue(order);
  // 包一层 add 只为往 order 里记「AI 入队」事件；调用断言仍打在测试传入的原 mock 上
  const rawAi = over.aiQueue ?? null;
  const aiQueue = rawAi
    ? ({
        add: (...args: Parameters<Queue<AiReviewJobData>['add']>) => {
          order.push('ai');
          return rawAi.add(...args);
        },
      } as unknown as Queue<AiReviewJobData>)
    : null;
  const processor = new ReviewProcessor({
    ds: fake.ds,
    notify,
    timeoutQueue,
    aiQueue,
    svn: over.svn ?? fakeSvn(),
    // 匿名项目（credEnc=null）用不上 cipher；落库失败路径与 cipher 无关
    cipher: null,
  });
  return { processor, notifyUsers, timeoutQueue, order, ...fake };
}

/**
 * 路由的**输入坐标系**（T20 审查 I-2）：`changed_files` 落库的是 svn log 的仓库根锚定路径，
 * 而 `review_routes.pattern` 是管理端按「项目相对路径」写的。`ReviewProcessor.changedFiles()`
 * 必须先把前者归一成后者，否则规则永不命中、指派静默回落到项目默认评审人。
 *
 * 本组用例的夹具**按真实形态**给：svn_url = 项目目录（分支 URL），changed_files = `/trunk/...`。
 * 若把 `changedFiles()` 里的 `toProjectRelativePath` 去掉，第一条立刻变红（见 T20 报告的两次输出）。
 */
describe('ReviewProcessor.changedFiles：路由输入必须归一成项目相对路径', () => {
  it('仓库根锚定的 changed_files + 项目相对 pattern → 规则命中（不归一则静默回落默认评审人）', async () => {
    const { processor, inserted } = makeProcessor({
      project: [projectRow()],
      routes: [routeRow('libStore/**', [7])],
      commits: [{ changed_files: [REPO_ANCHORED] }],
    });

    const r = await processor.runBatch(1, [101], 'b-1');

    expect(r).toEqual({ created: [1], existing: [], skipped: false });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ revision: 101, assignees: [7], defaultReviewers: [9] });
  });

  it('命中规则时指派通知发给规则指定人（link 指向该评审）', async () => {
    const { processor, notifyUsers } = makeProcessor({
      project: [projectRow()],
      routes: [routeRow('libStore/**', [7])],
      commits: [{ changed_files: [REPO_ANCHORED] }],
    });

    await processor.runBatch(1, [101], 'b-2');

    expect(notifyUsers).toHaveBeenCalledTimes(1);
    expect(notifyUsers.mock.calls[0][0]).toBe(1);
    expect(notifyUsers.mock.calls[0][1]).toEqual([7]);
    expect(notifyUsers.mock.calls[0][3]).toBe('/reviews/1');
  });

  it('对照组：路径确实不在任何规则下 → 回落项目默认评审人（证明上一条来自匹配，而不是「恒命中」）', async () => {
    const { processor, inserted } = makeProcessor({
      project: [projectRow()],
      routes: [routeRow('libStore/**', [7])],
      commits: [{ changed_files: ['/trunk/other/libStore/../driver/a.c'] }],
    });

    await processor.runBatch(1, [101], 'b-3');

    expect(inserted[0].assignees).toEqual([9]);
  });

  it('越界文件不被误剥：别的分支下的同名目录仍算「项目外路径」，不命中项目内 pattern', async () => {
    const { processor, inserted } = makeProcessor({
      project: [projectRow()],
      routes: [routeRow('libStore/**', [7])],
      commits: [{ changed_files: ['/trunk/NVR_APP/branches/otherBranch/libStore/x.c'] }],
    });

    await processor.runBatch(1, [101], 'b-4');

    // 路径里没有项目段 ⇒ toProjectRelativePath 原样返回 ⇒ 不该被剥成项目内路径
    expect(inserted[0].assignees).toEqual([9]);
  });

  it('项目相对形态的 changed_files 仍原样可用（归一是幂等的，老夹具/老数据不受影响）', async () => {
    const { processor, inserted } = makeProcessor({
      project: [projectRow()],
      routes: [routeRow('libStore/**', [7])],
      commits: [{ changed_files: ['libStore/StorePicMgr.c'] }],
    });

    await processor.runBatch(1, [101], 'b-5');

    expect(inserted[0].assignees).toEqual([7]);
  });
});

/**
 * 变更文件落库接线：created 分支 storeFiles / existing 分支 ensureFiles。
 * 时序约束「落库先于 enqueueAi」是架构性的——AI 初审的 diff 取数是 cached-first，
 * 直接读本批落下的 review_files 行；如果顺序倒了，AI 会与人工看到不同的 diff。
 */
describe('ReviewProcessor.storeFiles/ensureFiles：变更文件落库接线', () => {
  /** 最小合法 unified diff（一个文件、一个 hunk、一行改动） */
  const DIFF = () =>
    Buffer.from(
      [
        'Index: libStore/a.c',
        '===================================================================',
        '--- libStore/a.c\t(revision 100)',
        '+++ libStore/a.c\t(revision 101)',
        '@@ -1 +1 @@',
        '-old',
        '+new',
      ].join('\n'),
    );

  it('created 分支：落库先于超时/通知/AI 入队，diff 区间是 rev-1:rev', async () => {
    const aiAdd = vi.fn(async () => ({}));
    const diffRaw = vi.fn(async () => DIFF());
    const { processor, order, fileInserts } = makeProcessor(
      { project: [projectRow({ ai_review_enabled: true })] },
      { aiQueue: { add: aiAdd } as unknown as Queue<AiReviewJobData>, svn: { diffRaw } as unknown as SvnClient },
    );

    const r = await processor.runBatch(1, [101], 'b-f1');

    expect(r.created).toEqual([1]);
    expect(diffRaw).toHaveBeenCalledWith(SVN_URL, 100, 101, undefined);
    expect(fileInserts).toHaveLength(1);
    expect(String(fileInserts[0].params[7])).toContain('"t":"+"'); // hunks 以 jsonb 参数落入
    const at = (k: string) => order.indexOf(k);
    expect(at('reviews-insert')).toBeGreaterThanOrEqual(0);
    expect(at('review-files')).toBeGreaterThan(at('reviews-insert'));
    expect(at('review-files')).toBeLessThan(at('timeout'));
    expect(at('review-files')).toBeLessThan(at('notify'));
    expect(at('review-files')).toBeLessThan(at('ai'));
    expect(aiAdd).toHaveBeenCalledWith('ai-review', { reviewId: 1 }, { removeOnComplete: true });
  });

  it('svn 拉取失败不阻塞评审创建：评审照建、不落文件行、写 files-store-failed 审计、指派通知照发', async () => {
    const diffRaw = vi.fn(async () => {
      throw new Error('E230001 连接失败');
    });
    const { processor, inserted, fileInserts, audits, notifyUsers } = makeProcessor(
      { project: [projectRow()] },
      { svn: { diffRaw } as unknown as SvnClient },
    );

    const r = await processor.runBatch(1, [101], 'b-f2');

    // 评审是成立条件，diff 只是增强面：拉不动 svn 时评审照建（评审页该文件显示「无文本差异」）
    expect(r.created).toEqual([1]);
    expect(inserted).toHaveLength(1);
    expect(fileInserts).toHaveLength(0);
    expect(notifyUsers).toHaveBeenCalledTimes(1);
    const last = audits.at(-1);
    expect(last?.params[2]).toBe('error');
    expect(String(last?.params[3])).toContain('files-store-failed');
  });

  it('existing 分支重放（评审已建但一行文件都没有）：ensureFiles 补拉一次，落到既有评审上', async () => {
    const diffRaw = vi.fn(async () => DIFF());
    const { processor, fileInserts } = makeProcessor(
      { project: [projectRow()], conflict: true, existingReview: [{ id: 5 }], reviewFileCount: 0 },
      { svn: { diffRaw } as unknown as SvnClient },
    );

    const r = await processor.runBatch(1, [101], 'b-f3');

    expect(r).toEqual({ created: [], existing: [5], skipped: false });
    expect(diffRaw).toHaveBeenCalledTimes(1);
    expect(fileInserts).toHaveLength(1);
    expect(fileInserts[0].params[0]).toBe(5); // review_id 参数指向已存在的那条评审
  });

  it('existing 分支已有文件行：不重复拉（省一次 17MB 级 diff；ON CONFLICT 之外的第二道幂等闸）', async () => {
    const diffRaw = vi.fn(async () => DIFF());
    const { processor, fileInserts } = makeProcessor(
      { project: [projectRow()], conflict: true, existingReview: [{ id: 5 }], reviewFileCount: 3 },
      { svn: { diffRaw } as unknown as SvnClient },
    );

    const r = await processor.runBatch(1, [101], 'b-f4');

    expect(r.existing).toEqual([5]);
    expect(diffRaw).not.toHaveBeenCalled();
    expect(fileInserts).toHaveLength(0);
  });
});

/**
 * 手动加入评审（历史页「加入评审」投的 manual 批次）：唯一差异是跳过 auto_review 开关闸——
 * auto_review 管「提交来了要不要**自动**建评审」，手动加入是用户的明确意志；其余流程
 * （路由指派/落库/超时/AI）与自动批次同一条路，由既有用例覆盖，这里只钉开关闸这一个分叉。
 */
describe('ReviewProcessor.runBatch：manual 批次跳过 auto_review 开关闸', () => {
  it('auto_review=false + manual → 照建评审（用户明确意志不受自动开关约束）', async () => {
    const { processor, inserted, audits } = makeProcessor({
      project: [projectRow({ auto_review: false })],
      routes: [routeRow('libStore/**', [7])],
      commits: [{ changed_files: [REPO_ANCHORED] }],
    });

    const r = await processor.runBatch(1, [101], 'manual-r101', { manual: true });

    expect(r).toEqual({ created: [1], existing: [], skipped: false });
    expect(inserted).toHaveLength(1);
    // 指派照常走路由（manual 只跳开关闸，不绕过任何评审编排）
    expect(inserted[0].assignees).toEqual([7]);
    expect(audits.map((a) => String(a.params[3]))).not.toContain('"reason":"auto_review_disabled"');
  });

  it('对照组：auto_review=false 且非 manual → 整批跳过 + auto_review_disabled 审计（既有语义不变）', async () => {
    const { processor, inserted, audits } = makeProcessor({
      project: [projectRow({ auto_review: false })],
    });

    const r = await processor.runBatch(1, [101], 'b-auto-1');

    expect(r).toEqual({ created: [], existing: [], skipped: true });
    expect(inserted).toHaveLength(0);
    expect(String(audits[0]?.params[3])).toContain('auto_review_disabled');
  });

  it('auto_review=true 时 manual 与否行为一致（开着的项目手动加入也正常走）', async () => {
    const { processor, inserted } = makeProcessor({ project: [projectRow()] });

    const r = await processor.runBatch(1, [101], 'manual-r101', { manual: true });

    expect(r.created).toEqual([1]);
    expect(inserted).toHaveLength(1);
  });
});
