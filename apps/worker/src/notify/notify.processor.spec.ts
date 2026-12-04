import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INBOX_MAX_BODY, loadPlatformConfig, type BatchRev, type ChannelKind, type NotifierChannel, type RenderedMessage, type RenderCtx } from '@kb/shared';
import type { LlmChatRequest, LlmClient } from '@kb/llm-client';
import { NotifyProcessor, dispatchNotifyJob } from './notify.processor';

// —— 接线观测面（T10 审查 I-1） ——
//
// 为什么需要它：渲染层对「空串 / undefined / 未传」常产出**逐字相同**的正文（`renderBatch` 的
// `base = (ctx.webBaseUrl ?? '').replace(/\/+$/,'')` 就是如此），因此只断言产物的用例咬不住
// 「读配置 → 传渲染层」这段接线：把空串原样传下去、或干脆漏传，产物都不变 ⇒ 用例照绿。
//
// 这里把 `renderBatch` 包一层（逐字转发给真实现，不改行为），记下**本层真的送出去的 ctx**。
// 任何接线错误（漏传 / 传空串 / 传默认值 / 传了未归一的原始 env）都会改变这些 ctx ⇒ 用例变红。
const renderCalls = vi.hoisted(() => ({ ctxs: [] as RenderCtx[] }));

vi.mock('@kb/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@kb/shared')>();
  return {
    ...actual,
    renderBatch: (revs: BatchRev[], ctx: RenderCtx): RenderedMessage => {
      renderCalls.ctxs.push(ctx);
      return actual.renderBatch(revs, ctx);
    },
  };
});

// —— 夹具 ——

/** 一次真实 send 的记录：断言「谁、经哪个渠道、收到什么」 */
interface SendRecord {
  kind: ChannelKind;
  address: string;
  msg: RenderedMessage;
}

function fakeChannel(kind: ChannelKind, behavior: { fail?: Error } = {}) {
  const sent: SendRecord[] = [];
  const send = vi.fn(async (target: { address: string }, msg: RenderedMessage) => {
    if (behavior.fail) throw behavior.fail;
    sent.push({ kind, address: target.address, msg });
  });
  const channel = { kind, verifyConfig: () => null, send } as unknown as NotifierChannel;
  return { channel, sent, send };
}

/** 站内信落库的一行（即 writeInbox 传给 INSERT 的值，已按落点截断） */
interface InboxRow {
  userId: number;
  projectId: number | null;
  title: string;
  body: string;
  link: string | null;
  level: string;
  /** writeInboxToAdmins 的第 6 个参数（JSON 字符串或 null）；单发 writeInbox 恒 null */
  resendPayload?: string | null;
}

interface DsScript {
  commits?: Array<Record<string, unknown>>;
  project?: Array<Record<string, unknown>>;
  subs?: Array<Record<string, unknown>>;
  prefs?: Array<Record<string, unknown>>;
}

/**
 * 脚本化 DataSource：只认本任务会发的那几条 SQL，其余一律抛错——未脚本化的查询是**测试失效**
 * 而不是静默返回空数组（否则新加的查询会在测试里表现为「查不到数据」而不是「没断言到」）。
 */
function makeDs(script: DsScript) {
  const inbox: InboxRow[] = [];
  const audits: Array<Record<string, unknown>> = [];
  /** 重发成功后对原通知正文的回写（notification-resend-email） */
  const noteUpdates: Array<{ id: number; marker: string; guard: string }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (/FROM commits/i.test(sql)) return script.commits ?? [];
    if (/FROM projects/i.test(sql)) return script.project ?? [];
    if (/FROM subscriptions/i.test(sql)) return script.subs ?? [];
    if (/FROM user_notify_prefs/i.test(sql)) return script.prefs ?? [];
    if (/UPDATE notifications SET body = body \|\|/i.test(sql)) {
      noteUpdates.push({ id: Number(params[0]), marker: String(params[1]), guard: String(params[2]) });
      return [];
    }
    if (/INSERT INTO notifications/i.test(sql)) {
      // writeInboxToAdmins 是单条 INSERT…SELECT FROM users（无 userId 前缀，参数序不同）——
      // userId 记 0 表示「全体 admin 广播」，区别于 writeInbox 的单收件人形态
      if (/FROM users/i.test(sql)) {
        const [projectId, title, body, link, level, resendPayload] = params as [
          number | null, string, string, string | null, string, string | null,
        ];
        inbox.push({ userId: 0, projectId, title, body, link, level, resendPayload });
        return [{ id: inbox.length }];
      }
      const [userId, projectId, title, body, link, level] = params as [number, number | null, string, string, string | null, string];
      inbox.push({ userId, projectId, title, body, link, level });
      return [{ id: inbox.length }];
    }
    if (/INSERT INTO sync_events/i.test(sql)) {
      audits.push(JSON.parse(String(params[3])) as Record<string, unknown>);
      return [];
    }
    throw new Error(`未脚本化的 SQL（测试夹具需要补一条分支）：${sql}`);
  });
  return { ds: { query } as never, inbox, audits, noteUpdates, query };
}

const commitRow = (revision: number, files: string[], over: Record<string, unknown> = {}) => ({
  revision,
  author: 'alice',
  commit_date: new Date('2026-09-18T10:00:00Z'),
  message: `r${revision} 的提交说明`,
  changed_files: files,
  impact: null,
  ...over,
});

/**
 * 真实 FGV100 形态的 svn_url：**项目目录本身**（分支 URL，不是仓库根）。
 * 夹具必须带上它——`changedFilesOf` 靠它做归一，缺了这一列（或让它取不到）会让归一在单测里
 * 恒为空操作，从而**掩盖**「changed_files 是仓库根锚定路径」这个真实形态（T20 审查 I-2）。
 */
const SVN_URL = 'https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple';

const projectRow = (over: Record<string, unknown> = {}) => ({
  name: '监控平台',
  slug: 'fgv100',
  svn_url: SVN_URL,
  product_slug: 'surveillance',
  quiet_hours: null,
  ...over,
});

const subRow = (userId: number, pathPattern = '') => ({ user_id: userId, path_pattern: pathPattern });
const prefRow = (userId: number, kind: string, address: string) => ({ user_id: userId, kind, address });

/** 构造被测处理器：channelsOf 是唯一需要注入的装配面（生产接 NotifyWorkerService.channelsFor） */
function makeProcessor(
  script: DsScript,
  channels: Map<ChannelKind, NotifierChannel>,
  // T11 追加的注入面：缺省 null = 「本进程不做 AI 摘要」。显式传 null（而非省略）
  // 是为了让 T10 的既有用例与仓库 .env 里的 KB_LLM_* 彻底解耦——那些用例不该因为
  // 本机配了 LLM 而有任何行为差异。
  llm: LlmClient | null = null,
) {
  const fake = makeDs(script);
  const channelsOf = vi.fn(async () => channels);
  const processor = new NotifyProcessor({ ds: fake.ds, channelsOf, llm });
  return { processor, channelsOf, ...fake };
}

/** 注入式 LLM 客户端：摘要层只走 chat，其余面（chatStream/health）由用例断言不得被碰 */
function fakeLlm(impl: (req: LlmChatRequest) => Promise<string>) {
  const chat = vi.fn(impl);
  const client = {
    chat,
    chatStream: () => {
      throw new Error('摘要层不得走流式');
    },
    health: async () => true,
  } as unknown as LlmClient;
  return { client, chat };
}

const noChannels = new Map<ChannelKind, NotifierChannel>();

/** 相对链接（未配 webBaseUrl 时的形态）；绝对链接由渲染层的 msg.url 承担 */
const relativeRevLink = (rev: number) => `(/reviews?rev=${rev}&projectId=7)`;

/**
 * 本层真的送进 `renderBatch` 的 ctx，**按调用顺序**。
 * `runBatch` 渲染两遍（渠道正文 + 站内信正文），故一次批次应有两条；`notifyUsers` 不调本函数。
 */
const renderCtxs = (): RenderCtx[] => renderCalls.ctxs;

/** 静默判定按「当前时刻」算，故静默用例必须冻结时钟（只冻结 Date，setTimeout 退避保持真实） */
function freezeAt(iso: string): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

afterEach(() => {
  vi.useRealTimers();
  renderCalls.ctxs.length = 0;
  delete process.env.KB_NOTIFY_MAX_REVS_PER_MESSAGE;
  delete process.env.KB_WEB_BASE_URL;
});

// —— 批次投递（design §3.4–3.6） ——

describe('NotifyProcessor.runBatch：批次聚合 + 订阅过滤 + 站内信兜底', () => {
  it('3 个订阅者、项目配了企微且 3 人都配了企微地址 → 每人 1 次 send（共 3 次）、每人 1 条站内信，且 markdown 是同一份聚合内容', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow()],
        subs: [subRow(1), subRow(2), subRow(3)],
        prefs: [prefRow(1, 'wecom', 'u1'), prefRow(2, 'wecom', 'u2'), prefRow(3, 'wecom', 'u3')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    const r = await processor.runBatch(7, [101], 'b-1');

    expect(wecom.send).toHaveBeenCalledTimes(3);
    expect(wecom.sent.map((s) => s.address).sort()).toEqual(['u1', 'u2', 'u3']);
    expect(inbox).toHaveLength(3);
    expect(inbox.map((i) => i.userId).sort()).toEqual([1, 2, 3]);
    // 同一条聚合正文发给所有人（订阅者之间没有个性化渲染）
    expect(new Set(wecom.sent.map((s) => s.msg.markdown)).size).toBe(1);
    expect(new Set(inbox.map((i) => i.body)).size).toBe(1);
    expect(inbox[0].body).toBe(wecom.sent[0].msg.markdown);
    expect(inbox[0].title).toBe('【监控平台】1 个新提交');
    expect(inbox[0].level).toBe('info');
    expect(inbox[0].projectId).toBe(7);
    expect(r).toEqual({ subscribers: 3, pushed: 3, fallbackInbox: 0, quiet: false, failures: [] });
  });

  it('聚合防轰炸：5 个 revision → 每个订阅者只收到 1 条消息、1 条站内信', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      {
        commits: [1, 2, 3, 4, 5].map((n) => commitRow(100 + n, [`src/f${n}.c`])),
        project: [projectRow()],
        subs: [subRow(9)],
        prefs: [prefRow(9, 'wecom', 'u9')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    await processor.runBatch(7, [101, 102, 103, 104, 105], 'b-2');

    expect(wecom.send).toHaveBeenCalledTimes(1);
    expect(inbox).toHaveLength(1);
    expect(wecom.sent[0].msg.markdown).toContain('r101');
    expect(wecom.sent[0].msg.markdown).toContain('r105');
  });

  it('路径订阅：只改 driver/x.c 的批次里，订阅 app/video/** 的用户既不推送也不写站内信', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      {
        commits: [commitRow(101, ['driver/x.c'])],
        project: [projectRow()],
        subs: [subRow(1, 'app/video/**'), subRow(2, '')],
        prefs: [prefRow(1, 'wecom', 'u1'), prefRow(2, 'wecom', 'u2')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    const r = await processor.runBatch(7, [101], 'b-3');

    expect(inbox.map((i) => i.userId)).toEqual([2]);
    expect(wecom.sent.map((s) => s.address)).toEqual(['u2']);
    expect(r.subscribers).toBe(1);
  });

  it('路径订阅吃的是**项目相对**路径：changed_files 是 svn log 的仓库根锚定形态时必须先归一，否则 pattern 永不命中', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      {
        // 真实 svn log 形态（FGV100 dev 库实测）：仓库根锚定，项目段只是路径中间的一段
        commits: [commitRow(101, ['/trunk/NVR_APP/branches/projectMixmultiple/libStore/StorePicMgr.c'])],
        // svn_url = 项目目录本身（见 SVN_URL）：能剥掉这个前缀的只有 toProjectRelativePath 的第②步
        project: [projectRow()],
        // 管理端按 UI 提示写的项目相对 pattern
        subs: [subRow(1, 'libStore/**'), subRow(2, 'app/video/**')],
        prefs: [prefRow(1, 'wecom', 'u1'), prefRow(2, 'wecom', 'u2')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    const r = await processor.runBatch(7, [101], 'b-3b');

    // 不归一的话路径是 `trunk/NVR_APP/branches/projectMixmultiple/libStore/...`：
    // 两条 pattern 都匹配不上 ⇒ subscribers=0、站内信 0 行、send 0 次（静默漏通知）
    expect(inbox.map((i) => i.userId)).toEqual([1]);
    expect(wecom.sent.map((s) => s.address)).toEqual(['u1']);
    expect(r.subscribers).toBe(1);
  });

  it('越界文件不被误剥：别的分支下的同名目录仍算「项目外路径」，不命中项目内 pattern', async () => {
    const { processor, inbox } = makeProcessor(
      {
        commits: [commitRow(102, ['/trunk/NVR_APP/branches/otherBranch/libStore/x.c'])],
        project: [projectRow()],
        subs: [subRow(1, 'libStore/**')],
      },
      noChannels,
    );

    const r = await processor.runBatch(7, [102], 'b-3c');

    // 路径里根本没有项目段 ⇒ toProjectRelativePath 原样返回 ⇒ 项目内 pattern 不该命中
    expect(r.subscribers).toBe(0);
    expect(inbox).toHaveLength(0);
  });

  it('项目未配渠道 → 3 人各写 1 条站内信、send 0 次、fallbackInbox=3、不抛错', async () => {
    const { processor, inbox, audits } = makeProcessor(
      { commits: [commitRow(101, ['app/a.c'])], project: [projectRow()], subs: [subRow(1), subRow(2), subRow(3)] },
      noChannels,
    );

    const r = await processor.runBatch(7, [101], 'b-4');

    expect(inbox).toHaveLength(3);
    expect(r).toEqual({ subscribers: 3, pushed: 0, fallbackInbox: 3, quiet: false, failures: [] });
    // 兜底不是错误：不写 notify/error，只留 ok 审计
    expect(audits.filter((a) => (a as { phase?: string }).phase === 'channel-failed')).toHaveLength(0);
  });

  it('用户未配地址 → 只写站内信，且计入 fallbackInbox', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow()],
        subs: [subRow(1), subRow(2)],
        prefs: [prefRow(2, 'wecom', 'u2')], // 用户 1 没有任何地址
      },
      new Map([['wecom', wecom.channel]]),
    );

    const r = await processor.runBatch(7, [101], 'b-5');

    expect(inbox.map((i) => i.userId).sort()).toEqual([1, 2]);
    expect(wecom.send).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ subscribers: 2, pushed: 1, fallbackInbox: 1 });
  });

  it('渠道 send 抛错 → 重试 3 次后放弃，站内信仍已写入，failures 记录该用户与渠道，整体不抛错', async () => {
    const wecom = fakeChannel('wecom', { fail: new Error('企微 40013 invalid corpid') });
    const { processor, inbox, audits } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow()],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    const r = await processor.runBatch(7, [101], 'b-6');

    expect(wecom.send).toHaveBeenCalledTimes(3); // NOTIFY_CHANNEL_RETRY=3：总尝试次数即 3
    expect(inbox).toHaveLength(1); // 站内信永远写入：渠道失败不改变落点
    expect(r.subscribers).toBe(1);
    expect(r.pushed).toBe(0);
    expect(r.failures).toEqual([{ userId: 1, kind: 'wecom', error: '企微 40013 invalid corpid' }]);
    // 失败必须留审计（design §7「渠道失败 → 重试（有限次）→ 站内信兜底 + 审计」）
    const errAudit = audits.find((a) => (a as { phase?: string }).phase === 'channel-failed');
    expect(errAudit).toMatchObject({ userId: 1, kind: 'wecom', message: '企微 40013 invalid corpid' });
  });

  it('一个渠道失败、另一个成功 → 该用户仍记为已推送，failures 只记失败的那个渠道', async () => {
    const wecom = fakeChannel('wecom', { fail: new Error('企微挂了') });
    const mail = fakeChannel('email');
    const { processor } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow()],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1'), prefRow(1, 'email', 'a@b.c')],
      },
      new Map<ChannelKind, NotifierChannel>([['wecom', wecom.channel], ['email', mail.channel]]),
    );

    const r = await processor.runBatch(7, [101], 'b-6b');

    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ subscribers: 1, pushed: 1, fallbackInbox: 0 });
    expect(r.failures).toEqual([{ userId: 1, kind: 'wecom', error: '企微挂了' }]);
  });

  it('用户配了地址但项目未启用该渠道 → 不算推送、计入 fallbackInbox', async () => {
    const wecom = fakeChannel('wecom');
    const { processor } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow()],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'email', 'a@b.c')], // 地址配在 email，但项目只启用了 wecom
      },
      new Map<ChannelKind, NotifierChannel>([['wecom', wecom.channel]]),
    );

    const r = await processor.runBatch(7, [101], 'b-6c');

    expect(wecom.send).not.toHaveBeenCalled();
    expect(r).toMatchObject({ subscribers: 1, pushed: 0, fallbackInbox: 1 });
  });

  it('静默期（quiet_hours 命中当前时刻）→ info 批次：站内信写入、send 0 次、quiet=true', async () => {
    freezeAt('2026-09-18T15:30:00Z'); // 23:30 Asia/Shanghai：落在 22:00→08:00 的跨零点区间内
    const wecom = fakeChannel('wecom');
    const { processor, inbox, audits } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow({ quiet_hours: { from: '22:00', to: '08:00', tz: 'Asia/Shanghai' } })],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    const r = await processor.runBatch(7, [101], 'b-7');

    expect(wecom.send).not.toHaveBeenCalled();
    expect(inbox).toHaveLength(1);
    expect(r).toMatchObject({ subscribers: 1, pushed: 0, fallbackInbox: 0, quiet: true });
    expect(audits[0]).toMatchObject({ batchId: 'b-7', revs: 1, subscribers: 1, pushed: 0, quiet: true });
  });

  it('非静默时刻（同一 quiet_hours，但当前在区间外）→ 正常推送', async () => {
    freezeAt('2026-09-18T06:00:00Z'); // 14:00 Asia/Shanghai
    const wecom = fakeChannel('wecom');
    const { processor } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow({ quiet_hours: { from: '22:00', to: '08:00', tz: 'Asia/Shanghai' } })],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    const r = await processor.runBatch(7, [101], 'b-7b');

    expect(wecom.send).toHaveBeenCalledTimes(1);
    expect(r.quiet).toBe(false);
  });

  it('批次内 commits 行查不到（批次为空/项目已删）→ 空结果、不抛错', async () => {
    const { processor, inbox } = makeProcessor({ commits: [], project: [projectRow()], subs: [subRow(1)] }, noChannels);

    const r = await processor.runBatch(7, [101], 'b-8');

    expect(inbox).toHaveLength(0);
    expect(r).toEqual({ subscribers: 0, pushed: 0, fallbackInbox: 0, quiet: false, failures: [] });
  });

  it('项目行不存在 → 空结果、不抛错、不写任何行（外键会拒绝站内信与审计）', async () => {
    const { processor, inbox } = makeProcessor({ commits: [commitRow(101, ['a.c'])], project: [], subs: [subRow(1)] }, noChannels);

    const r = await processor.runBatch(9_999, [101], 'b-9');

    expect(inbox).toHaveLength(0);
    expect(r).toEqual({ subscribers: 0, pushed: 0, fallbackInbox: 0, quiet: false, failures: [] });
  });

  it('impact 缺失 / 为 unavailable → 消息里省略影响面段落，其余字段正常', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      {
        commits: [
          commitRow(101, ['app/a.c'], { impact: null }),
          commitRow(102, ['app/b.c'], {
            impact: { level: 'unavailable', computed_at: '2026-09-18T10:00:00Z', reason: '索引缺失', files: [] },
          }),
        ],
        project: [projectRow()],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    await processor.runBatch(7, [101, 102], 'b-10');

    const md = inbox[0].body;
    expect(md).not.toContain('影响面');
    expect(md).not.toContain('不可用');
    expect(md).not.toContain('索引缺失');
    expect(md).toContain('r101');
    expect(md).toContain('r102');
    expect(md).toContain('评审');
  });

  it('落点完整性：长批次下站内信正文按预算折叠（含「另有 N 个提交」），不靠 writeInbox 静默截断', async () => {
    const long = 'x'.repeat(300);
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      {
        commits: Array.from({ length: 20 }, (_, i) => commitRow(101 + i, [`app/f${i}.c`], { message: long })),
        project: [projectRow()],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    await processor.runBatch(7, Array.from({ length: 20 }, (_, i) => 101 + i), 'b-11');

    expect(inbox[0].body.length).toBeLessThanOrEqual(INBOX_MAX_BODY);
    expect(inbox[0].body).toContain('另有'); // 完整性信号必须在预算内，而不是被落点截断吃掉
  });

  it('KB_NOTIFY_MAX_REVS_PER_MESSAGE 改小 → 渠道正文实际少列（配置在渲染路径真的生效）', async () => {
    process.env.KB_NOTIFY_MAX_REVS_PER_MESSAGE = '2';
    const wecom = fakeChannel('wecom');
    const { processor } = makeProcessor(
      {
        commits: [1, 2, 3, 4, 5].map((n) => commitRow(100 + n, [`src/f${n}.c`])),
        project: [projectRow()],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    await processor.runBatch(7, [101, 102, 103, 104, 105], 'b-12');

    const md = wecom.sent[0].msg.markdown;
    expect(md).toContain('r101');
    expect(md).toContain('r102');
    expect(md).not.toContain('r103');
    expect(md).toContain('另有 3 个提交');
    // 接线判据（I-1）：产物只能证明「有个 ≤5 的上限生效」，漏传 maxRevs 时渲染层回落到默认 20，
    // 产物虽然不同、但「两条渲染轴各拿到什么」仍不可见。这里直接钉住**本层送出去的 ctx**：
    // 渠道与站内信两次渲染都必须拿到配置值 2（漏传 ⇒ undefined，用例变红）。
    expect(renderCtxs()).toHaveLength(2);
    expect(renderCtxs().map((c) => c.maxRevs)).toEqual([2, 2]);
  });

  it('KB_WEB_BASE_URL 为空串（容器 ${VAR:-} 的产物）→ 相对链接，不生成 undefined 或裸前缀', async () => {
    process.env.KB_WEB_BASE_URL = '';
    const wecom = fakeChannel('wecom');
    // 空串与 undefined 在 renderBatch 里产出**逐字相同**的正文，故正文断言咬不住接线（T10 审查 I-1）。
    // 判据锚在**本层送出去的 ctx** 上：空串必须在读配置那一步就被归一为 undefined，
    // 而不是把 '' 原样传给渲染层（config 层的该语义由 packages/shared/src/config.spec.ts 把守）。
    const cfg = loadPlatformConfig(process.cwd());
    const { processor, inbox } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow()],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    await processor.runBatch(7, [101], 'b-13');

    // 产物侧：站内信是「无绝对前缀」这一侧的正确落点
    expect(inbox[0].body).toContain(relativeRevLink(101));
    expect(inbox[0].link).toBe('/reviews?projectId=7');
    expect(inbox[0].body).not.toContain('undefined');
    expect(inbox[0].body).not.toContain('http'); // 不得出现绝对前缀（默认值/裸前缀回归的签名）
    // 接线侧：本层送出去的就是配置层的判读，且**恰好是 undefined**——
    // 传 '' ⇒ 第二条红；传任何默认值/原始 env ⇒ 第一条与产物断言都红。
    expect(renderCtxs()).toHaveLength(2);
    expect(renderCtxs().map((c) => c.webBaseUrl)).toEqual([cfg.webBaseUrl, cfg.webBaseUrl]);
    expect(renderCtxs()[0].webBaseUrl).toBeUndefined();
  });

  it('KB_WEB_BASE_URL 有值 → 正文里的链接是绝对链接（配置真的接进了渲染层）', async () => {
    process.env.KB_WEB_BASE_URL = 'https://kb.example.com/';
    const wecom = fakeChannel('wecom');
    const { processor } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow()],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    await processor.runBatch(7, [101], 'b-13b');

    expect(wecom.sent[0].msg.markdown).toContain('(https://kb.example.com/reviews?rev=101&projectId=7)');
    // 接线判据（I-1）：末尾斜杠在配置层已被归一，送进渲染层的必须是**归一后**的值；
    // 直接传 process.env.KB_WEB_BASE_URL（带尾斜杠）或漏传，在此处变红。
    expect(renderCtxs()).toHaveLength(2);
    expect(renderCtxs().map((c) => c.webBaseUrl)).toEqual(['https://kb.example.com', 'https://kb.example.com']);
  });

  it('订阅者顺序即推送顺序：同一批次里用户之间互不影响（一个渠道失败不阻塞其余订阅者）', async () => {
    const wecom = fakeChannel('wecom', { fail: new Error('渠道不可用') });
    const { processor, inbox } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow()],
        subs: [subRow(1), subRow(2), subRow(3)],
        prefs: [prefRow(1, 'wecom', 'u1'), prefRow(2, 'wecom', 'u2'), prefRow(3, 'wecom', 'u3')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    const r = await processor.runBatch(7, [101], 'b-14');

    expect(inbox).toHaveLength(3); // 三人全写站内信
    expect(r.failures).toHaveLength(3);
    expect(wecom.send).toHaveBeenCalledTimes(9); // 每人 3 次尝试
  });
});

// —— 定向通知（指派 / 评审结果 / 告警） ——

describe('NotifyProcessor.notifyUsers：定向通知与静默豁免', () => {
  it('只对传入 userIds 生效，不扩散到订阅者（订阅表里的他人不受影响）', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      {
        project: [projectRow()],
        subs: [subRow(4), subRow(5)], // 订阅者里存在他人，定向通知不得扇出给他们
        prefs: [prefRow(3, 'wecom', 'u3'), prefRow(4, 'wecom', 'u4')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    const r = await processor.notifyUsers(7, [3], { title: '指派给你一条评审', markdown: '请评审 r101', level: 'info' }, '/reviews?rev=101&projectId=7');

    expect(inbox.map((i) => i.userId)).toEqual([3]);
    expect(wecom.sent.map((s) => s.address)).toEqual(['u3']);
    expect(r.subscribers).toBe(1);
  });

  it('静默期 + level=alert → 仍然推送（告警不受静默限制）；info 则只写站内信', async () => {
    freezeAt('2026-09-18T15:30:00Z'); // 静默期内
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      { project: [projectRow({ quiet_hours: { from: '22:00', to: '08:00', tz: 'Asia/Shanghai' } })], prefs: [prefRow(1, 'wecom', 'u1')] },
      new Map([['wecom', wecom.channel]]),
    );

    const alert = await processor.notifyUsers(7, [1], { title: '同步失败', markdown: 'svn 不可达', level: 'alert' }, '/projects/7');
    expect(wecom.send).toHaveBeenCalledTimes(1);
    expect(alert).toMatchObject({ subscribers: 1, pushed: 1, quiet: true });
    expect(inbox[0]).toMatchObject({ level: 'alert', link: '/projects/7' });

    const info = await processor.notifyUsers(7, [1], { title: '指派评审', markdown: '请评审 r102', level: 'info' }, '/reviews?rev=102&projectId=7');
    expect(wecom.send).toHaveBeenCalledTimes(1); // 静默期内 info 不再新增推送
    expect(info).toMatchObject({ subscribers: 1, pushed: 0, quiet: true });
    expect(inbox).toHaveLength(2); // 但站内信仍然写入
  });

  it('渠道失败不抛错：站内信写入 + failures 记录', async () => {
    const wecom = fakeChannel('wecom', { fail: new Error('网络不可达') });
    const { processor, inbox } = makeProcessor(
      { project: [projectRow()], prefs: [prefRow(1, 'wecom', 'u1')] },
      new Map([['wecom', wecom.channel]]),
    );

    const r = await processor.notifyUsers(7, [1], { title: '告警', markdown: '船', level: 'alert' }, null);

    expect(inbox).toHaveLength(1);
    expect(inbox[0].link).toBeNull();
    expect(r.failures).toEqual([{ userId: 1, kind: 'wecom', error: '网络不可达' }]);
  });

  it('空 userIds → 不查订阅表、不推送、空结果', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, channelsOf, inbox } = makeProcessor({ project: [projectRow()] }, new Map([['wecom', wecom.channel]]));

    const r = await processor.notifyUsers(7, [], { title: 't', markdown: 'm', level: 'info' }, null);

    expect(r).toEqual({ subscribers: 0, pushed: 0, fallbackInbox: 0, quiet: false, failures: [] });
    expect(inbox).toHaveLength(0);
    expect(wecom.send).not.toHaveBeenCalled();
    // 没人可发时不必去装配渠道（省一次解密 + 查询）
    expect(channelsOf).not.toHaveBeenCalled();
  });

  it('短正文走 notifyUsers → 站内信落点逐字不变（收口只在超预算时发生）', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      { project: [projectRow()], prefs: [prefRow(1, 'wecom', 'u1')] },
      new Map([['wecom', wecom.channel]]),
    );
    const msg = { title: '指派给你一条评审', markdown: '请评审 r101\n- 影响面：video_open()', level: 'info' as const };

    await processor.notifyUsers(7, [1], msg, '/reviews?rev=101&projectId=7');

    // 定向消息的常态：正文远短于落点预算，收口是**逐字返回**（不得插入任何提示语、不得改动空白）
    expect(inbox[0].body).toBe(msg.markdown);
  });

  it('超预算正文走 notifyUsers → 站内信落点按预算收口并留可见的完整性信号，不靠 writeInbox 静默截断', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      { project: [projectRow()], prefs: [prefRow(1, 'wecom', 'u1')] },
      new Map([['wecom', wecom.channel]]),
    );
    // 单行长正文（无换行可切）：收口只能硬切，但**信号必须留痕**
    const msg = { title: '指派给你一条评审', markdown: 'x'.repeat(INBOX_MAX_BODY + 500), level: 'info' as const };

    await processor.notifyUsers(7, [1], msg, '/reviews?rev=101&projectId=7');

    const body = inbox[0].body;
    // 收口由本层在**写之前**完成，且完整性信号压在尾部（这条断言在 writeInbox 的防御性 clip(1000)
    // 兜底时必红：那时落点里只剩 1000 个 'x'，没有任何「被截过」的痕迹）
    expect(body.length).toBeLessThanOrEqual(INBOX_MAX_BODY);
    expect(body.endsWith('未完整显示）')).toBe(true);
    expect(body.startsWith('x'.repeat(20))).toBe(true); // 正文头部逐字保留，不是整条被吞
    // 渠道侧不受落点预算约束：语义与 runBatch 一致（渠道正文可以很长），不得因为站内信预算被截
    expect(wecom.sent[0].msg.markdown).toBe(msg.markdown);
  });

  it('多行超预算正文 → 收口优先切在整行边界，完整性信号独占一行', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      { project: [projectRow()], prefs: [prefRow(1, 'wecom', 'u1')] },
      new Map([['wecom', wecom.channel]]),
    );
    const line = `${'y'.repeat(80)}\n`;
    const msg = { title: '指派给你一条评审', markdown: line.repeat(20), level: 'info' as const };

    await processor.notifyUsers(7, [1], msg, null);

    const body = inbox[0].body;
    expect(body.length).toBeLessThanOrEqual(INBOX_MAX_BODY);
    // 不给 markdown 留「切在行中间」的残行：提示语前必须是换行（那之前的每一行都是完整行）
    expect(body.endsWith('\n…（正文过长，未完整显示）')).toBe(true);
    expect(body.split('\n').slice(0, -1).every((l) => l.length === 0 || l.length === 80)).toBe(true);
  });

  it('用户配了地址但没有可用渠道 → 站内信兜底 + fallbackInbox', async () => {
    const { processor } = makeProcessor({ project: [projectRow()], prefs: [prefRow(1, 'wecom', 'u1')] }, noChannels);

    const r = await processor.notifyUsers(7, [1], { title: 't', markdown: 'm', level: 'info' }, null);

    expect(r).toMatchObject({ subscribers: 1, pushed: 0, fallbackInbox: 1 });
  });
});

// —— job 入口 ——

describe('dispatchNotifyJob：载荷校验', () => {
  const result = { subscribers: 1, pushed: 1, fallbackInbox: 0, quiet: false, failures: [] };

  it('载荷完整 → 原样交给 runBatch', async () => {
    const runBatch = vi.fn(async () => result);
    const processor = { runBatch } as unknown as NotifyProcessor;

    await expect(
      dispatchNotifyJob(processor, { data: { projectId: 7, revisions: [101, 102], batchId: 'b-1' } }),
    ).resolves.toEqual(result);
    expect(runBatch).toHaveBeenCalledWith(7, [101, 102], 'b-1');
  });

  it('载荷非法（缺 projectId / revisions 非数组 / batchId 非字符串）→ 抛错，不静默算空批次', async () => {
    const runBatch = vi.fn(async () => result);
    const processor = { runBatch } as unknown as NotifyProcessor;

    await expect(dispatchNotifyJob(processor, { data: { revisions: [1], batchId: 'b' } })).rejects.toThrow(/载荷非法/);
    await expect(dispatchNotifyJob(processor, { data: { projectId: 7, revisions: 1, batchId: 'b' } })).rejects.toThrow(/载荷非法/);
    await expect(dispatchNotifyJob(processor, { data: { projectId: 7, revisions: [1], batchId: 7 } })).rejects.toThrow(/载荷非法/);
    await expect(dispatchNotifyJob(processor, {})).rejects.toThrow(/载荷非法/);
    expect(runBatch).not.toHaveBeenCalled();
  });
});

// —— 定向投递分支（T13 结果回流） ——
//
// 评审结果回流要通知**提交人**，但 api 侧不持有渠道解密能力（design §3.2：解密只在 worker）。
// 于是 `NotifyJobData.direct` 成为这条链路的接口：api 只投「通知谁、说什么」，站内信写入与
// 渠道推送仍在 worker 收口。本组用例钉的是**分支选择**本身——direct 存在时必须走
// `notifyUsers`，绝不能落进订阅广播（否则一次评审结果会扇给全项目订阅者）。
describe('dispatchNotifyJob：direct 定向投递分支', () => {
  const result = { subscribers: 1, pushed: 1, fallbackInbox: 0, quiet: false, failures: [] };
  const direct = { userIds: [7], title: '评审通过', body: 'r101 已通过', link: '/reviews/1', level: 'info' as const };

  it('direct 存在 → 走 notifyUsers（不调 runBatch、不查订阅表）', async () => {
    const runBatch = vi.fn(async () => result);
    const notifyUsers = vi.fn(async () => result);
    const processor = { runBatch, notifyUsers } as unknown as NotifyProcessor;

    await expect(
      dispatchNotifyJob(processor, { data: { projectId: 7, revisions: [101], batchId: 'review-done:1', direct } }),
    ).resolves.toEqual(result);

    expect(runBatch).not.toHaveBeenCalled();
    expect(notifyUsers).toHaveBeenCalledWith(
      7,
      [7],
      { title: '评审通过', markdown: 'r101 已通过', level: 'info' },
      '/reviews/1',
    );
  });

  it('direct 载荷非法（userIds 非数组 / title 非字符串 / level 非枚举 / link 非 string|null）→ 抛错', async () => {
    const runBatch = vi.fn(async () => result);
    const notifyUsers = vi.fn(async () => result);
    const processor = { runBatch, notifyUsers } as unknown as NotifyProcessor;
    const bad = (over: Record<string, unknown>) =>
      dispatchNotifyJob(processor, { data: { projectId: 7, revisions: [1], batchId: 'b', direct: { ...direct, ...over } } });

    await expect(bad({ userIds: 7 })).rejects.toThrow(/载荷非法/);
    await expect(bad({ userIds: [1, 'x'] })).rejects.toThrow(/载荷非法/);
    await expect(bad({ title: 7 })).rejects.toThrow(/载荷非法/);
    await expect(bad({ body: null })).rejects.toThrow(/载荷非法/);
    await expect(bad({ level: 'urgent' })).rejects.toThrow(/载荷非法/);
    await expect(bad({ link: 7 })).rejects.toThrow(/载荷非法/);
    await expect(bad({ link: undefined })).rejects.toThrow(/载荷非法/);
    expect(runBatch).not.toHaveBeenCalled();
    expect(notifyUsers).not.toHaveBeenCalled();
  });

  it('direct 存在时不走订阅广播：只有 direct.userIds 收到站内信，且一次 renderBatch 都不调', async () => {
    const wecom = fakeChannel('wecom');
    // 订阅表里有人（整项目订阅）：走错分支的话他们会被一起通知
    const { processor, inbox } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow()],
        subs: [subRow(4), subRow(5)],
        prefs: [prefRow(4, 'wecom', 'u4')],
      },
      new Map([['wecom', wecom.channel]]),
    );

    await dispatchNotifyJob(processor, {
      data: { projectId: 7, revisions: [101], batchId: 'review-done:9', direct },
    });

    expect(inbox.map((i) => i.userId)).toEqual([7]);
    // 接线判据：direct 分支不得碰 runBatch 的两遍渲染（渲染次数是 T10 的既有契约）
    expect(renderCtxs()).toHaveLength(0);
    expect(wecom.send).not.toHaveBeenCalled(); // 用户 7 没配地址 → 只落站内信
  });
});

// —— 归口纪律 ——

describe('站内信写入面归口：worker 侧不再内联 INSERT INTO notifications', () => {
  const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');

  it('本编排层只调 @kb/shared 的 writeInbox，不自己拼 SQL', () => {
    const src = read('notify.processor.ts');
    expect(src).not.toMatch(/INSERT\s+INTO\s+notifications/i);
    expect(src).toContain('writeInbox');
  });

  it('watch 终态告警改走 writeInboxToAdmins（否则全仓站内信写入面会有三份拷贝，改列宽必然漏改）', () => {
    const src = read('../watch/watch-worker.service.ts');
    expect(src).not.toMatch(/INSERT\s+INTO\s+notifications/i);
    expect(src).toMatch(/writeInboxToAdmins/);
    expect(src).toMatch(/@kb\/shared/);
  });

  it('notify worker 的终态告警同样走 writeInboxToAdmins', () => {
    const src = read('notify-worker.service.ts');
    expect(src).not.toMatch(/INSERT\s+INTO\s+notifications/i);
    expect(src).toMatch(/writeInboxToAdmins/);
  });
});

// —— AI 摘要接线（T11） ——
//
// 本层要钉住的**不是**摘要质量（那是 T11 单元用例与 LLM 自己的事），而是三处极易写错的接线：
// 1. 摘要必须发生在 `renderBatch` **之前**（两遍渲染都要拿到摘要，且只调一次 LLM）；
// 2. 项目级开关 `llm_summary_enabled` 为假时**一次都不调** LLM（不能白烧内网额度）；
// 3. 摘要失败/未配 LLM 时，通知照常发出、原 message 照常展示——摘要不得成为通知的失败面。
describe('NotifyProcessor 的 AI 摘要接线（T11）：渲染前生成、失败降级、渲染次数不变', () => {
  const sumOf = (msg: string) => `一句话摘要：${msg}`;

  it('项目开启 llm_summary_enabled → 每条 rev 调一次 LLM，摘要行进渠道与站内信正文，原 message 仍在', async () => {
    const wecom = fakeChannel('wecom');
    const llm = fakeLlm(async (req) => sumOf(req.user));
    const { processor, inbox } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow({ llm_summary_enabled: true })],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
      llm.client,
    );

    await processor.runBatch(7, [101], 'b-llm-1');

    // 一次批次 = 一次摘要：渲染两遍是「同一份输入渲染两次」，不是「摘要两次」
    expect(llm.chat).toHaveBeenCalledTimes(1);
    expect(llm.chat.mock.calls[0][0].user).toBe('r101 的提交说明');
    for (const md of [wecom.sent[0].msg.markdown, inbox[0].body]) {
      expect(md).toContain('AI 摘要仅供参考');
      expect(md).toContain(sumOf('r101 的提交说明'));
      // 判据锚在「· 」上：摘要行里也含 message 文本，只有原 rev 行才有 `· <message>`
      expect(md).toContain('· r101 的提交说明');
    }
    // T10 的接线契约不变：仍是渠道 + 站内信两遍渲染，ctx 数不变
    expect(renderCtxs()).toHaveLength(2);
  });

  it('项目未开启（llm_summary_enabled=false）→ 一次 LLM 都不调，正文无摘要痕迹', async () => {
    const wecom = fakeChannel('wecom');
    const llm = fakeLlm(async () => sumOf('不该被调用'));
    const { processor, inbox } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow({ llm_summary_enabled: false })],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
      llm.client,
    );

    await processor.runBatch(7, [101], 'b-llm-2');

    expect(llm.chat).not.toHaveBeenCalled();
    expect(inbox[0].body).not.toContain('AI 摘要');
    expect(inbox[0].body).toContain('r101 的提交说明');
  });

  it('摘要失败 → 退回原 message，渠道与站内信照常投递，整体不抛错', async () => {
    const wecom = fakeChannel('wecom');
    const llm = fakeLlm(async () => {
      throw new Error('LLM 请求超时（120000ms）');
    });
    const { processor, inbox, audits } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow({ llm_summary_enabled: true })],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
      llm.client,
    );

    const r = await processor.runBatch(7, [101], 'b-llm-3');

    expect(r).toEqual({ subscribers: 1, pushed: 1, fallbackInbox: 0, quiet: false, failures: [] });
    expect(wecom.send).toHaveBeenCalledTimes(1);
    expect(inbox[0].body).not.toContain('AI 摘要');
    expect(inbox[0].body).toContain('r101 的提交说明');
    // 摘要失败不是渠道失败：不得污染 T10 的逐渠道失败审计
    expect(audits.filter((a) => (a as { phase?: string }).phase === 'channel-failed')).toHaveLength(0);
  });

  it('项目开了摘要但本进程没有 LLM（未配 KB_LLM_* 的部署）→ 静默降级为原 message，通知照发', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox } = makeProcessor(
      {
        commits: [commitRow(101, ['app/a.c'])],
        project: [projectRow({ llm_summary_enabled: true })],
        subs: [subRow(1)],
        prefs: [prefRow(1, 'wecom', 'u1')],
      },
      new Map([['wecom', wecom.channel]]),
      null, // llm=null：llmFromConfig 判定三要素不齐后就是这个形态
    );

    const r = await processor.runBatch(7, [101], 'b-llm-4');

    expect(r).toMatchObject({ subscribers: 1, pushed: 1 });
    expect(inbox[0].body).not.toContain('AI 摘要');
    expect(inbox[0].body).toContain('r101 的提交说明');
  });
});

// —— 任意地址直发分支（review-result-email-report） ——
//
// 评审报告邮件的收件人是**规则推导邮箱**（svn author 剥尾部数字 + 域名），不是平台用户。
// `NotifyJobData.email` 是这条链路的接口：api 只投「发到哪、说什么」，渠道解密与 SMTP 仍在
// worker 收口。本组钉**分支选择**——email 存在时必须走 notifyEmail，绝不能落进订阅广播
// （否则报告会扇给全项目订阅者）或 direct 定向（收件人不是平台用户，站内信/偏好无从谈起）。
describe('dispatchNotifyJob：email 任意地址直发分支', () => {
  const result = { subscribers: 1, pushed: 1, fallbackInbox: 0, quiet: false, failures: [] };
  const email = {
    address: 'wangwenrong@four-faith.com',
    title: '代码 Review 报告：项目「监控平台」r101 需修改后通过',
    body: '【风险与阻塞项】\n  无',
    url: 'https://kb.example.com/reviews/9',
  };

  it('email 存在 → 走 notifyEmail（不调 runBatch/notifyUsers），url 透传进 RenderedMessage', async () => {
    const runBatch = vi.fn(async () => result);
    const notifyUsers = vi.fn(async () => result);
    const notifyEmail = vi.fn(async () => result);
    const processor = { runBatch, notifyUsers, notifyEmail } as unknown as NotifyProcessor;

    await expect(
      dispatchNotifyJob(processor, { data: { projectId: 7, revisions: [101], batchId: 'review-report:9', email } }),
    ).resolves.toEqual(result);

    expect(runBatch).not.toHaveBeenCalled();
    expect(notifyUsers).not.toHaveBeenCalled();
    expect(notifyEmail).toHaveBeenCalledWith(7, email.address, {
      title: email.title,
      markdown: email.body,
      level: 'info', // 报告是 info 级：由本层定，载荷不携带
      url: email.url,
    });
  });

  it('email 带 resendOf（通知中心重发）→ 通知行 id 透传给 notifyEmail', async () => {
    const notifyEmail = vi.fn(async () => result);
    const processor = { notifyEmail } as unknown as NotifyProcessor;

    await dispatchNotifyJob(processor, {
      data: { projectId: 7, revisions: [], batchId: 'notification-resend-55', email, resendOf: 55 },
    });

    expect(notifyEmail).toHaveBeenCalledWith(7, email.address, expect.any(Object), 55);
  });

  it('resendOf 非法（0 / 非整数 / 字符串）→ 抛错，不投递', async () => {
    const notifyEmail = vi.fn(async () => result);
    const processor = { notifyEmail } as unknown as NotifyProcessor;
    const bad = (resendOf: unknown) =>
      dispatchNotifyJob(processor, { data: { projectId: 7, revisions: [], batchId: 'b', email, resendOf } });

    await expect(bad(0)).rejects.toThrow(/resendOf/);
    await expect(bad(1.5)).rejects.toThrow(/resendOf/);
    await expect(bad('55')).rejects.toThrow(/resendOf/);
    expect(notifyEmail).not.toHaveBeenCalled();
  });

  it('email 与 direct 同给（契约说互斥，防御漂移）→ email 优先', async () => {
    const notifyUsers = vi.fn(async () => result);
    const notifyEmail = vi.fn(async () => result);
    const processor = { notifyUsers, notifyEmail } as unknown as NotifyProcessor;

    await dispatchNotifyJob(processor, {
      data: {
        projectId: 7,
        revisions: [101],
        batchId: 'b',
        direct: { userIds: [7], title: 't', body: 'b', link: null, level: 'info' },
        email,
      },
    });

    expect(notifyEmail).toHaveBeenCalledTimes(1);
    expect(notifyUsers).not.toHaveBeenCalled();
  });

  it('email 载荷非法（address 空/类型错、title/body 非字符串、url 非字符串）→ 抛错，不静默算空批次', async () => {
    const notifyEmail = vi.fn(async () => result);
    const processor = { notifyEmail } as unknown as NotifyProcessor;
    const bad = (over: Record<string, unknown>) =>
      dispatchNotifyJob(processor, { data: { projectId: 7, revisions: [1], batchId: 'b', email: { ...email, ...over } } });

    await expect(bad({ address: '' })).rejects.toThrow(/载荷非法/);
    await expect(bad({ address: 7 })).rejects.toThrow(/载荷非法/);
    await expect(bad({ title: null })).rejects.toThrow(/载荷非法/);
    await expect(bad({ body: 7 })).rejects.toThrow(/载荷非法/);
    await expect(bad({ url: 7 })).rejects.toThrow(/载荷非法/);
    expect(notifyEmail).not.toHaveBeenCalled();
  });
});

describe('NotifyProcessor.notifyEmail：报告邮件直发与兜底', () => {
  // 报告正文（远端不可信文本进落点前的口径由渲染层管，这里只造一条真实形态）
  const mail = {
    address: 'wangwenrong@four-faith.com',
    title: '代码 Review 报告：项目「监控平台」r101 需修改后通过',
    body: '评审编号：#9（r101）\n仓库：项目「监控平台」（https://svn.example.com/monitor）\n变更范围：1 个提交 / 3 个变更文件\n审查人：wushichuan、AI 初审（llm-rag）\n审查时间：2026-09-29T02:00:00.000Z → 2026-09-29T03:30:00.000Z\n审查结论：需修改后通过',
    url: 'https://kb.example.com/reviews/9?token=kbr_share',
  };
  const job = (over: Record<string, unknown> = {}) => ({
    data: { projectId: 7, revisions: [101], batchId: 'review-report:9', email: mail, ...over },
  });

  it('项目配了 email 渠道 → send 到载荷地址（url 进邮件「查看详情」行），不写任何站内信、不碰订阅/偏好/渲染', async () => {
    freezeAt('2026-09-29T10:00:00+08:00'); // 白天，但配合下面的全天静默
    const emailCh = fakeChannel('email');
    // 全天静默也不豁免直发：评审终态是一次性事件，且收件人不是平台用户、没有站内信可落——
    // 「静默期只写站内信」的降级路径对这条分支毫无意义，推送必须照发。
    const { processor, inbox, audits, query } = makeProcessor(
      { project: [projectRow({ quiet_hours: { from: '00:00', to: '23:59', tz: 'Asia/Shanghai' } })] },
      new Map([['email', emailCh.channel]]),
    );

    const r = await dispatchNotifyJob(processor, job());

    expect(r).toEqual({ subscribers: 1, pushed: 1, fallbackInbox: 0, quiet: true, failures: [] });
    expect(emailCh.send).toHaveBeenCalledTimes(1);
    expect(emailCh.sent[0]).toMatchObject({ address: mail.address });
    expect(emailCh.sent[0].msg).toMatchObject({ title: mail.title, markdown: mail.body, url: mail.url });
    // 收件人不是平台用户：零站内信（「站内信永远写入」的前提是收件人在平台里）
    expect(inbox).toHaveLength(0);
    // 分支判据：不查订阅/偏好、不碰 runBatch 的两遍渲染
    const sqls = query.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => /subscriptions|user_notify_prefs/.test(s))).toBe(false);
    expect(renderCtxs()).toHaveLength(0);
    // 成功也留痕：报告发给了哪个地址是事后唯一可查的事实
    expect(audits).toEqual([{ phase: 'review-report', address: mail.address }]);
  });

  it('项目未配 email 渠道 → 不静默丢：admin 站内信（附整份报告可人工转达）+ 审计 no-email-channel', async () => {
    const wecom = fakeChannel('wecom');
    const { processor, inbox, audits } = makeProcessor({ project: [projectRow()] }, new Map([['wecom', wecom.channel]]));

    const r = await dispatchNotifyJob(processor, job());

    expect(r).toEqual({ subscribers: 1, pushed: 0, fallbackInbox: 1, quiet: false, failures: [] });
    expect(wecom.send).not.toHaveBeenCalled();
    // 兜底站内信走 writeInboxToAdmins（单条 INSERT…SELECT FROM users WHERE role='admin'）
    expect(inbox).toHaveLength(1);
    expect(inbox[0].projectId).toBe(7);
    expect(inbox[0].title).toBe(`评审报告邮件未发出：${mail.title}`);
    expect(inbox[0].body).toContain(mail.address);
    expect(inbox[0].body).toContain('项目未配置 email 渠道');
    expect(inbox[0].body).toContain(mail.body); // 报告正文随兜底走，admin 转达不必去平台翻评审
    expect(inbox[0].body).toContain(`查看详情：${mail.url}`); // 分享 token 链接在兜底信里也不能丢
    // notification-resend-email：兜底写入时保存完整邮件载荷，供通知中心原样重发
    expect(JSON.parse(inbox[0].resendPayload!)).toEqual({
      kind: 'email',
      address: mail.address,
      title: mail.title,
      body: mail.body,
      url: mail.url,
    });
    expect(audits).toEqual([{ phase: 'review-report', address: mail.address, reason: 'no-email-channel' }]);
  });

  it('重发成功（带 resendOf）→ 回写发起行「（已重发成功）」，不新增站内信', async () => {
    const emailCh = fakeChannel('email');
    const { processor, inbox, noteUpdates } = makeProcessor({ project: [projectRow()] }, new Map([['email', emailCh.channel]]));

    const r = await processor.notifyEmail(7, mail.address, {
      title: mail.title, markdown: mail.body, level: 'info', url: mail.url,
    }, 55);

    expect(r).toEqual({ subscribers: 1, pushed: 1, fallbackInbox: 0, quiet: false, failures: [] });
    expect(inbox).toHaveLength(0);
    expect(noteUpdates).toEqual([{ id: 55, marker: '\n\n（已重发成功）', guard: '（已重发成功）' }]);
  });

  it('重发失败（带 resendOf）→ 不写成功标记，沿用兜底链路新增 admin 通知', async () => {
    const emailCh = fakeChannel('email', { fail: new Error('SMTP 535 认证失败') });
    const { processor, inbox, noteUpdates } = makeProcessor({ project: [projectRow()] }, new Map([['email', emailCh.channel]]));

    const r = await processor.notifyEmail(7, mail.address, {
      title: mail.title, markdown: mail.body, level: 'info', url: mail.url,
    }, 55);

    expect(r.fallbackInbox).toBe(1);
    expect(noteUpdates).toHaveLength(0);
    expect(inbox).toHaveLength(1);
    expect(inbox[0].resendPayload).toBeTruthy();
  });

  it('email 渠道重试耗尽 → 兜底 admin 站内信 + 审计 send-failed（带最后一次错误文案）', async () => {
    const emailCh = fakeChannel('email', { fail: new Error('SMTP 535 认证失败') });
    const { processor, inbox, audits } = makeProcessor(
      { project: [projectRow()] },
      new Map([['email', emailCh.channel]]),
    );

    const r = await dispatchNotifyJob(processor, job());

    expect(emailCh.send).toHaveBeenCalledTimes(3); // NOTIFY_CHANNEL_RETRY=3：与其它渠道同款退避重试
    expect(r).toEqual({ subscribers: 1, pushed: 0, fallbackInbox: 1, quiet: false, failures: [] });
    expect(inbox).toHaveLength(1);
    expect(inbox[0].body).toContain('email 渠道重试耗尽：SMTP 535 认证失败');
    expect(audits).toEqual([
      { phase: 'review-report', address: mail.address, reason: 'send-failed', message: 'SMTP 535 认证失败' },
    ]);
  });

  it('项目不存在 → 空结果零副作用（站内信/审计的外键会拒绝写入），不去解密渠道', async () => {
    const { processor, inbox, audits, channelsOf } = makeProcessor({ project: [] }, noChannels);

    const r = await dispatchNotifyJob(processor, job());

    expect(r).toEqual({ subscribers: 0, pushed: 0, fallbackInbox: 0, quiet: false, failures: [] });
    expect(inbox).toHaveLength(0);
    expect(audits).toHaveLength(0);
    expect(channelsOf).not.toHaveBeenCalled();
  });
});
