export const QUEUE_SVN_SYNC = 'svn-sync';
export const SVN_TIMEOUT_MS = 600_000;
/** checkout 全量检出的独立超时：大仓库跑几十分钟是常态（fg100 首同步实测 >10 分钟），
 *  与常规命令共吃 SVN_TIMEOUT_MS(600s) 会在中途 SIGKILL、工作副本必留残锁（E155037）。 */
export const SVN_CHECKOUT_TIMEOUT_MS = 2 * 60 * 60 * 1000;
/** 同步执行权 pg 咨询锁的命名空间键（第一参数）：watch 路径（watch.processor）与队列路径
 *  （svn-sync.processor）必须同键才互得住——两处各自硬编码必然漂移，漂移即失去互斥。 */
export const SVN_PROJECT_LOCK_KEY = 4711;
export const SVN_RETRY_ATTEMPTS = 3;
export const SVN_BACKOFF_DELAY_MS = 5_000;
export const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
export const CERT_MAX_BYTES = 100 * 1024;
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const PROJECT_STATUS = ['creating', 'syncing', 'ready', 'error'] as const;
export type ProjectStatus = (typeof PROJECT_STATUS)[number];
export const INDEX_STATUS = ['pending', 'building', 'ready', 'error'] as const;
export type IndexStatus = (typeof INDEX_STATUS)[number];
export const SYNC_EVENT_KINDS = ['svn', 'index', 'cred'] as const;
export type SyncEventKind = (typeof SYNC_EVENT_KINDS)[number];
export const SYNC_EVENT_STATUS = ['ok', 'error', 'info'] as const;
export type SyncEventStatus = (typeof SYNC_EVENT_STATUS)[number];
export const USER_ROLES = ['admin', 'user', 'customizer'] as const;
export type UserRole = (typeof USER_ROLES)[number];

// —— svn-commit-notify-review：提交监听 / 影响面 / 通知 / 评审 / AI 初审 ——
// 队列名与默认阈值是全 change 的词汇表，后续任务一律从这里取值，不得就地硬编码。
export const QUEUE_WATCH = 'svn-watch';
/** 唤醒扫描的独立队列：wake-scan 是每 KB_WATCH_WAKE_TICK_SEC 必跑一次的轻量 tick（Redis SCAN +
 *  入队 + 调度对账），不能与单项目长轮共享 svn-watch 的 concurrency=1 单槽——否则一个大仓库索引
 *  一轮 20+ 分钟就把 hook 唤醒与调度对账一起饿死（fg100 实测扫描 tick 压了 40 分钟没跑）。 */
export const QUEUE_WATCH_SCAN = 'svn-watch-scan';
export const QUEUE_IMPACT = 'commit-impact';
export const QUEUE_NOTIFY = 'commit-notify';
export const QUEUE_REVIEW = 'commit-review';
export const QUEUE_AI_REVIEW = 'ai-review';
export const QUEUE_REVIEW_TIMEOUT = 'review-timeout';
/** 每日 codegraph 增量索引队列（与 SVN watch 解耦；concurrency=1 单项目串行） */
export const QUEUE_INDEX_SYNC = 'index-sync';
/** 每日索引同步调度：凌晨 2 点（北京时间，避免容器 UTC 错位） */
export const INDEX_SYNC_CRON = '0 2 * * *';
export const INDEX_SYNC_TIMEZONE = 'Asia/Shanghai';
export const INDEX_SYNC_SCHEDULER_ID = 'index-sync:daily';
export const INDEX_SYNC_JOB_NAME = 'daily-index-sync';
/** 每日 codegraph sync 单次超时默认值：4 小时（大仓库深夜批量同步；可由 KB_INDEX_SYNC_TIMEOUT_MS 覆盖） */
export const INDEX_SYNC_TIMEOUT_DEFAULT_MS = 4 * 60 * 60 * 1000;
/** codegraph 全量构建（init / indexAll）超时默认值：4 小时（大仓库首次构建/重建；可由 KB_INDEX_BUILD_TIMEOUT_MS 覆盖） */
export const INDEX_BUILD_TIMEOUT_DEFAULT_MS = 4 * 60 * 60 * 1000;
/** 历史页「查看 diff / 对比」按需落库（api 容器 svn 必败 E230001，diff 只能由宿主 worker 拉） */
export const QUEUE_COMMIT_DIFF = 'commit-diff';
/** 单个 diff 落库上限（序列化 utf-8 字节）：比评审的 32MB 预算宽（历史 diff 无评审截断语义，
 *  r4161 量级 17.5MB 必须完整可看）；超限判失败落 error 行，不把库写爆。 */
export const COMMIT_DIFF_MAX_BYTES = 64 * 1024 * 1024;
/** worker 拉取失败（error 行）后的冷却窗：窗口内重复请求直接回 503 不再入队，
 *  窗口外自动重新入队——svn 偶发抖动自愈，持续故障不轰炸队列。 */
export const COMMIT_DIFF_ERROR_RETRY_MS = 5 * 60_000;

export const WATCH_DEFAULT_INTERVAL_SEC = 60;
export const WATCH_MIN_INTERVAL_SEC = 10;
export const WATCH_MAX_PROJECTS_PER_TICK = 50;
export const WATCH_WAKE_TICK_SEC = 10;
export const HOOK_WAKE_KEY_PREFIX = 'kb:hook:wake:';
export const HOOK_WAKE_TTL_SEC = 3600;
export const NOTIFY_MAX_REVS_PER_MESSAGE = 20;
export const NOTIFY_CHANNEL_RETRY = 3;
export const NOTIFY_RETRY_BACKOFF_MS = 500;
export const REVIEW_DEFAULT_TIMEOUT_HOURS = 24;
export const REVIEW_JOB_ATTEMPTS = 3;
/** 评审变更文件：单文件 hunks 序列化上限（utf-8 字节）。超出=丢弃该 hunk 及之后全部（is_truncated），
 *  但 ±N 计数保留**全量解析**结果——徽标不骗人，评审仍能看到真实改动规模。256KB 远超引擎
 *  AI_DIFF_DEFAULT_BUDGET(4KB)，截掉的尾部 AI 本来也看不到，不构成 AI 输入损失。 */
export const REVIEW_FILE_MAX_BYTES = 256 * 1024;
/** 评审变更文件：单评审总预算（utf-8 字节）。超出=后续文件行 hunks=[] + skipped（元数据照存，
 *  列表完整性不受影响）。r4161 实测 2059 文件 / 17.5MB 原始 diff——超大评审不至于把库写爆。 */
export const REVIEW_FILES_TOTAL_BUDGET_BYTES = 32 * 1024 * 1024;
export const AI_CONTEXT_DEFAULT_BUDGET = 8192;
export const AI_DIFF_DEFAULT_BUDGET = 4096;
/**
 * 影响面段落（`formatImpact`）的默认预算：callers 是文件级平铺列表，逐符号输出会 Σ 膨胀
 * （r4155 实测：617 条 caller 被印成 5,118 次、单段 296,680 字符）。
 *
 * **为什么是 8192 而不是与 `AI_DIFF_DEFAULT_BUDGET` 对称的 4096**（T21 复查实测，真实 r4155 数据）：
 * 4096 下这一段只剩 56 行符号、**调用方 0 条**（每行 `← …（已截断）`）⇒ 「变更符号 → 调用方」
 * 的右半列整列丢失；8192 则给全 **64 个符号 + 122 条调用方**，段落 8,162 字符——仍只有
 * `MAX_ARG_STRLEN`(131,072) 的 6%，离 `claude-headless` 的单条 argv 上限很远。
 * 即：8192 是「影响面还给得出调用方信息」的最小量级，而 4096 不是。
 */
export const AI_IMPACT_DEFAULT_BUDGET = 8192;
/**
 * 初审（`llm-rag`）的 LLM 输出预算（token）：适配层按 `LLM_BUDGET_MULTIPLIER`(~4×) 放大成
 * max_tokens 下发，默认 2000 → 8000。实测 3200 会被 reasoning 长尾撞满致 content 空
 * → `ai_state='unavailable'`，调大须连同超时（`AI_REQUEST_DEFAULT_TIMEOUT_MS`）一起评估。
 */
export const AI_OUTPUT_DEFAULT_BUDGET_TOKENS = 2000;
/**
 * 初审 LLM 请求超时（ms）：预算加宽到 8000 后生成时长随之变长，适配层默认 120s 会被长尾
 * 撞满（实测 2026-09-28：重跑初审两轮全撞 120s → unavailable）。只放宽初审这一处调用，
 * notify 摘要 / QA 等其他 LLM 调用方预算小、维持适配层默认不受影响。
 */
export const AI_REQUEST_DEFAULT_TIMEOUT_MS = 300_000;
/** 分批评审的批数上限（design §6）：摊平 diff 超单批阈值时最多拆多少批调用引擎。
 *  上限是对时长（claude-headless 每批 ~165s）与 token 成本的兜底；超过上限的文件
 *  进 uncovered 由页面明示。没有「0=关闭」语义，故解析走 positiveFromEnv。 */
export const AI_REVIEW_MAX_BATCHES_DEFAULT = 4;
export const LLM_DEFAULT_MAX_TOKENS = 1024;
export const LLM_BUDGET_MULTIPLIER = 4;
export const LLM_REQUEST_TIMEOUT_MS = 120_000;

export const IMPACT_LEVELS = ['symbol', 'file', 'unavailable'] as const;
export type ImpactLevel = (typeof IMPACT_LEVELS)[number];
export const REVIEW_STATUS = ['pending', 'reviewing', 'approved', 'rejected'] as const;
export type ReviewStatus = (typeof REVIEW_STATUS)[number];
export const AI_STATES = ['pending', 'done', 'partial', 'unavailable'] as const;
export type AiState = (typeof AI_STATES)[number];
export const COMMENT_SOURCES = ['human', 'ai'] as const;
export type CommentSource = (typeof COMMENT_SOURCES)[number];
export const CHANNEL_KINDS = ['wecom', 'dingtalk', 'email'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export const NOTIFY_LEVELS = ['info', 'alert'] as const;
export type NotifyLevel = (typeof NOTIFY_LEVELS)[number];
export const AI_ENGINES = ['llm-rag', 'claude-headless'] as const;
export type AiEngine = (typeof AI_ENGINES)[number];
export const FINDING_SEVERITIES = ['info', 'warn', 'error'] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

// —— ai-qa-and-mcp：代码问答 QA 与 MCP 服务词汇表（后续任务一律从这里取值，不得就地硬编码）——
export const QA_CONTEXT_DEFAULT_BUDGET = 8192; // 单位=字符（与 budget.ts 同口径）
export const QA_MAX_CONCURRENT_DEFAULT = 4;
export const QA_CACHE_TTL_DAYS_DEFAULT = 30;
export const QA_EXTRACT_MAX_TOKENS = 512; // 提词调用的输出预算（×4 放大在 llm-client）。512 而非 128：reasoning 类模型会把预算耗在思考链上，128 实测导致 content 为空、提词恒走启发式兜底
export const QA_EXTRACT_MAX_TERMS = 8;
export const QA_TOP_SYMBOLS = 8; // 检索合并去重后的 top 符号数
export const QA_MAX_SOURCE_SYMBOLS = 5; // 取源码片段的符号上限（MAX_CONTEXT_SYMBOLS 纪律）
export const QA_CALLER_SYMBOLS = 3; // 取 callers 的 top 符号数
export const QA_CALLERS_LIMIT = 10; // 每符号 callers 条数上限
export const QA_README_MAX_CHARS = 1000;
export const QA_HISTORY_MAX_TURNS = 6;
export const QA_HISTORY_MAX_CHARS = 2048;
export const QA_SESSION_TITLE_MAX = 120;
export const MCP_PORT_DEFAULT = 3100;
export const MCP_RATE_LIMIT_PER_MIN_DEFAULT = 30;
export const MCP_RATE_BURST = 10;
export const MCP_DIFF_MAX_CHARS_DEFAULT = 20000;
export const MCP_PAT_PREFIX = 'kbp_';
export const MCP_PAT_PREFIX_LEN = 8; // 库存 prefix = 明文前 8 位
export const MCP_PAT_LAST_USED_THROTTLE_SEC = 60;
/** 评审结果邮件分享 token：与 PAT 同款 256 位随机、不同前缀，便于日志/库里一眼区分用途 */
export const REVIEW_SHARE_TOKEN_PREFIX = 'kbr_';
