import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AI_ENGINES } from '@kb/shared';
import {
  HOOK_TOKEN_MIN_LENGTH,
  WATCH_INTERVAL_MAX_SEC,
  WATCH_INTERVAL_MIN_SEC,
  SvnCredentialsDto,
  UpdateProjectDto,
  clampWatchIntervalSec,
} from './dto';

/**
 * 项目级配置的**纯函数 / 校验**单测（T22）。
 *
 * 这里只碰不依赖 DB、不依赖 HTTP 的两层：
 * 1. `clampWatchIntervalSec` —— 钳位是真实写入口径，必须与 worker 读入时的钳位同区间；
 * 2. `UpdateProjectDto` 的装饰器 —— 这一层是「非法值根本不进 service」的唯一防线。
 *    DTO 的接受/拒绝**只能**用 class-validator 自己的 `validate()` 来验：对字面量断言
 *    `expect(AI_ENGINES).toEqual([...])` 之类的写法保护不了任何东西。
 *
 * 因此下面每条用例都是真值断言：要么「校验错误正好落在某个属性上」，要么「错误数为 0」。
 */

/** 走真实校验管线（plainToInstance → validate），只回报出错属性名 */
async function failing(plain: Record<string, unknown>): Promise<string[]> {
  const errors = await validate(plainToInstance(UpdateProjectDto, plain));
  return errors.map((e) => e.property);
}

describe('clampWatchIntervalSec：watch 间隔钳位到 [10, 86400]', () => {
  it('区间内原样返回（30 秒不被改动）', () => {
    expect(clampWatchIntervalSec(30)).toBe(30);
  });

  it('小于下限 → 抬到下限 10（写入口径与 worker 读入口径一致，回显即生效）', () => {
    expect(WATCH_INTERVAL_MIN_SEC).toBe(10);
    expect(clampWatchIntervalSec(5)).toBe(10);
    expect(clampWatchIntervalSec(0)).toBe(10);
    expect(clampWatchIntervalSec(-60)).toBe(10);
  });

  it('大于上限 → 压到上限 86400', () => {
    expect(WATCH_INTERVAL_MAX_SEC).toBe(86_400);
    expect(clampWatchIntervalSec(999_999)).toBe(86_400);
  });

  it('小数先截断再钳位（DB 列是 INTEGER，落库前就得是整数）', () => {
    expect(clampWatchIntervalSec(59.9)).toBe(59);
  });

  it('非有限值不落到 NaN：NaN → 下限；Infinity → 上限（NaN 写进 INTEGER 列只会变成 500）', () => {
    expect(clampWatchIntervalSec(Number.NaN)).toBe(10);
    expect(clampWatchIntervalSec(Number.POSITIVE_INFINITY)).toBe(86400);
  });
});

describe('UpdateProjectDto：watchIntervalSec', () => {
  it('整数与 null（回落全局默认）都收', async () => {
    expect(await failing({ watchIntervalSec: 30 })).toEqual([]);
    expect(await failing({ watchIntervalSec: null })).toEqual([]);
  });

  it('小数被拒（列是 INTEGER）', async () => {
    expect(await failing({ watchIntervalSec: 12.5 })).toContain('watchIntervalSec');
  });
});

describe('UpdateProjectDto：quietHours', () => {
  it('合法时段与 null（清除）都收', async () => {
    expect(await failing({ quietHours: { from: '22:00', to: '07:30', tz: 'Asia/Shanghai' } })).toEqual([]);
    expect(await failing({ quietHours: null })).toEqual([]);
  });

  it('非法 HH:mm 被拒（25:00 / 8:00 / 07:60 / 中文）', async () => {
    for (const from of ['25:00', '8:00', '07:60', '上午']) {
      expect(await failing({ quietHours: { from, to: '07:30', tz: 'Asia/Shanghai' } }), `from=${from} 应被拒`)
        .toContain('quietHours');
    }
  });

  it('tz 缺失或为空串被拒（没有时区的静默时段无法判定）', async () => {
    expect(await failing({ quietHours: { from: '22:00', to: '07:30' } })).toContain('quietHours');
    expect(await failing({ quietHours: { from: '22:00', to: '07:30', tz: '' } })).toContain('quietHours');
  });

  it('tz 必须是 Intl 认得的 IANA 时区名（拼错被拒，而不是静默按 UTC 判定）', async () => {
    // N-5：原先只校验「非空字符串 ≤64」，于是 'Asia/Shangai'（少一个 h）被 200 接受，
    // 而 worker 侧 quiet-hours.ts 遇到非法 tz 会**静默**退化成按 UTC 判定 ⇒
    // 北京团队配的 22:00–07:00 实际变成「北京时间 06:00–15:00 静默」，正好吞掉整个工作日，
    // 且平台上没有任何地方能看到这件事。
    expect(await failing({ quietHours: { from: '22:00', to: '07:30', tz: 'Asia/Shanghai' } })).toEqual([]);
    expect(await failing({ quietHours: { from: '22:00', to: '07:30', tz: 'UTC' } })).toEqual([]); // 显式 UTC 仍合法

    for (const tz of ['Asia/Shangai', 'GMT+8', '北京', 'Asia/Shanghai ', 'Not/AZone']) {
      expect(await failing({ quietHours: { from: '22:00', to: '07:30', tz } }), `tz=${tz} 应被拒`)
        .toContain('quietHours');
    }
  });

  it('非对象（字符串/数组）被拒', async () => {
    expect(await failing({ quietHours: '22:00-07:30' })).toContain('quietHours');
    expect(await failing({ quietHours: ['22:00', '07:30'] })).toContain('quietHours');
  });
});

describe('UpdateProjectDto：布尔开关', () => {
  it('true/false 都收', async () => {
    expect(await failing({ autoReview: true })).toEqual([]);
    expect(await failing({ autoReview: false })).toEqual([]);
    expect(await failing({ aiReviewEnabled: true, llmSummaryEnabled: false })).toEqual([]);
  });

  it('null 被拒（三列都是 NOT NULL DEFAULT，收下 null 会在 UPDATE 时炸成 500 而不是 400）', async () => {
    expect(await failing({ autoReview: null })).toContain('autoReview');
    expect(await failing({ aiReviewEnabled: null })).toContain('aiReviewEnabled');
    expect(await failing({ llmSummaryEnabled: null })).toContain('llmSummaryEnabled');
  });

  it('字符串 "true" 被拒（布尔列不接受真假值混写）', async () => {
    expect(await failing({ autoReview: 'true' })).toContain('autoReview');
  });
});

describe('UpdateProjectDto：评审时限与默认评审人', () => {
  it('正整数与 null 都收', async () => {
    expect(await failing({ reviewTimeoutHours: 24, reviewEscalateHours: 48 })).toEqual([]);
    expect(await failing({ reviewTimeoutHours: null, reviewEscalateHours: null })).toEqual([]);
  });

  it('0 与负数被拒（"0 小时超时" 会让每条评审立即超时）', async () => {
    expect(await failing({ reviewTimeoutHours: 0 })).toContain('reviewTimeoutHours');
    expect(await failing({ reviewEscalateHours: -2 })).toContain('reviewEscalateHours');
  });

  it('defaultReviewerIds：整数数组收，非整数元素/非数组被拒', async () => {
    expect(await failing({ defaultReviewerIds: [1, 2, 3] })).toEqual([]);
    expect(await failing({ defaultReviewerIds: null })).toEqual([]);
    expect(await failing({ defaultReviewerIds: ['1'] })).toContain('defaultReviewerIds');
    expect(await failing({ defaultReviewerIds: '1,2' })).toContain('defaultReviewerIds');
  });
});

describe('UpdateProjectDto：aiEngine 取值只能落在 AI_ENGINES（交接 1 的收口）', () => {
  it('两个已实现引擎都收', async () => {
    for (const e of AI_ENGINES) {
      expect(await failing({ aiEngine: e }), `aiEngine=${e} 应被接受`).toEqual([]);
    }
  });

  it('未知名被拒 —— 未知名会让 T19 的降级判据失效（reviewer.engine 落到默认引擎 ≠ requested，被误判成"已回退"）', async () => {
    expect(await failing({ aiEngine: 'llm-rag-v2' })).toContain('aiEngine');
    expect(await failing({ aiEngine: '' })).toContain('aiEngine');
  });

  it('null 被拒（ai_engine 是 NOT NULL DEFAULT，清空无意义）', async () => {
    expect(await failing({ aiEngine: null })).toContain('aiEngine');
  });
});

describe('UpdateProjectDto：hookToken（管理员提供 / 长度 ≥ 16 / null 表示清除）', () => {
  it('达到最短长度的 token 收，null（清除）也收', async () => {
    expect(HOOK_TOKEN_MIN_LENGTH).toBe(16);
    expect(await failing({ hookToken: 'a'.repeat(16) })).toEqual([]);
    expect(await failing({ hookToken: null })).toEqual([]);
  });

  it('短于 16 被拒（短 token 等于没有防护，不写进库）', async () => {
    expect(await failing({ hookToken: 'a'.repeat(15) })).toContain('hookToken');
  });

  it('非字符串被拒（数字不会因为 JSON 里像 token 就被接受）', async () => {
    expect(await failing({ hookToken: 12345678901234567 })).toContain('hookToken');
  });
});

describe('UpdateProjectDto：既有字段行为不变（本任务只追加）', () => {
  it('name / svnUrl 仍被接受', async () => {
    expect(await failing({ name: '新名字' })).toEqual([]);
    expect(await failing({ svnUrl: 'https://svn.example/x' })).toEqual([]);
  });

  it('空对象合法（部分更新语义）', async () => {
    expect(await failing({})).toEqual([]);
  });
});

// —— svn-mtls-cred：凭据 DTO 的 mTLS 扩展（SvnCredentialsDto 直接过真实校验管线） ——
// 注意：经 CreateProjectDto/UpdateProjectDto 嵌套传入时未挂 @ValidateNested（沿用既有口径），
// 装饰器在 HTTP 面不逐字段执行、实质校验在 service——这里直接对 SvnCredentialsDto 过
// validate()，锁住字段形状的声明本身（改名 caPem 后旧键就是未知属性，whitelist 面一目了然）。
describe('SvnCredentialsDto：mTLS 五字段（svn-mtls-cred）', () => {
  async function credErrors(plain: Record<string, unknown>): Promise<string[]> {
    const errors = await validate(plainToInstance(SvnCredentialsDto, plain));
    return errors.map((e) => e.property);
  }

  it('五字段全收（含空串清除语义的大字段）', async () => {
    expect(await credErrors({
      username: 'test-user', password: 'test-pass', caPem: '-----BEGIN CERTIFICATE-----x',
      clientCertP12Base64: Buffer.from('p12').toString('base64'), clientCertPassword: 'test-cert-pass',
    })).toEqual([]);
    expect(await credErrors({ caPem: '', clientCertP12Base64: '' })).toEqual([]);
  });

  it('非字符串被拒（base64/PEM/密码都不是数字或对象）', async () => {
    expect(await credErrors({ clientCertP12Base64: 12345 })).toContain('clientCertP12Base64');
    expect(await credErrors({ clientCertPassword: { p: 1 } })).toContain('clientCertPassword');
    expect(await credErrors({ caPem: ['BEGIN'] })).toContain('caPem');
  });

  it('超长 password / clientCertPassword 被拒（列宽与脱敏面的上限）', async () => {
    expect(await credErrors({ password: 'x'.repeat(257) })).toContain('password');
    expect(await credErrors({ clientCertPassword: 'x'.repeat(257) })).toContain('clientCertPassword');
  });
});
