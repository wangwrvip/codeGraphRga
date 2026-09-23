import { describe, expect, it } from 'vitest';
import { EMAIL_MAX, isValidEmail, isValidPassword, isValidUsername } from './user-rules';

/** 用户管理字段规则（design §4.1）：与 api/web 两端共用，规则错了两端一起错，故钉死边界值。 */
describe('用户字段规则', () => {
  it('用户名：3–64 位、字母数字开头、后续 [A-Za-z0-9._-]', () => {
    expect(isValidUsername('abc')).toBe(true);
    expect(isValidUsername('a.b-c_d')).toBe(true);
    expect(isValidUsername('A9._-z')).toBe(true);
    expect(isValidUsername('ab')).toBe(false);            // 太短
    expect(isValidUsername('-abc')).toBe(false);          // 符号开头
    expect(isValidUsername('.abc')).toBe(false);          // 符号开头
    expect(isValidUsername('ab c')).toBe(false);          // 空格
    expect(isValidUsername('a'.repeat(64))).toBe(true);
    expect(isValidUsername('a'.repeat(65))).toBe(false);  // 太长
    expect(isValidUsername('张三')).toBe(false);           // 非 ASCII
  });

  it('密码：8–72 位（72 是 bcrypt 输入上限，超出显式拒绝）', () => {
    expect(isValidPassword('12345678')).toBe(true);
    expect(isValidPassword('1234567')).toBe(false);
    expect(isValidPassword('x'.repeat(72))).toBe(true);
    expect(isValidPassword('x'.repeat(73))).toBe(false);  // 静默截断会让前 72 位相同的密码撞库
  });

  it('邮箱：宽松形状 + 长度上限 256', () => {
    expect(isValidEmail('a@b.c')).toBe(true);
    expect(isValidEmail('first.last@sub.example.com')).toBe(true);
    expect(isValidEmail('b@example')).toBe(false);        // 无点号域
    expect(isValidEmail('a b@example.com')).toBe(false);  // 空白
    expect(isValidEmail('@example.com')).toBe(false);
    expect(isValidEmail(`${'a'.repeat(EMAIL_MAX)}@x.y`)).toBe(false);   // 超长
  });
});
