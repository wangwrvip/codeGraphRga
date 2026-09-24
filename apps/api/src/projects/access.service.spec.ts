import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { SessionUser } from '../auth/sessions.guard';
import { AccessService, parseUserIds } from './access.service';

describe('parseUserIds（PUT 校验面）', () => {
  it('非数组 → 400「userIds 必须是数组」', () => {
    for (const bad of [undefined, null, '1,2', 42, {}]) {
      expect(() => parseUserIds(bad)).toThrow(BadRequestException);
      try { parseUserIds(bad); } catch (e) { expect((e as BadRequestException).message).toBe('userIds 必须是数组'); }
    }
  });

  it('含非正整数（含字符串数字/小数/0/负数）→ 400「userIds 必须是正整数数组」', () => {
    for (const bad of [[1, '2'], [1.5], [0], [-3], [1, null]]) {
      try { parseUserIds(bad); throw new Error('应抛 400'); }
      catch (e) {
        if (!(e instanceof BadRequestException)) throw e;
        expect(e.message).toBe('userIds 必须是正整数数组');
      }
    }
  });

  it('重复 id → 400「userIds 含重复 id」', () => {
    try { parseUserIds([5, 5]); throw new Error('应抛 400'); }
    catch (e) {
      if (!(e instanceof BadRequestException)) throw e;
      expect(e.message).toBe('userIds 含重复 id');
    }
  });

  it('合法：空数组（= 清空名单）与正常数组原样返回副本', () => {
    expect(parseUserIds([])).toEqual([]);
    expect(parseUserIds([3, 1])).toEqual([3, 1]);
  });
});

/** replace 审计 actor 单测（project-admin-delegation design §5）：fake 连接只记调用不落库；
 *  writeAudit 把 detail JSON.stringify 进 INSERT 的 params[3]——据此断言白名单形状。 */
describe('replace 审计 detail 含操作者 actor（project-admin-delegation）', () => {
  const manager: SessionUser = { id: 9, username: 'mgr', role: 'user' };

  it('整体替换的审计 detail = {action, actor:{id,username,role}, added, removed}——无敏感材料', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    let puaSelects = 0;
    const conn = {
      async query(sql: string, params: unknown[] = []) {
        calls.push({ sql, params });
        if (sql.includes('FROM projects WHERE id')) return [{ id: 1 }];
        if (sql.includes('FROM project_user_access pua')) {
          puaSelects += 1;
          // 第 1 次 = 事务内旧名单查询（回 u5）；第 2 次 = 事务内 selectUsers 回显（替换后名单）
          return puaSelects === 1 ? [{ user_id: 5, username: 'u5', created_at: new Date() }] : [];
        }
        if (sql.includes('FROM users WHERE id = ANY')) {
          return [{ id: 5, username: 'u5' }, { id: 7, username: 'u7' }];
        }
        return []; // INSERT/DELETE 与审计 INSERT
      },
      async transaction<T>(fn: (mgr: unknown) => Promise<T>) { return fn(conn); },
    };
    const service = new AccessService(conn as never);
    await service.replace(1, [5, 7], manager);

    const audit = calls.find((c) => c.sql.includes('INSERT INTO sync_events'));
    expect(audit).toBeDefined();
    const detail = JSON.parse(String(audit!.params[3])) as Record<string, unknown>;
    expect(detail.action).toBe('set');
    expect(detail.actor).toEqual({ id: 9, username: 'mgr', role: 'user' });
    expect(JSON.stringify(detail.added)).toBe(JSON.stringify([{ id: 7, username: 'u7' }]));
    expect(JSON.stringify(detail.removed)).toBe('[]');
    const s = JSON.stringify(detail);
    for (const key of ['password', 'email', 'hash', 'cred', 'token']) expect(s).not.toContain(key);
  });
});
