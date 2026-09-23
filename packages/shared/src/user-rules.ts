/**
 * 用户管理字段的形状规则（admin-user-management，design §4.1）。
 * api 的 UsersService（400 中文错误包装）与 web 的 UserManageView（即时反馈）共用这一份——
 * 「前端镜像服务端校验」最容易漂移成两套规则，这里用同源代替镜像（先例：isValidPattern）。
 */
export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 64;
export const PASSWORD_MIN = 8;
/** bcrypt 输入上限：超出必须显式拒绝——bcrypt 只取前 72 字节，静默截断会让「前 72 位相同的密码」撞库 */
export const PASSWORD_MAX = 72;
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** user_notify_prefs.address 列宽（VARCHAR(256)） */
export const EMAIL_MAX = 256;

export function isValidUsername(v: string): boolean {
  return v.length >= USERNAME_MIN && v.length <= USERNAME_MAX && USERNAME_RE.test(v);
}

export function isValidPassword(v: string): boolean {
  return v.length >= PASSWORD_MIN && v.length <= PASSWORD_MAX;
}

export function isValidEmail(v: string): boolean {
  return v.length <= EMAIL_MAX && EMAIL_RE.test(v);
}
