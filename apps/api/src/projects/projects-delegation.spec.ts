import 'reflect-metadata';
import { BadRequestException, HttpException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';
import type { SessionUser } from '../auth/sessions.guard';
import { INFRA_FIELDS, ProjectsService } from './projects.service';

/**
 * update 字段分级闸（project-admin-delegation design §3）的单测：
 * 非 admin 提交任一 INFRA_FIELDS 字段 → 403 且**零查库**（先于任何 SET 构造）；
 * 配置字段对项目管理员放行且钳位语义不变。fake DataSource 只记调用不落库——
 * 「零落库」在这里的严格形态是 calls.length === 0（连存量读回都没有）。
 */
const admin: SessionUser = { id: 1, username: 'a', role: 'admin' };
const manager: SessionUser = { id: 2, username: 'm', role: 'user' };

/** update 成功路径末尾 this.get(id) 的 SELECT 回这一行（toViewRow 需要的全列形状） */
const VIEW_ROW = {
  id: 7, slug: 's', name: 'n', svn_url: 'https://svn.example/x', cred_enc: null, cred_username_masked: null,
  has_cert: false, has_client_cert: false, status: 'ready', index_status: 'ready', last_synced_rev: null,
  error_msg: null, watch_interval_sec: null, quiet_hours: null, auto_review: false, default_reviewer_ids: null,
  review_timeout_hours: null, review_escalate_hours: null, ai_review_enabled: false, ai_engine: 'llm-rag',
  llm_summary_enabled: false, hook_token_masked: null, product_slug: 'p',
};

/**
 * fake 只记调用不落库，所以「读回行」由用例声明：默认即 VIEW_ROW（原样未动），
 * 「只发配置字段」用例传入**更新后的库态**（钳位 10、autoReview 置真）——
 * 这样 update 末尾 get(id) 的读回才与真实 DB 行为一致（回显的值 = 生效的值）。
 */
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

describe('INFRA_FIELDS 常量（向前兼容规则的锚点）', () => {
  it('恰为七个基础设施字段（customization-entry 增 models 设备型号登记）', () => {
    expect([...INFRA_FIELDS]).toEqual(['name', 'svnUrl', 'credentials', 'hookToken', 'disabled', 'disabledReason', 'models']);
  });
});

describe('update 字段分级闸：项目管理员（非 admin）', () => {
  it.each([...INFRA_FIELDS])('提交 %s → 403「需要管理员权限」且零查库（零部分落库）', async (field) => {
    const { service, calls } = makeService();
    // 每个字段给一个「提交了」的值：string 字段给新值、credentials/hookToken 给 null（null 也是提交）、
    // disabled 给 true、disabledReason 给新值——**逐字段自有分支**，不许落到 hookToken 兜底（否则标题与实体不符）
    const body: Record<string, unknown> =
      field === 'name' ? { name: 'x' }
      : field === 'svnUrl' ? { svnUrl: 'https://svn.example/y' }
      : field === 'credentials' ? { credentials: null }
      : field === 'disabled' ? { disabled: true }
      : field === 'disabledReason' ? { disabledReason: 'x' }
      : { hookToken: null };
    try {
      await service.update(7, body as never, manager);
      throw new Error('应抛 403');
    } catch (e) {
      expect(e).toBeInstanceOf(HttpException);
      expect((e as HttpException).getStatus()).toBe(403);
      expect((e as HttpException).message).toBe('需要管理员权限');
    }
    expect(calls.length).toBe(0);
  });

  it('混合提交（name + watchIntervalSec）→ 403 整体拒绝，配置字段一并不落', async () => {
    const { service, calls } = makeService();
    try { await service.update(7, { name: 'x', watchIntervalSec: 30 } as never, manager); throw new Error('应抛 403'); }
    catch (e) { expect((e as HttpException).getStatus()).toBe(403); }
    expect(calls.length).toBe(0);
  });

  it('只发配置字段 → 放行：SQL 只含配置列且钳位生效（watchIntervalSec 5 → 10）', async () => {
    const { service, calls } = makeService({ ...VIEW_ROW, watch_interval_sec: 10, auto_review: true });
    const view = await service.update(7, { watchIntervalSec: 5, autoReview: true } as never, manager);
    expect(calls[0].sql).toContain('watch_interval_sec');
    expect(calls[0].params[0]).toBe(10);   // 钳位 [10,86400]：回显的值 = 生效的值
    expect(calls[0].sql).not.toMatch(/svn_url|cred_enc|hook_token_enc/);
    expect(calls[0].sql).not.toMatch(/name=\$/);
    expect(view.watchIntervalSec).toBe(10);
    expect(view.autoReview).toBe(true);
  });

  it('空对象 → 既有 400「无可更新字段」（分级闸不吞既有校验）', async () => {
    const { service } = makeService();
    await expect(service.update(7, {} as never, manager)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('update 字段分级闸：admin 全字段通行', () => {
  it('admin 提交 name → 不被闸拦截（SET 含 name 列）', async () => {
    const { service, calls } = makeService();
    await service.update(7, { name: '新名' } as never, admin);
    expect(calls[0].sql).toContain('name=$1');
  });
});
