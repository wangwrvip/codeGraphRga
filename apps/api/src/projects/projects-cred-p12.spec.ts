import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCredentialCipher } from '@kb/shared';
import { P12Error, P12_UNREADABLE_MSG, prepareClientCertP12 } from '@kb/svn-client';
import type { SessionUser } from '../auth/sessions.guard';
import { ProjectsService } from './projects.service';

/**
 * buildCredBlob 的 p12 上传链（svn-weak-mtls-compat tasks 4.1/4.2）：
 * 三态 = modern 直存 / RC2 转换+审计 / P12Error 400；外加 openssl 缺失（ENOENT）降级
 * 与「空串清除」「无新 p12 不触碰」两组回归。fake DataSource 只记调用不落库
 * （projects-delegation.spec 同款手法）；入库 blob 用与 service 同钥的
 * createCredentialCipher 解 INSERT/UPDATE 参数三元组后断言。
 */

// 部分模拟：只换 prepareClientCertP12，其余导出（含 P12Error 类本体）保持真实——
// instanceof 断言才能成立
vi.mock('@kb/svn-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kb/svn-client')>()),
  prepareClientCertP12: vi.fn(),
}));

const admin: SessionUser = { id: 1, username: 'a', role: 'admin' };
const B64 = (s: string) => Buffer.from(s).toString('base64');

/** update 成功路径末尾 this.get(id) 的 SELECT 回这一行（toViewRow 需要的全列形状） */
const VIEW_ROW = {
  id: 7, slug: 's', name: 'n', svn_url: 'https://svn.example/x', cred_enc: null, cred_username_masked: null,
  has_cert: false, has_client_cert: false, status: 'ready', index_status: 'ready', last_synced_rev: null,
  error_msg: null, watch_interval_sec: null, quiet_hours: null, auto_review: false, default_reviewer_ids: null,
  review_timeout_hours: null, review_escalate_hours: null, ai_review_enabled: false, ai_engine: 'llm-rag',
  llm_summary_enabled: false, hook_token_masked: null, product_slug: 'p',
};

/** fake 只记调用不落库：UPDATE 回 [{id}]，其余（SELECT/INSERT）回读回行 */
function makeService(readBackRow: Record<string, unknown> = { ...VIEW_ROW }) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return sql.startsWith('UPDATE') ? [{ id: readBackRow.id }] : [readBackRow];
    }),
  } as unknown as DataSource;
  return { service: new ProjectsService(ds), calls };
}

/** 解密入库三元组（params 里 enc/iv/tag 三列的切片）→ 明文 blob 对象 */
function decryptBlob(triple: [unknown, unknown, unknown]): Record<string, unknown> {
  return JSON.parse(createCredentialCipher(process.env.KB_MASTER_KEY as string).decrypt({
    enc: triple[0] as string, iv: triple[1] as string, tag: triple[2] as string,
  }));
}

/** 写调用（INSERT/UPDATE）；create 的 products 存在性 SELECT 属读调用不计入 */
const writeCalls = (calls: Array<{ sql: string }>) => calls.filter((c) => /^INSERT|^UPDATE/.test(c.sql));

const createDto = (credentials: Record<string, unknown>) => ({
  productSlug: 'p', slug: 's', name: 'n', svnUrl: 'https://svn.example/x', credentials,
});

beforeAll(() => {
  // 既有 int spec 同款手法；loadEnvFile 不覆盖已设变量 ⇒ service 的 cipherOrThrow 与断言同钥
  process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 9).toString('base64');
});

beforeEach(() => {
  vi.mocked(prepareClientCertP12).mockReset();
});

describe('create：p12 上传三态', () => {
  it('modern p12 → probe 直通（converted:false）：原 base64 入库，无 sync_events 写', async () => {
    vi.mocked(prepareClientCertP12).mockResolvedValue({ buffer: Buffer.from('kb-p12-modern'), converted: false });
    const { service, calls } = makeService();
    await service.create(createDto({
      username: 'u', password: 'p', clientCertP12Base64: B64('kb-p12-modern'), clientCertPassword: 'x',
    }) as never);
    const insert = calls.find((c) => c.sql.startsWith('INSERT INTO projects'));
    expect(insert).toBeTruthy();
    const blob = decryptBlob([insert!.params[4], insert!.params[5], insert!.params[6]]);
    expect(blob.clientCertP12Base64).toBe(B64('kb-p12-modern'));
    expect(calls.some((c) => c.sql.includes('INSERT INTO sync_events'))).toBe(false);
  });

  it('RC2 老 p12 → 转换产物入库，且恰写一条 p12-convert 审计', async () => {
    vi.mocked(prepareClientCertP12).mockResolvedValue({ buffer: Buffer.from('converted-aes-bytes'), converted: true });
    const { service, calls } = makeService();
    await service.create(createDto({
      username: 'u', password: 'p', clientCertP12Base64: B64('old-rc2-bytes'), clientCertPassword: 'x',
    }) as never);
    const insert = calls.find((c) => c.sql.startsWith('INSERT INTO projects'));
    expect(insert).toBeTruthy();
    const blob = decryptBlob([insert!.params[4], insert!.params[5], insert!.params[6]]);
    expect(blob.clientCertP12Base64).toBe(B64('converted-aes-bytes'));
    const audits = calls.filter((c) => c.sql.includes('INSERT INTO sync_events'));
    expect(audits).toHaveLength(1);
    expect(audits[0].params).toEqual([7, 'cred', 'ok', '{"op":"p12-convert"}']);
  });

  it('P12Error → 400 统一文案，零落库（prepareCred 先于 INSERT 抛出）', async () => {
    vi.mocked(prepareClientCertP12).mockRejectedValue(new P12Error());
    const { service, calls } = makeService();
    try {
      await service.create(createDto({
        username: 'u', password: 'p', clientCertP12Base64: B64('garbled'), clientCertPassword: 'x',
      }) as never);
      throw new Error('应抛 400');
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
      expect((e as BadRequestException).message).toBe(P12_UNREADABLE_MSG);
    }
    // products 存在性 SELECT 先于 prepareCred（读调用保留）；「零落库」= 无任何写调用
    expect(writeCalls(calls)).toHaveLength(0);
  });

  it('openssl CLI 缺失（ENOENT）→ 降级 pass-through：原 base64 入库，无审计', async () => {
    vi.mocked(prepareClientCertP12).mockRejectedValue(
      Object.assign(new Error('spawn ENOENT'), { code: 'OPENSSL_MISSING' }),
    );
    const { service, calls } = makeService();
    await service.create(createDto({
      username: 'u', password: 'p', clientCertP12Base64: B64('legacy-rc2-raw'), clientCertPassword: 'x',
    }) as never);
    const insert = calls.find((c) => c.sql.startsWith('INSERT INTO projects'));
    expect(insert).toBeTruthy();
    const blob = decryptBlob([insert!.params[4], insert!.params[5], insert!.params[6]]);
    expect(blob.clientCertP12Base64).toBe(B64('legacy-rc2-raw'));
    expect(calls.some((c) => c.sql.includes('INSERT INTO sync_events'))).toBe(false);
  });
});

describe('update：转换镜像与存量不触碰回归', () => {
  it('转换 + 审计的 update 镜像：UPDATE 首三列 = 转换后三元组 + sync_events 审计行', async () => {
    vi.mocked(prepareClientCertP12).mockResolvedValue({ buffer: Buffer.from('converted-aes-bytes'), converted: true });
    const { service, calls } = makeService();
    await service.update(7, { credentials: {
      username: 'u', password: 'p', clientCertP12Base64: B64('old-rc2-bytes'), clientCertPassword: 'x',
    } } as never, admin);
    const upd = calls.find((c) => c.sql.startsWith('UPDATE projects'));
    expect(upd).toBeTruthy();
    const blob = decryptBlob([upd!.params[0], upd!.params[1], upd!.params[2]]);
    expect(blob.clientCertP12Base64).toBe(B64('converted-aes-bytes'));
    const audits = calls.filter((c) => c.sql.includes('INSERT INTO sync_events'));
    expect(audits).toHaveLength(1);
    expect(audits[0].params).toEqual([7, 'cred', 'ok', '{"op":"p12-convert"}']);
  });

  it('回归——空串=清除：不触发转换，blob 无 p12 字段（用户名密码保留）', async () => {
    const t = createCredentialCipher(process.env.KB_MASTER_KEY as string).encrypt(
      JSON.stringify({ username: 'u', password: 'p', clientCertP12Base64: B64('existing-p12'), clientCertPassword: 'old' }),
    );
    const { service, calls } = makeService({ ...VIEW_ROW, cred_enc: t.enc, cred_iv: t.iv, cred_tag: t.tag });
    await service.update(7, { credentials: { clientCertP12Base64: '' } } as never, admin);
    expect(vi.mocked(prepareClientCertP12)).not.toHaveBeenCalled();
    const upd = calls.find((c) => c.sql.startsWith('UPDATE projects'));
    expect(upd).toBeTruthy();
    const blob = decryptBlob([upd!.params[0], upd!.params[1], upd!.params[2]]);
    expect(blob).not.toHaveProperty('clientCertP12Base64');
    expect(blob).not.toHaveProperty('clientCertPassword');
    expect(blob.username).toBe('u');
  });

  it('回归——无新 p12 不触碰：只改用户名密码，存量 p12 原样保留且不调用转换', async () => {
    const t = createCredentialCipher(process.env.KB_MASTER_KEY as string).encrypt(
      JSON.stringify({ username: 'u', password: 'p', clientCertP12Base64: B64('existing-p12'), clientCertPassword: 'old' }),
    );
    const { service, calls } = makeService({ ...VIEW_ROW, cred_enc: t.enc, cred_iv: t.iv, cred_tag: t.tag });
    await service.update(7, { credentials: { username: 'u2', password: 'p2' } } as never, admin);
    expect(vi.mocked(prepareClientCertP12)).not.toHaveBeenCalled();
    const upd = calls.find((c) => c.sql.startsWith('UPDATE projects'));
    expect(upd).toBeTruthy();
    const blob = decryptBlob([upd!.params[0], upd!.params[1], upd!.params[2]]);
    expect(blob.clientCertP12Base64).toBe(B64('existing-p12'));
    expect(blob.clientCertPassword).toBe('old');
    expect(calls.some((c) => c.sql.includes('INSERT INTO sync_events'))).toBe(false);
  });
});
