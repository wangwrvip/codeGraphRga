import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * QA / 个人设置相关页面的**接线纪律**（本仓 .vue 组件不做单测，故用源码断言把守接线本身）。
 *
 * 与 `views/notifications-wiring.spec.ts` 同一思路：「组件已交付但生产路径零调用方」不会让
 * 任何测试失败，这里把「页面真的调了对应 api 函数、安全语义真的落在源码里」钉成可执行断言。
 * 本文件按任务分区：当前只含 T6 的 SettingsView（PAT 管理）部分；T10 追加 QaView 部分时
 * 在下方预留分区续写，不动既有分区。
 */

// ---------------------------------------------------------------------------
// SettingsView（PAT 管理）接线（T6）
// ---------------------------------------------------------------------------

describe('个人设置页（PAT 管理）接线', () => {
  const apiSrc = readFileSync(join(__dirname, 'api.ts'), 'utf8');
  const settingsSrc = readFileSync(join(__dirname, 'views', 'SettingsView.vue'), 'utf8');

  it('SettingsView.vue 源码 import 并调用了 createToken/listTokens/revokeToken（三个函数名都出现）', () => {
    // 前缀写错/函数改名都不会让其它用例变红：axios 只是在运行时 404，页面表现为空列表。
    // 源码断言让「拆掉接线」直接变红。
    expect(settingsSrc).toMatch(/createToken\s*\(/);
    expect(settingsSrc).toMatch(/listTokens\s*\(/);
    expect(settingsSrc).toMatch(/revokeToken\s*\(/);
  });

  it('SettingsView.vue 含「关闭后不可再见」警示文案（一次性明文语义被钉住）', () => {
    // 明文 token 只在 POST 201 回显一次（服务端只存 sha256）。这行警示文案是
    // 「一次性展示」语义在 UI 上的落点——删掉它或退化成可重复查看，这里立刻变红。
    expect(settingsSrc).toContain('关闭后不可再见');
  });

  it('api.ts 导出了 listTokens/createToken/revokeToken 与 TokenInfo', () => {
    expect(apiSrc).toMatch(/export interface TokenInfo\b/);
    expect(apiSrc).toMatch(/export function listTokens\s*\(/);
    expect(apiSrc).toMatch(/export function createToken\s*\(/);
    expect(apiSrc).toMatch(/export function revokeToken\s*\(/);
  });
});

// ---------------------------------------------------------------------------
// QaView 接线（T10 追加——预留分区，勿删此分隔注释）
// ---------------------------------------------------------------------------
