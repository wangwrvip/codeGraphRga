import { describe, expect, it, vi } from 'vitest';
import type { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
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
}

/**
 * 脚本化 DataSource：只认本处理器会发的那几条 SQL，其余一律抛错——未脚本化的查询是**测试失效**
 * 而不是静默返回空数组（否则新加的查询会表现为「查不到数据」而不是「没断言到」，与
 * notify.processor.spec 的既有纪律同款）。
 */
function makeDs(script: DsScript) {
  /** 捕获 INSERT INTO reviews 的实参：指派结果就是本组用例要断言的真值 */
  const inserted: Array<{ revision: unknown; assignees: unknown; defaultReviewers: unknown; aiState: unknown }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (/FROM projects/i.test(sql)) return script.project ?? [];
    if (/FROM review_routes/i.test(sql)) return script.routes ?? [];
    if (/FROM commits/i.test(sql)) return script.commits ?? [];
    if (/INSERT INTO reviews/i.test(sql)) {
      inserted.push({
        revision: params[1],
        assignees: params[2],
        defaultReviewers: params[3],
        aiState: params[4],
      });
      return [{ id: inserted.length }];
    }
    throw new Error(`未脚本化的 SQL（测试夹具需要补一条分支）：${sql}`);
  });
  return { ds: { query } as unknown as DataSource, inserted, query };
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

const fakeNotify = () => {
  const notifyUsers = vi.fn(async () => ({ subscribers: 0, pushed: 0, fallbackInbox: 0, quiet: false, failures: [] }));
  return { notifyUsers, notify: { notifyUsers } as unknown as NotifyProcessor };
};

const fakeTimeoutQueue = () => ({ add: vi.fn(async () => ({})) }) as unknown as Queue<ReviewTimeoutJobData>;

function makeProcessor(script: DsScript, over: { aiQueue?: Queue<AiReviewJobData> | null } = {}) {
  const fake = makeDs(script);
  const { notify, notifyUsers } = fakeNotify();
  const timeoutQueue = fakeTimeoutQueue();
  const processor = new ReviewProcessor({
    ds: fake.ds,
    notify,
    timeoutQueue,
    aiQueue: over.aiQueue ?? null,
  });
  return { processor, notifyUsers, timeoutQueue, ...fake };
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
