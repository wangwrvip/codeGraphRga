import 'reflect-metadata';
import type { DataSource } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';
import { UsersService } from './users.service';

/** 受限选人（project-admin-delegation design §4）的字段收敛单测：
 *  fake DataSource 捕获 SQL——收敛是 SQL 层的属性（显式列），响应断言锁不住「以后有人改成 SELECT *」。 */
function makeService() {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return [{ id: 3, username: 'wang' }];
    }),
  } as unknown as DataSource;
  return { service: new UsersService(ds), calls };
}

describe('listForPicker：受限选人的字段收敛', () => {
  it('SQL 显式列只有 u.id/u.username——不含 email/role/disabled/password_hash，无 SELECT *', async () => {
    const { service, calls } = makeService();
    await service.listForPicker('w');
    expect(calls[0].sql).toContain('SELECT u.id, u.username FROM users');
    expect(calls[0].sql).not.toContain('SELECT *');
    // customization-entry：WHERE 里的 u.role <> 'customizer' 是过滤条件（录入员不进选人器），
    // 不改变 SELECT 列收敛——输出仍只有 id/username
    for (const col of ['email', 'disabled', 'password_hash', ',role', ' u.role,']) {
      expect(calls[0].sql).not.toContain(col);
    }
  });

  it('q 经 trim 后参数化传入（$1 占位），空 q 走 $1=\'\' 分支', async () => {
    const { service, calls } = makeService();
    await service.listForPicker('  wang  ');
    expect(calls[0].params).toEqual(['wang']);
    await service.listForPicker();
    expect(calls[1].params).toEqual(['']);
  });

  it('检索同收敛上限 LIMIT 50，按 id 升序（与管理端选人同范式）', async () => {
    const { service, calls } = makeService();
    await service.listForPicker();
    expect(calls[0].sql).toContain('ORDER BY u.id');
    expect(calls[0].sql).toContain('LIMIT 50');
  });

  it('返回行形状即 {id, username}', async () => {
    const { service } = makeService();
    expect(await service.listForPicker('w')).toEqual([{ id: 3, username: 'wang' }]);
  });
});
