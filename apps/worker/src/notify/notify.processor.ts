import type { DataSource } from 'typeorm';
import {
  INBOX_MAX_BODY,
  NOTIFY_CHANNEL_RETRY,
  NOTIFY_LEVELS,
  NOTIFY_RETRY_BACKOFF_MS,
  isQuietAt,
  loadPlatformConfig,
  logInfo,
  logWarn,
  renderBatch,
  toProjectRelativePath,
  writeInbox,
  writeInboxToAdmins,
  type BatchRev,
  type ChannelKind,
  type CommitImpact,
  type NotifierChannel,
  type NotifyJobData,
  type NotifyLevel,
  type PlatformConfig,
  type QuietHours,
  type RenderedMessage,
  type RenderCtx,
} from '@kb/shared';
import type { LlmClient } from '@kb/llm-client';
import { selectSubscribers } from './filter';
import { llmFromConfig, summarizeCommits } from './summary';
import { writeAudit } from '../sync/audit';

export interface NotifyDeps {
  ds: DataSource;
  /** 项目级渠道开关：项目未配渠道 → 空 Map（只走站内信）。生产接 NotifyWorkerService.channelsFor */
  channelsOf: (projectId: number) => Promise<Map<ChannelKind, NotifierChannel>>;
  /**
   * LLM 客户端（T11 注入面）。
   * - 省略（`undefined`）→ 按平台配置 `PlatformConfig.llm` 自建；三要素不齐则为 null；
   * - 显式 `null` → 本进程确定不做摘要（未配 KB_LLM_* 的部署、或测试夹具）。
   */
  llm?: LlmClient | null;
}

export interface NotifyFailure {
  userId: number;
  kind: ChannelKind;
  error: string;
}

export interface NotifyResult {
  /** 本批次选中的收件人（订阅过滤后 / notifyUsers 传入的） */
  subscribers: number;
  /**
   * **成功推送到至少一个渠道的用户数——单位是「人」，不是「渠道」。**
   * 一个用户配了三个渠道、成两个败一个，也只 `+1`（逐 (用户,渠道) 的细节由 `failures` 承担）。
   * 读审计时它与 `subscribers` / `fallbackInbox` 同单位，合起来是一条漏斗。
   */
  pushed: number;
  /**
   * **只能靠站内信到达的用户数**：未配地址 / 项目未启用其渠道 / 全部渠道投递失败。
   * 「渠道投递失败」计入本计数是 design §7 的落点语义（渠道失败 → 站内信兜底）；
   * **不含**静默期内被跳过的 info 用户——那些人站内信已写入，只是没推送，由 `quiet` 表达。
   */
  fallbackInbox: number;
  /**
   * 此刻是否处于项目静默时段（与是否真的跳过了推送无关，供审计判断「静默是否生效」）。
   * 读审计的先决条件：`pushed + fallbackInbox ≤ subscribers`，差额 = 静默期内被跳过的 info 用户数
   * （两个计数都不进），故静默批次里 `pushed` 为 0 **不等于**「没人收到」——先看本字段。
   */
  quiet: boolean;
  /** 逐 (用户, 渠道) 的投递失败记录；上限即重试耗尽后仍失败的组合数 */
  failures: NotifyFailure[];
}

/** commits 表投影（只取通知渲染真正读到的列） */
interface CommitRow {
  revision: number;
  author: string;
  commit_date: Date | string;
  message: string;
  changed_files: string[] | null;
  impact: CommitImpact | null;
}

/** 项目行投影：product_slug 来自 products（通知标题与徽标要产品口径，与 api 同款 join） */
interface ProjectRow {
  name: string;
  slug: string;
  /** svn 项目 URL：把 `commits.changed_files` 的仓库根相对路径剥成项目相对（见 changedFilesOf） */
  svn_url: string;
  product_slug: string;
  quiet_hours: QuietHours | null;
  /** T11：项目级 AI 摘要开关（迁移 1760000000002，默认 false） */
  llm_summary_enabled: boolean;
}

/**
 * 把某条提交的 `changed_files` 归一成**项目相对路径**再喂给订阅匹配。
 *
 * 为什么必须归一（T20 实测的跨任务接缝）：写 `changed_files` 的是同步管道的
 * `svn log`（`svn-sync.processor.ts`），它给的是**仓库根锚定**路径（FGV100 实测形如
 * `/trunk/NVR_APP/branches/projectMixmultiple/libStore/x.c`）；而 `matchPath` 的契约
 * （`@kb/shared/glob.ts` 文件头）与影响面（`commits.impact.files[].path`，走
 * `toProjectRelativePath`）都是**项目相对**。不归一的话，管理端按 UI 提示写的
 * `libStore/**`、`app/video/**` 这类 pattern 在生产里**永不命中**——通知静默漏发，
 * 而整条链路没有任何报错。
 *
 * ⚠ 不要以为「svn_url 已是项目目录时这里是空操作」——**恰恰相反**：FGV100 的 `svn_url`
 * **就是**项目目录（`…/branches/projectMixmultiple`），而 `svn log` 的路径仍是仓库根锚定的
 * `/trunk/...`。能剥掉 FGV100 的**只有** `toProjectRelativePath` 的第②步（按 svn_url 的
 * 最后一段 `projectMixmultiple` 定位并剥除）；第①步「剥仓库根」比的是不带前导 `/` 的
 * 仓库路径段，对以 `/` 开头的 log 路径**永不生效**。
 * （`svn-path.ts` 文件头里那句「空操作」描述的是 `svn diff` 的 Index 路径——它相对 URL 打印，
 * 适用前提不同，不可搬到这里。）
 * 删掉这次归一 = 上面那条「静默漏通知」整段复发；单测已按真实形态钉住
 * （用例名以「路径订阅吃的是**项目相对**路径」开头，见 `notify.processor.spec.ts`）。
 */
function changedFilesOf(project: ProjectRow, files: string[] | null): string[] {
  return (files ?? []).map((p) => toProjectRelativePath(project.svn_url, p));
}

interface PrefRow {
  user_id: number;
  kind: ChannelKind;
  address: string;
}

const EMPTY: NotifyResult = { subscribers: 0, pushed: 0, fallbackInbox: 0, quiet: false, failures: [] };

/** 正文被落点预算收口时追加的完整性信号 */
const INBOX_TRUNCATED_NOTE = '…（正文过长，未完整显示）';

/**
 * 定向消息的站内信正文按**落点预算**收口——`runBatch` 走 `renderBatch` 的 `maxChars`，这里是它的对偶。
 *
 * 为什么需要：`notifyUsers` 的正文由调用方渲染，本层无法像 `renderBatch` 那样按结构折叠，而
 * `writeInbox` 的 `clip(body, INBOX_MAX_BODY)` 是**最后防线**——它一触发就静默吃掉尾部，收件箱里
 * 只剩「看起来完整」的半条消息（正是 T10 在 `runBatch` 路径专门规避的失败模式，T10 审查 M-3）。
 *
 * 两条约束：
 * 1. 先扣掉提示语自身的长度再切 ⇒ 正文 ≤ 落点预算，且「这里被截过」一定留在可见范围内
 *    （不会被自己的提示语挤掉），落点那条 INSERT 的 `clip` 永远拿不到「静默截断」的机会；
 * 2. 切在**整行边界**（保留该行与换行）⇒ 提示语独占一行，正文里不留半行残句；无换行可切时硬切。
 *
 * 正文本就在预算内时**逐字返回**，不做任何改动（定向消息的常态即此）。
 */
function clipForInbox(msg: RenderedMessage): RenderedMessage {
  if (msg.markdown.length <= INBOX_MAX_BODY) return msg;
  const room = INBOX_MAX_BODY - INBOX_TRUNCATED_NOTE.length;
  const clipped = msg.markdown.slice(0, room);
  const lastBreak = clipped.lastIndexOf('\n');
  const cut = lastBreak === -1 ? clipped : clipped.slice(0, lastBreak + 1);
  return { ...msg, markdown: cut + INBOX_TRUNCATED_NOTE };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * 通知编排中枢（design §3.4–3.6）：把纯函数（订阅过滤 / 静默判定 / 聚合渲染）与资产
 * （渠道装配 / 站内信写入面）接线成生产路径，T13/T19 复用 `notifyUsers()` 做指派通知与告警。
 *
 * 三条不可动摇的纪律：
 * 1. **站内信永远写入**（§3.6）：它不是「渠道之一」而是落点，未配地址 / 项目无渠道 / 投递失败都要写，
 *    且**先写再推**——推送失败与静默都不改变「这件事已经进了收件箱」。
 * 2. **渠道失败不阻塞**（§7）：重试有限次 → 记 failures + `notify/error` 审计 → 继续下一个订阅者。
 *    本类除数据库不可达外不抛错。
 * 3. **聚合单位 = 一次批次**（§3.4）：批次内 N 个 revision 渲染成一条，每人只收一条。
 *
 * 渲染两遍的理由（T9 交接 + 协调者补充 B）：渠道正文没有落点宽度约束，保持「最多列 maxRevs 条」的
 * 原语义；站内信要落进 `notifications.body`，必须带 `maxChars` 预算渲染——否则 `writeInbox` 的防御性
 * 截断会**静默吃掉**大半正文连「另有 N 个提交」一起，收件箱里只剩「看起来完整」的半条消息。
 */
export class NotifyProcessor {
  private readonly ds: DataSource;
  private readonly channelsOf: (projectId: number) => Promise<Map<ChannelKind, NotifierChannel>>;
  private readonly cfg: PlatformConfig;
  private readonly llm: LlmClient | null;

  constructor(deps: NotifyDeps) {
    this.ds = deps.ds;
    this.channelsOf = deps.channelsOf;
    // 与 ImpactProcessor 同款：配置在构造期读一次（进程级不变），测试用 env 覆盖即可命中
    this.cfg = loadPlatformConfig(process.cwd());
    // 省略注入面 → 按平台配置自建（生产路径）；显式 null → 本进程不做摘要
    this.llm = deps.llm !== undefined ? deps.llm : llmFromConfig(this.cfg);
  }

  /** 批次一条聚合消息；每人一条；站内信永远写入 */
  async runBatch(projectId: number, revisions: number[], batchId: string): Promise<NotifyResult> {
    const startedAt = Date.now();
    const project = await this.project(projectId);
    if (!project) {
      logWarn('notify', `项目 ${projectId} 不存在，跳过批次 ${batchId}（站内信/审计的外键会拒绝写入）`);
      return { ...EMPTY };
    }

    const rows = (await this.ds.query(
      `SELECT revision, author, commit_date, message, changed_files, impact
         FROM commits WHERE project_id=$1 AND revision = ANY($2) ORDER BY revision`,
      [projectId, revisions],
    )) as CommitRow[];

    // 批内没有已知的 commits 行（空批次 / 全部 revision 已被清理）：不发「0 个新提交」这种空通知
    if (rows.length === 0) return { ...EMPTY };
    logInfo('notify', `通知批次开始：项目 ${projectId}（${project.name}），${rows.length} 个 revision（batchId=${batchId}）`);

    const subs = (await this.ds.query(
      `SELECT user_id, path_pattern FROM subscriptions WHERE project_id=$1`,
      [projectId],
    )) as Array<{ user_id: number; path_pattern: string }>;
    const userIds = selectSubscribers(
      subs.map((s) => ({ userId: s.user_id, pathPattern: s.path_pattern ?? '' })),
      rows.map((r) => changedFilesOf(project, r.changed_files)),
    );

    const quiet = isQuietAt(new Date(), project.quiet_hours);
    // T11：AI 摘要必须在**两遍渲染之前**生成——两遍（渠道正文 + 站内信正文）共用同一份 revs，
    // 因此每条 revision 只调一次 LLM，且渠道与落点看到的是同一段摘要（不会一边有一边没有）。
    // 摘要失败一律在 summarizeCommits 内部降级为原 message，不影响下面的投递路径。
    const revs = await this.summarize(project, rows);
    const ctx = this.renderCtx(project, projectId, rows);
    const result = await this.deliver(
      projectId,
      userIds,
      // 渠道正文：无落点预算（正文可能很长，由 maxRevs 折叠）
      renderBatch(revs, ctx),
      // 站内信正文：必须带预算，保证落点不静默截断（见类注释）
      renderBatch(revs, { ...ctx, maxChars: INBOX_MAX_BODY }),
      quiet,
      // 站内信 link 是**站内相对路径**（绝对链接由渲染层的 msg.url 承担）
      `/reviews?projectId=${projectId}`,
    );
    await this.audit(projectId, {
      batchId,
      revs: rows.length,
      subscribers: result.subscribers,
      pushed: result.pushed,
      fallbackInbox: result.fallbackInbox,
      quiet: result.quiet,
    });
    logInfo(
      'notify',
      `通知批次完成：项目 ${projectId}（${project.name}）${rows.length} 条提交 → 订阅 ${result.subscribers} 人` +
        `、推送 ${result.pushed}、仅站内信 ${result.fallbackInbox}${result.quiet ? '（静默时段）' : ''}` +
        `，耗时 ${Date.now() - startedAt}ms`,
    );
    return result;
  }

  /**
   * 定向通知：指派通知 / 评审结果 / 告警。
   * - `level==='alert'` 时无视静默（§3.5：同步失败、引擎故障不受静默限制）；
   * - `level==='info'` 时静默期内只写站内信；
   * - **只对传入的 userIds 生效**，不查订阅表、不向订阅者扩散。
   */
  async notifyUsers(
    projectId: number,
    userIds: number[],
    msg: RenderedMessage,
    link: string | null,
  ): Promise<NotifyResult> {
    const project = await this.project(projectId);
    if (!project) {
      logWarn('notify', `项目 ${projectId} 不存在，跳过定向通知（站内信/审计的外键会拒绝写入）`);
      return { ...EMPTY };
    }
    const quiet = isQuietAt(new Date(), project.quiet_hours);
    // 渠道与站内信用**两条不同口径**的正文（同 runBatch 的两轴）：
    // - 渠道侧原样：定向消息按设计是短消息，渠道语义与 runBatch 一致（渠道可有长正文，不因落点预算被截）；
    // - 站内信侧按落点预算收口：`writeInbox` 的 `clip(1000)` 是**最后防线**，不能靠它静默吃掉截断——
    //   落点必须是「看起来完整、实际也完整」的那一行。定向消息通常远短于预算，故绝大多数情况下逐字不变。
    const result = await this.deliver(projectId, userIds, msg, clipForInbox(msg), quiet, link);
    await this.audit(projectId, {
      phase: 'direct',
      subscribers: result.subscribers,
      pushed: result.pushed,
      fallbackInbox: result.fallbackInbox,
      quiet: result.quiet,
    });
    return result;
  }

  /**
   * 任意地址直发（review-result-email-report）：评审报告邮件的收件人是**规则推导邮箱**
   * （svn author 剥尾部数字 + 域名），不是平台用户——与 `notifyUsers` 的三点差异都源于
   * 「收件人不在平台里」：
   * - 不查 user_notify_prefs / subscriptions，收件地址由载荷直接给出；
   * - **不写提交者站内信**（「站内信永远写入」的纪律前提是收件人是平台用户，这里没有可写的）；
   * - **不受静默时段限制**：评审终态是一次性事件，单人单封，没有「批量打扰」的量级可言。
   *
   * 兜底纪律（绝不静默丢）：项目未配 email 渠道 / 发送重试耗尽 → admin 站内信（附整份报告，
   * admin 可直接人工转达）+ `notify/error` 审计，两者自身失败只留日志（同 `audit` 的不打挂纪律）。
   * 成功也写 `notify/ok` 审计（`{phase:'review-report', address}`）——「报告发给了谁」是事后
   * 唯一可查的事实（收件人不在平台里，没有站内信可对账）。
   */
  async notifyEmail(projectId: number, address: string, msg: RenderedMessage, resendOf?: number): Promise<NotifyResult> {
    const project = await this.project(projectId);
    if (!project) {
      logWarn('notify', `项目 ${projectId} 不存在，跳过报告邮件直发（站内信/审计的外键会拒绝写入）`);
      return { ...EMPTY, failures: [] };
    }

    const channel = (await this.channelsOf(projectId)).get('email');
    // quiet 只如实记录「此刻处于静默」（与是否跳过推送无关，字段文档口径）——本分支
    // 不受静默限制，审计里 quiet=true + pushed=1 读作「静默豁免」，与 alert 级定向同款。
    const quiet = isQuietAt(new Date(), project.quiet_hours);
    if (!channel) {
      await this.reportEmailFallback(projectId, address, msg, 'no-email-channel');
      return { ...EMPTY, subscribers: 1, fallbackInbox: 1, quiet, failures: [] };
    }

    const error = await this.push(channel, address, msg);
    if (error === null) {
      await this.audit(projectId, { phase: 'review-report', address });
      // 通知中心重发：成功后在发起重发的那条通知正文追加标记（只写一次）。
      if (resendOf !== undefined) await this.markResendSucceeded(resendOf);
      return { ...EMPTY, subscribers: 1, pushed: 1, quiet, failures: [] };
    }
    await this.reportEmailFallback(projectId, address, msg, 'send-failed', error);
    return { ...EMPTY, subscribers: 1, fallbackInbox: 1, quiet, failures: [] };
  }

  /**
   * 报告邮件兜底：admin 站内信 + error 审计。站内信附**整份报告正文**（按落点预算收口，
   * `clipForInbox` 保证截断可见），admin 转达时不必再去平台翻评审；审计 detail 白名单
   * `{phase, address, reason[, message]}`——address 是规则推导的工作邮箱，无凭据材料。
   */
  private async reportEmailFallback(
    projectId: number,
    address: string,
    msg: RenderedMessage,
    reason: 'no-email-channel' | 'send-failed',
    message?: string,
  ): Promise<void> {
    const why = reason === 'no-email-channel' ? '项目未配置 email 渠道' : `email 渠道重试耗尽：${message ?? '未知错误'}`;
    try {
      await writeInboxToAdmins(
        this.ds,
        projectId,
        `评审报告邮件未发出：${msg.title}`,
        `收件人 ${address} 的评审报告邮件未能发出（${why}），请人工转达。\n\n${clipForInbox(msg).markdown}` +
          // review-share-token：分享链接在 msg.url（带 token），兜底信同样带上，
          // 否则「邮件没发出去」时 admin 连可转达的只读链接都没有。
          (msg.url ? `\n\n查看详情：${msg.url}` : ''),
        null,
        'info',
        // notification-resend-email：保存完整邮件载荷（不受站内信正文 1000 字截断影响），
        // 供通知中心「重发」原样复用。body 用未裁剪的 msg.markdown。
        { kind: 'email', address, title: msg.title, body: msg.markdown, ...(msg.url ? { url: msg.url } : {}) },
      );
    } catch (e) {
      logWarn('notify', `项目 ${projectId} 报告邮件兜底站内信未写入：${errorText(e)}`);
    }
    try {
      await writeAudit(this.ds, projectId, 'notify', 'error', {
        phase: 'review-report',
        address,
        reason,
        ...(message !== undefined ? { message } : {}),
      });
    } catch (e) {
      logWarn('notify', `项目 ${projectId} 报告邮件兜底审计未写入：${errorText(e)}`);
    }
  }

  /**
   * 通知中心重发成功后的回写：在发起重发的那条通知正文末尾追加「（已重发成功）」。
   * 只写一次（正文已含标记则不再追加）；行不存在/DB 异常只告警，不影响已成功的邮件投递。
   */
  private async markResendSucceeded(notificationId: number): Promise<void> {
    try {
      await this.ds.query(
        `UPDATE notifications SET body = body || $2 WHERE id = $1 AND position($3 in body) = 0`,
        [notificationId, '\n\n（已重发成功）', '（已重发成功）'],
      );
    } catch (e) {
      logWarn('notify', `重发成功标记写入失败（通知 ${notificationId}）：${errorText(e)}`);
    }
  }

  /**
   * 投递编排（design §3.4–3.6 的逐步展开）。`channelMsg` 给渠道、`inboxMsg` 给收件箱——
   * 两者正文口径一致，只在折叠预算上不同（见类注释）。
   */
  private async deliver(
    projectId: number,
    userIds: number[],
    channelMsg: RenderedMessage,
    inboxMsg: RenderedMessage,
    quiet: boolean,
    link: string | null,
  ): Promise<NotifyResult> {
    const result: NotifyResult = { ...EMPTY, quiet, failures: [] };
    if (userIds.length === 0) return result; // 没人可发：不去解密凭据、不查偏好
    result.subscribers = userIds.length;

    const channels = await this.channelsOf(projectId);
    const prefs = await this.prefsOf(userIds);

    for (const userId of userIds) {
      // ① 站内信永远写入，且**先于**推送：静默与渠道失败都不改变「这件事已进收件箱」
      await writeInbox(this.ds, userId, projectId, inboxMsg.title, inboxMsg.markdown, link, inboxMsg.level);

      // ② 静默期内 info 只落站内信（alert 豁免，见 notifyUsers）
      if (quiet && channelMsg.level === 'info') continue;

      // ③ 可用渠道 = 该用户配了地址的渠道 ∩ 项目已启用的渠道
      const targets = (prefs.get(userId) ?? []).filter((p) => channels.has(p.kind));
      if (targets.length === 0) {
        result.fallbackInbox += 1; // 未配地址 / 项目未启用其渠道
        continue;
      }

      let reached = false;
      for (const target of targets) {
        const error = await this.push(channels.get(target.kind)!, target.address, channelMsg);
        if (error === null) {
          reached = true;
          continue;
        }
        result.failures.push({ userId, kind: target.kind, error });
        await this.auditFailure(projectId, userId, target.kind, error);
      }
      if (reached) result.pushed += 1;
      else result.fallbackInbox += 1; // 全部渠道都失败 → 该用户只能靠站内信到达（§7）
    }
    return result;
  }

  /** 投递一条，失败按指数退避重试到上限。返回 null 表示成功，否则为最后一次的错误文案 */
  private async push(channel: NotifierChannel, address: string, msg: RenderedMessage): Promise<string | null> {
    let last = '未知错误';
    for (let attempt = 1; attempt <= NOTIFY_CHANNEL_RETRY; attempt += 1) {
      try {
        await channel.send({ address }, msg);
        return null;
      } catch (e) {
        last = errorText(e);
        if (attempt < NOTIFY_CHANNEL_RETRY) {
          await sleep(NOTIFY_RETRY_BACKOFF_MS * 2 ** (attempt - 1));
        }
      }
    }
    return last;
  }

  /** 一次查询取回全部收件人的偏好，避免每人一次往返 */
  private async prefsOf(userIds: number[]): Promise<Map<number, Array<{ kind: ChannelKind; address: string }>>> {
    const rows = (await this.ds.query(
      `SELECT user_id, kind, address FROM user_notify_prefs WHERE user_id = ANY($1)`,
      [userIds],
    )) as PrefRow[];
    const map = new Map<number, Array<{ kind: ChannelKind; address: string }>>();
    for (const row of rows) {
      const list = map.get(row.user_id) ?? [];
      list.push({ kind: row.kind, address: row.address });
      map.set(row.user_id, list);
    }
    return map;
  }

  private async project(projectId: number): Promise<ProjectRow | null> {
    const rows = (await this.ds.query(
      `SELECT p.name, p.slug, p.svn_url, p.quiet_hours, p.llm_summary_enabled, pr.slug AS product_slug
         FROM projects p JOIN products pr ON pr.id = p.product_id WHERE p.id=$1`,
      [projectId],
    )) as ProjectRow[];
    return rows[0] ?? null;
  }

  private renderCtx(project: ProjectRow, projectId: number, rows: CommitRow[]): RenderCtx {
    const impacts: Record<number, CommitImpact | null> = {};
    for (const r of rows) impacts[r.revision] = r.impact ?? null;
    return {
      projectName: project.name,
      productSlug: project.product_slug,
      projectSlug: project.slug,
      projectId,
      impacts,
      // 未配（空串已被 config 归一为 undefined）→ renderBatch 生成相对链接
      webBaseUrl: this.cfg.webBaseUrl,
      // 条数上限显式传：不传则 KB_NOTIFY_MAX_REVS_PER_MESSAGE 在渲染路径永不生效
      maxRevs: this.cfg.notify.maxRevsPerMessage,
    };
  }

  /**
   * T11：按**项目级开关**决定是否生成 AI 摘要（design §3.4 的「摘要」列）。
   *
   * 开关为假、或本进程没有可用 LLM（未配 KB_LLM_*）→ 原样返回，一次请求都不发：
   * 「项目没开摘要」不该白烧内网额度，「平台没配 LLM」也不该是个错误。
   * 生成本身不抛错（见 `summarizeCommits`），因此这里也不需要 try/catch。
   */
  private async summarize(project: ProjectRow, rows: CommitRow[]): Promise<BatchRev[]> {
    const revs = toBatchRevs(rows);
    if (!project.llm_summary_enabled) return revs;
    return summarizeCommits(revs, { llm: this.llm, enabled: true });
  }

  /** 审计写入是失败路径的一部分，自身失败（如 DB 抖动）不得打挂通知 */
  private async audit(projectId: number, detail: Record<string, unknown>): Promise<void> {
    try {
      await writeAudit(this.ds, projectId, 'notify', 'ok', detail);
    } catch (e) {
      logWarn('notify', `项目 ${projectId} 审计未写入：${errorText(e)}`);
    }
  }

  private async auditFailure(projectId: number, userId: number, kind: ChannelKind, message: string): Promise<void> {
    try {
      // kind 必须留在 notify 域：T5 的告警幂等闸按 kind='watch' 取最后一条判事故（跨任务教训②）
      await writeAudit(this.ds, projectId, 'notify', 'error', { phase: 'channel-failed', userId, kind, message });
    } catch (e) {
      logWarn('notify', `项目 ${projectId} 渠道失败审计未写入：${errorText(e)}`);
    }
  }
}

/** commits 行 → 渲染输入（远端时间是 Date，渲染层按 ISO 串展示） */
function toBatchRevs(rows: CommitRow[]): BatchRev[] {
  return rows.map((r) => {
    const date = r.commit_date instanceof Date ? r.commit_date : new Date(String(r.commit_date));
    return {
      revision: r.revision,
      author: r.author,
      date: Number.isNaN(date.getTime()) ? '' : date.toISOString(),
      message: r.message,
    };
  });
}

/**
 * notify 队列的 job 入口（`{ projectId, revisions, batchId }`，由 impact 处理器投递）。
 *
 * 载荷非法**直接抛错**：交给 BullMQ 重试与终态化，而不是当作「空批次」静默跑完——
 * 静默算空会让「通知没发出去」变成无信号故障（与 ImpactWorkerService.dispatch 同口径）。
 * 声明为 async 是为了保持 promise 契约：坏载荷以 **rejected promise** 失败而非同步抛
 * （与 ImpactWorkerService.downstreamRouter 同一纪律）。
 *
 * 三条分支（T13 追加 direct；review-result-email-report 追加 email）：
 * - 无 `direct`/`email` → `runBatch`：按本批次做订阅过滤 + 聚合渲染 + 广播（原语义，逐字不变）；
 * - 有 `direct` → `notifyUsers`：只发给 `direct.userIds`，**不查订阅表、不做聚合渲染**。
 *   评审结果回流走这条，是因为 api 侧不持有渠道解密能力（design §3.2：解密只在 worker），
 *   api 只投「通知谁、说什么」；
 * - 有 `email` → `notifyEmail`：**任意地址直发**（评审报告邮件的收件人是规则推导邮箱，不是
 *   平台用户），与 `direct` 互斥且 email 优先（api 侧两条路径分流构造，不会同给）。
 */
export async function dispatchNotifyJob(
  processor: NotifyProcessor,
  job: { data?: unknown },
): Promise<NotifyResult> {
  const { projectId, revisions, batchId, direct, email, resendOf } = (job?.data ?? {}) as Partial<NotifyJobData>;
  if (typeof projectId !== 'number' || !Array.isArray(revisions) || typeof batchId !== 'string') {
    throw new Error(`notify job 载荷非法：${JSON.stringify(job?.data)}`);
  }
  // notification-resend-email：只有通知中心重发会带 resendOf（通知行 id），必须是正整数。
  if (resendOf !== undefined && (typeof resendOf !== 'number' || !Number.isInteger(resendOf) || resendOf <= 0)) {
    throw new Error(`notify job 的 resendOf 非法：${JSON.stringify(resendOf)}`);
  }
  const mail = parseEmail(email);
  if (mail) {
    const msg = {
      title: mail.title,
      markdown: mail.body,
      level: 'info' as const,
      ...(mail.url ? { url: mail.url } : {}),
    };
    return resendOf === undefined
      ? processor.notifyEmail(projectId, mail.address, msg)
      : processor.notifyEmail(projectId, mail.address, msg, resendOf);
  }
  const d = parseDirect(direct);
  if (d) {
    return processor.notifyUsers(
      projectId,
      d.userIds,
      { title: d.title, markdown: d.body, level: d.level },
      d.link,
    );
  }
  return processor.runBatch(projectId, revisions, batchId);
}

/**
 * `direct` 的载荷校验：**缺省返回 null**（老载荷逐字兼容），给了就必须完整合法。
 *
 * 校验放在入口而不是散进 `notifyUsers`：`notifyUsers` 是给 worker 内部（指派/告警/升级）
 * 直接调用的编排面，它的入参是已渲染好的 `RenderedMessage`；只有从**队列**进来的数据
 * 才需要这道关。非法即抛错（与上面的载荷纪律一致），不做「猜一半」的宽容解析。
 */
function parseDirect(value: unknown): NonNullable<NotifyJobData['direct']> | null {
  if (value === undefined) return null;
  const bad = (why: string): never => {
    throw new Error(`notify job 的 direct 载荷非法（${why}）：${JSON.stringify(value)}`);
  };
  if (typeof value !== 'object' || value === null) bad('不是对象');
  const d = value as Record<string, unknown>;
  if (!Array.isArray(d.userIds) || d.userIds.some((u) => typeof u !== 'number')) bad('userIds 必须是数字数组');
  if (typeof d.title !== 'string') bad('title 必须是字符串');
  if (typeof d.body !== 'string') bad('body 必须是字符串');
  if (!NOTIFY_LEVELS.includes(d.level as NotifyLevel)) bad('level 必须是 info/alert');
  if (d.link !== null && typeof d.link !== 'string') bad('link 必须是字符串或 null');
  return {
    userIds: d.userIds as number[],
    title: d.title as string,
    body: d.body as string,
    level: d.level as NotifyLevel,
    link: d.link as string | null,
  };
}

/**
 * `email` 的载荷校验：与 `parseDirect` 同一纪律——缺省返回 null（老载荷逐字兼容），
 * 给了就必须完整合法，非法即抛错交给 BullMQ 终态化，不做「猜一半」的宽容解析。
 * 与 `direct` 互斥（dto 契约）：万一同时出现按 email 走——收件地址显式给出的载荷语义更具体。
 */
function parseEmail(value: unknown): NonNullable<NotifyJobData['email']> | null {
  if (value === undefined) return null;
  const bad = (why: string): never => {
    throw new Error(`notify job 的 email 载荷非法（${why}）：${JSON.stringify(value)}`);
  };
  if (typeof value !== 'object' || value === null) bad('不是对象');
  const e = value as Record<string, unknown>;
  if (typeof e.address !== 'string' || e.address === '') bad('address 必须是非空字符串');
  if (typeof e.title !== 'string') bad('title 必须是字符串');
  if (typeof e.body !== 'string') bad('body 必须是字符串');
  if (e.url !== undefined && typeof e.url !== 'string') bad('url 必须是字符串');
  return {
    address: e.address as string,
    title: e.title as string,
    body: e.body as string,
    ...(e.url !== undefined ? { url: e.url as string } : {}),
  };
}
