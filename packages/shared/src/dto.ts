import type { AiEngine, IndexStatus, NotifyLevel, ProjectStatus, UserRole } from './constants';

export interface UserViewDto { id: number; username: string; role: UserRole }
export interface ProductViewDto { id: number; slug: string; name: string; status: 'active' | 'disabled' }
export interface ProjectViewDto {
  id: number;
  productSlug: string;
  slug: string;
  name: string;
  svnUrl: string;
  hasCredentials: boolean;
  usernameMasked: string | null;
  /** 已配置 CA 信任链（caPem）——语义跟随 mTLS 改名后的 caPem 字段 */
  hasCert: boolean;
  /** 已配置 mTLS 客户端证书（clientCertP12Base64）——web 表单要区分「信任 CA」与「客户端证书」两件套 */
  hasClientCert: boolean;
  status: ProjectStatus;
  indexStatus: IndexStatus;
  lastSyncedRev: number | null;
  errorMsg: string | null;
  workdir: string;
  // —— svn-commit-notify-review：项目级配置（T22 的读写入口；既有字段一字未动） ——
  // 只有 `hookTokenMasked` 一个 hook 字段：密文三元组与明文**永远**不下发（见 projects.view.ts）
  watchIntervalSec: number | null;
  quietHours: { from: string; to: string; tz: string } | null;
  autoReview: boolean;
  defaultReviewerIds: number[] | null;
  reviewTimeoutHours: number | null;
  reviewEscalateHours: number | null;
  aiReviewEnabled: boolean;
  aiEngine: AiEngine;
  llmSummaryEnabled: boolean;
  hookTokenMasked: string | null;
  /** project-disable：停用时刻（ISO 或 null）。非 null 即「已停用」，读侧只标注不拦截。 */
  disabledAt: string | null;
  /** 已登记的设备型号（customization-entry；空数组=未登记）。型号配置页与录入页下拉的数据源。 */
  models: string[];
}
export interface SyncEventViewDto { id: number; kind: string; status: string; detail: unknown; createdAt: string }
export interface SyncJobDto { jobId: string }

export interface SvnSyncJobData { projectId: number; mode?: 'auto' | 'reindex' }
export function syncJobId(projectId: number): string {
  return `project:${projectId}:sync`;
}

// —— svn-commit-notify-review：监听 / 影响面 / 通知 / 评审 / AI 初审的队列载荷与幂等 jobId ——
// jobId 前缀由 shared 统一约定，api（生产端）与 worker（消费端）必须用同一份函数，避免字符串漂移。
// 注意 bullmq 对自定义 jobId 的限制：含 ':' 时冒号分段数必须**恰好为 3**（兼容老 repeatable 口径），
// 否则 `queue.add` 直接抛 `Custom Id cannot contain :`。故 2 段的函数禁止当 jobId 用（见各自注释）。
export interface WatchJobData { projectId: number }
/** 空载荷：唤醒扫描是全量 tick，不带参数 */
export interface WatchScanJobData { }
export interface ImpactJobData { projectId: number; revisions: number[]; batchId: string }
/**
 * 提交通知批次载荷。
 *
 * `direct` 是 T13 追加的**定向投递**分支（可选，老载荷逐字兼容）：存在时 worker 的
 * `dispatchNotifyJob` 走 `notifyUsers` 而不是订阅广播——评审结果回流用它是为了**不经过
 * api 侧的渠道解密能力**（design §3.2：解密只在 worker），api 只把「通知谁、说什么」投进
 * 队列，站内信写入与渠道推送都在 worker 收口。
 */
export interface NotifyJobData {
  projectId: number;
  revisions: number[];
  batchId: string;
  /** 定向投递：存在时只发给 `userIds`，不查订阅表、不向订阅者扩散 */
  direct?: {
    userIds: number[];
    title: string;
    body: string;
    /** 站内相对路径（绝对链接由渲染层承担），无链接为 null */
    link: string | null;
    level: NotifyLevel;
  };
  /**
   * 任意地址直发（review-result-email-report）：存在时 worker 把 `title`/`body` 经该项目的
   * email 渠道**直接发到 address**——收件人不是平台用户（规则推导邮箱），不查偏好/订阅、
   * 不写提交者站内信。与 `direct` 互斥，`email` 优先（api 侧两条路径分流构造，不会同给）；
   * 无 email 渠道或发送失败由 worker 降级 admin 站内信 + 审计，不静默丢。
   */
  email?: {
    address: string;
    title: string;
    body: string;
    /**
     * 可选「查看详情」绝对链接（报告渲染层 `renderReviewReport` 的 url 产物：配了
     * webBaseUrl 才有）。email 渠道仅在存在时拼「查看详情：」行，收件人在平台外，
     * 相对路径没有意义——未配基座时缺席即可，worker 不得自行拼造。
     */
    url?: string;
  };
  /**
   * 通知中心「重发」的通知行 id（notification-resend-email）：仅在 email 载荷重发时出现。
   * worker 发送成功后把该行正文追加「（已重发成功）」；失败走既有兜底通知，不改该行。
   */
  resendOf?: number;
}
/**
 * 建评审批次载荷。
 *
 * `manual` 是历史页「加入评审」的**手动批次**标记（可选，老载荷逐字兼容）：存在时 worker
 * 的 runBatch 跳过 `auto_review` 开关闸——auto_review 管「提交来了要不要**自动**建评审」，
 * 手动加入是用户在历史页上的明确意志，不该被「项目没开自动评审」挡住（其余流程——路由
 * 指派、变更文件落库、超时提醒、AI 初审——与自动批次完全一致）。
 */
export interface ReviewJobData {
  projectId: number;
  revisions: number[];
  batchId: string;
  /** 手动加入评审（历史页「加入评审」按钮投的批次） */
  manual?: true;
}
/**
 * `engine`/`force` 是评审页「重新初审（换引擎对比）」的**手动重跑**载荷（可选，老载荷逐字
 * 兼容）：存在时 worker 绕过 `ai_state='done'` 幂等闸、并强制用该引擎（不再读项目配置），
 * 同引擎的上一轮 AI 评论整组替换——两个引擎的结论得以在同一笔评审里并存供对比。
 */
export interface AiReviewJobData {
  reviewId: number;
  /** 重跑用的引擎（`AI_ENGINES` 之一） */
  engine?: AiEngine;
  /** 强制重跑：`ai_state='done'` 的评审也再跑一次 */
  force?: true;
}
export interface ReviewTimeoutJobData { reviewId: number; escalate: boolean }

/** 禁止作 bullmq jobId（2 段带冒号 → 抛 `Custom Id cannot contain :`）；仅作 upsertJobScheduler 的 schedulerId */
export function watchJobId(projectId: number): string {
  return `watch:${projectId}`;
}
/** 禁止作 bullmq jobId（2 段带冒号 → 抛 `Custom Id cannot contain :`）：唤醒 job 因此不设自定义 id */
export function watchNowJobId(projectId: number): string {
  return `watch-now:${projectId}`;
}
export function watchScanJobId(): string {
  return 'watch-scan';
}
export function impactJobId(projectId: number, batchId: string): string {
  return `impact:${projectId}:${batchId}`;
}
export function notifyJobId(projectId: number, batchId: string): string {
  return `notify:${projectId}:${batchId}`;
}
export function reviewJobId(projectId: number, batchId: string): string {
  return `review:${projectId}:${batchId}`;
}
/** 禁止作 bullmq jobId（2 段带冒号 → 抛 `Custom Id cannot contain :`） */
export function aiReviewJobId(reviewId: number): string {
  return `ai-review:${reviewId}`;
}
/**
 * 超时提醒的两个阶段：`remind` = 提醒评审人；`escalate` = 升级提醒 admin（最多一次）。
 * 两个阶段各投一个 delayed job，评审到达终态时**两个都要移除**。
 */
export type ReviewTimeoutPhase = 'remind' | 'escalate';
/**
 * **允许作 bullmq jobId**（恰好 3 段冒号，满足 bullmq 的自定义 id 限制）。
 *
 * 为什么带阶段：两个延迟任务必须能**定点移除**——终态时若只记住一个 jobId，另一个会在
 * 几小时/几天后照常炸出来提醒一个早已定稿的评审。阶段进 jobId 是最省事的定点手段
 * （不必额外持久化 jobId，评审 id + 阶段即可重算）。
 */
export function reviewTimeoutJobId(reviewId: number, phase: ReviewTimeoutPhase): string {
  return `review-timeout:${reviewId}:${phase}`;
}

// —— commit-diff 按需落库：历史页「查看 diff（单 rev）/ 对比（range）」的队列载荷与幂等 jobId ——
/** kind：'rev' = 单提交（svn diff -c，fromRev=rev-1/toRev=rev）；'range' = 任意两版 compare */
export interface CommitDiffJobData {
  projectId: number;
  kind: 'rev' | 'range';
  fromRev: number;
  toRev: number;
  /**
   * 项目相对子路径（文件或目录）：存在时 worker 只对 `${svnUrl}/${path}` 子树做 svn diff，
   * 大修订（几千文件）下整修订拉取必超时，子树拉取秒级（fgv100 r3958 实测单文件 0.05s）。
   * 落库行的 path 列记该值；缺省 = 整修订（path=''，老载荷逐字兼容）。
   * 实测（2026-09-22）：子树 diff 的 Index 路径是**子树锚点相对**（如 `hiredis/x.h` 而非
   * `nvram_redis/hiredis/x.h`），worker 归一后须用 joinSubPath 补回前缀，否则响应面
   * 的 `f.path === path` 精确过滤对不上。
   */
  path?: string;
}
/** **允许作 bullmq jobId**（恰好 3 段冒号）。kind/from/to 拼进第三段（再分段会超 bullmq 限制），
 *  同一 (project,kind,from,to,path) 单飞行合并——进行中再点「查看 diff」返回的是同一个 job。
 *  path 以 `@` 后缀拼进第三段，冒号转义成 `%3A`（svn 路径正常不含冒号，防御性转义保 3 段）。 */
export function commitDiffJobId(
  projectId: number,
  kind: 'rev' | 'range',
  fromRev: number,
  toRev: number,
  path?: string,
): string {
  const suffix = path ? `@${path.replace(/:/g, '%3A')}` : '';
  return `cdiff:${projectId}:${kind}${fromRev}-${toRev}${suffix}`;
}
