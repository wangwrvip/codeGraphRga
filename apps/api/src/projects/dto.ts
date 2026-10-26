import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsTimeZone,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { AI_ENGINES, SLUG_PATTERN, WATCH_MIN_INTERVAL_SEC } from '@kb/shared';

/**
 * SVN 凭据（mTLS 三件套按需组合，全部可选）：
 * - Basic：username / password（必须成对，service 校验）；
 * - 自签/私有 CA：caPem（信任服务端证书链；改名自旧字段 certPem——旧名语义含混，且当时挂的
 *   配置项 ssl-trust-file 不存在，证书信任从未生效，见 svn-client client.ts 的修正说明）；
 * - mTLS（服务器也验客户端证书，如 four-faith 内网 SVN）：clientCertP12Base64（PKCS#12 的
 *   base64）+ clientCertPassword（无密码的 p12 可不填）。
 *
 * 注意：本 DTO 经 CreateProjectDto.credentials 嵌套传入，而嵌套字段未挂 @ValidateNested
 * （沿用既有口径），装饰器约束在当前装配下不逐字段执行——PEM/base64 格式、大小上限、
 * 成对性等**实质校验都在 service**（报错文案也更友好）。这里的装饰器是字段形状的声明。
 */
export class SvnCredentialsDto {
  @IsOptional() @IsString() @MaxLength(128) username?: string;
  @IsOptional() @IsString() @MaxLength(256) password?: string;
  @IsOptional() @IsString() caPem?: string;   // 格式/大小校验在 service（@Contains('BEGIN') 报错信息不友好）
  @IsOptional() @IsString() clientCertP12Base64?: string;   // base64 合法性与大小校验在 service
  @IsOptional() @IsString() @MaxLength(256) clientCertPassword?: string;
}

export class CreateProjectDto {
  @Matches(SLUG_PATTERN, { message: 'productSlug 必须匹配 ^[a-z0-9]+(-[a-z0-9]+)*$' })
  productSlug!: string;
  @Matches(SLUG_PATTERN, { message: 'slug 必须匹配 ^[a-z0-9]+(-[a-z0-9]+)*$' })
  slug!: string;
  @IsString() @MinLength(1) @MaxLength(128) name!: string;
  @Matches(/^https?:\/\//, { message: 'svnUrl 必须是 http(s) 地址' })
  @MaxLength(512) svnUrl!: string;
  @IsOptional() credentials?: SvnCredentialsDto;   // 留空 = 匿名只读
}

// —— 项目级配置的取值约束（T22 追加；上面的既有 DTO 一字未动） ——
// 这些常量与 `present` 必须定义在 `UpdateProjectDto` **之前**：装饰器表达式在类定义时求值，
// 写在类后面会落到 const 的暂时性死区里（ReferenceError）。

/** watch 间隔钳位下限：复用 shared 的常量（worker 侧 `effectiveIntervalSec` 用的是同一个） */
export const WATCH_INTERVAL_MIN_SEC = WATCH_MIN_INTERVAL_SEC;
/** watch 间隔钳位上限：与 worker 的 `WATCH_MAX_INTERVAL_SEC` 同值（那个常量定义在 worker 侧，不跨包引） */
export const WATCH_INTERVAL_MAX_SEC = 86_400;

/** hook token 最短长度：短于此值等于没有防护，宁可 400 也不入库 */
export const HOOK_TOKEN_MIN_LENGTH = 16;

/** HH:mm（24 小时制，00:00–23:59） */
const QUIET_HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * 静默时段。这里只校验**形状**（HH:mm + 合法 IANA 时区）：跨零点、边界开闭这些语义由 worker 的
 * `isQuietAt` 决定，在写入口再复刻一份必然与它漂移。
 *
 * `tz` 必须过 `@IsTimeZone()`（N-5）：它内部就是 `Intl.DateTimeFormat(undefined, { timeZone })`，
 * 与 worker 的 `minutesOfDay` **同一套 ICU 判据**——所以「这里收下的」= 「worker 一定认得」。
 * 原先只校验「非空字符串 ≤64」，'Asia/Shangai'（少一个 h）会被 200 接受，而 worker 侧会**静默**
 * 退化成按 UTC 判定 ⇒ 22:00–07:00 变成北京时间 06:00–15:00 静默，正好吞掉整个工作日。
 */
export class QuietHoursDto {
  @Matches(QUIET_HHMM, { message: 'quietHours.from 必须是 HH:mm（24 小时制，例 22:00）' })
  from!: string;
  @Matches(QUIET_HHMM, { message: 'quietHours.to 必须是 HH:mm（24 小时制，例 07:30）' })
  to!: string;
  @IsString() @MinLength(1) @MaxLength(64)
  @IsTimeZone({ message: 'quietHours.tz 必须是合法的 IANA 时区名（例 Asia/Shanghai、UTC）' })
  tz!: string;
}

/**
 * watch 间隔钳位到 [10, 86400]。写入口径必须与 worker 读入口径一致，否则响应回显的
 * 「5 秒」和实际生效的 10 秒不一致——回显就成了假话。
 */
export function clampWatchIntervalSec(sec: number): number {
  // NaN 单独兜底：Math.max/min 遇 NaN 返回 NaN，写进 INTEGER 列只会变成 500 而不是 400
  if (Number.isNaN(sec)) return WATCH_INTERVAL_MIN_SEC;
  return Math.min(WATCH_INTERVAL_MAX_SEC, Math.max(WATCH_INTERVAL_MIN_SEC, Math.trunc(sec)));
}

/**
 * 「传了就校验，不传就不管」。**不能**用 `@IsOptional()`：它把 `null` 也一并跳过，
 * 而 `auto_review` / `ai_review_enabled` / `llm_summary_enabled` / `ai_engine` 都是
 * NOT NULL（有 DEFAULT），收下 null 会在 UPDATE 时炸成 500，而不是一句 400。
 */
const present = (_o: unknown, v: unknown): boolean => v !== undefined;

/** 停用原因的长度上限（只进审计 detail，不落列；design D8） */
export const DISABLED_REASON_MAX = 200;

export class UpdateProjectDto {
  /** 设备型号登记（customization-entry）：admin-only（INFRA_FIELDS）；归一（trim/去空/去重/排序）在 service */
  @IsOptional() @IsArray({ message: 'models 必须是数组' }) @ArrayMaxSize(50, { message: '型号最多 50 项' })
  @IsString({ each: true, message: '型号每项必须是字符串' }) models?: string[];
  @IsOptional() @IsString() @MinLength(1) @MaxLength(128) name?: string;
  @IsOptional() @Matches(/^https?:\/\//, { message: 'svnUrl 必须是 http(s) 地址' }) @MaxLength(512) svnUrl?: string;
  /** 补填/更换凭据传对象；清除凭据传 null（回匿名） */
  @IsOptional() credentials?: SvnCredentialsDto | null;

  // —— svn-commit-notify-review：项目级配置（T22 追加；上面三行一字未动） ——

  /**
   * 轮询间隔（秒）。传 null 表示回落全局默认 `KB_WATCH_INTERVAL_SEC`。
   *
   * api 只负责把 NULL 落库、把 NULL 回显（**不**把 env 算出的具体秒数回显出去）：
   * NULL 的语义是「交给全局默认」，把默认值烤进响应会让「未配置」与「恰好等于默认值」不可区分。
   *
   * **两者生效时机不同，别混**：
   * - **项目级间隔（本字段写入 DB）**：worker 的调度对账每轮重读全表 ⇒ **一个唤醒 tick
   *   （`KB_WATCH_WAKE_TICK_SEC`，默认 10s）内生效，不需要重启 worker**；
   * - **`KB_WATCH_INTERVAL_SEC`（env）**：worker 只在**启动时**读一次配置 ⇒ **改它必须重启 worker**。
   */
  @IsOptional() @IsInt() watchIntervalSec?: number | null;

  /** 静默时段；传 null 表示清除（不再静默） */
  @IsOptional() @ValidateNested() @Type(() => QuietHoursDto) quietHours?: QuietHoursDto | null;

  @ValidateIf(present) @IsBoolean() autoReview?: boolean;

  /** 默认评审人（用户 id）；传 null 表示清除（回到路由规则决定） */
  @IsOptional() @IsArray() @IsInt({ each: true }) defaultReviewerIds?: number[] | null;

  /** 评审时限（正整数小时）；传 null 表示无时限 */
  @IsOptional() @IsInt() @Min(1) reviewTimeoutHours?: number | null;
  /** 升级时限（正整数小时）；传 null 表示不升级 */
  @IsOptional() @IsInt() @Min(1) reviewEscalateHours?: number | null;

  @ValidateIf(present) @IsBoolean() aiReviewEnabled?: boolean;
  /**
   * 初审引擎。**只能取 `AI_ENGINES` 里的值**——这不是洁癖：`EngineRegistry` 对未知名一律
   * resolve 到默认引擎，而 `probe` 也只探默认引擎，于是 T19 的「无路可退」判据
   * （`!probe.ok && reviewer.engine === requested`）会把未知名误判成「已经发生过回退」，
   * 从而**跳过降级**：哪怕默认引擎本身不健康，初审照样跑，且不写降级审计。
   * 未知名在这里 400 掉，那条路径就不可达。
   */
  @ValidateIf(present) @IsIn([...AI_ENGINES], { message: `aiEngine 只能是 ${AI_ENGINES.join(' / ')}` })
  aiEngine?: (typeof AI_ENGINES)[number];

  @ValidateIf(present) @IsBoolean() llmSummaryEnabled?: boolean;

  /**
   * svn post-commit hook 令牌，**由管理员提供**（服务端不生成、不回读明文）：
   * 服务端生成会多出一条「明文从 API 出去」的路径，而管理员本来就能直接拿到自己的 token。
   * 长度 ≥ 16；传 null 表示清除（置回未配置，hook 端点恢复 404）。
   */
  @IsOptional() @IsString() @MinLength(HOOK_TOKEN_MIN_LENGTH, { message: `hookToken 至少 ${HOOK_TOKEN_MIN_LENGTH} 位` })
  @MaxLength(512) hookToken?: string | null;

  /**
   * 停用（true）/ 恢复（false）。停用记服务端时刻且**幂等**（重复停用不刷新，由 SQL 的 COALESCE 给出）；
   * 恢复置 NULL。属基础设施字段分级（INFRA_FIELDS）⇒ 仅 admin；非 admin 提交 → 403 整体拒绝。
   * 用 `present` 而非 `@IsOptional()`：后者把 null 一并跳过，而本字段无 null 语义（布尔开关）。
   */
  @ValidateIf(present) @IsBoolean() disabled?: boolean;

  /**
   * 停用原因，可选，≤200 字符；**只写审计 detail、不落列**。仅在 disabled=true 时有意义，恢复时忽略。
   * 无 enabled/disabled 开关语义 ⇒ 必须 `@IsOptional()`（省略合法）。
   */
  @IsOptional() @IsString() @MaxLength(DISABLED_REASON_MAX) disabledReason?: string;
}
