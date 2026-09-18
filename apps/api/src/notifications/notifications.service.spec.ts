import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 形态断言（不连库）：钉住「api 侧不再有内联 INSERT 副本」。
 *
 * 归口背景（T8 修复轮 I-2）：T9/T10 的通知编排在 **worker**，而 NotificationsService 在 **api**，
 * worker 拿不到它；worker 侧原本已有一份同构的内联 INSERT。若此处再留一份 api 内联副本，
 * 生产路径上会长出第三份、且本任务用测试钉住的那份永不被调用。
 * 故 SQL 归口 `@kb/shared` 的写入面，本服务只做委托——本用例守护这条归口纪律。
 */
const src = readFileSync(join(__dirname, 'notifications.service.ts'), 'utf8');

describe('NotificationsService：站内信写入面只做委托（SQL 归口 @kb/shared）', () => {
  it('不内联任何 INSERT INTO notifications 语句', () => {
    expect(src).not.toMatch(/INSERT\s+INTO\s+notifications/i);
  });

  it('write / writeToAdmins 都委托给 shared 的写入面', () => {
    expect(src).toContain('writeInbox');
    expect(src).toContain('writeInboxToAdmins');
    expect(src).toMatch(/@kb\/shared/);
  });
});
