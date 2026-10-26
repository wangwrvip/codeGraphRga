import { BadRequestException } from '@nestjs/common';
import type { UserRole } from '@kb/shared';
import { USER_ROLES, isValidEmail, isValidPassword, isValidUsername, USERNAME_MAX, USERNAME_MIN } from '@kb/shared';

/**
 * 管理端用户写接口的入参校验（design §4.1/§4.2）：形状规则来自 @kb/shared 的 user-rules
 * （与 web 同源），这里只负责把「不合法」翻成 400 中文错误。服务端是唯一闸口，前端校验仅为体验。
 */
export function assertUsername(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('username 必须是字符串');
  if (value.length < USERNAME_MIN || value.length > USERNAME_MAX) {
    throw new BadRequestException(`用户名长度需在 ${USERNAME_MIN}–${USERNAME_MAX} 位之间`);
  }
  if (!isValidUsername(value)) throw new BadRequestException('用户名须以字母或数字开头，后续仅限字母数字 . _ -');
  return value;
}

export function assertPassword(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('password 必须是字符串');
  if (!isValidPassword(value)) throw new BadRequestException('密码长度需在 8–72 位之间（72 为 bcrypt 上限）');
  return value;
}

export function assertEmail(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('email 必须是字符串');
  if (value.length > 256) throw new BadRequestException('邮箱过长（上限 256 字符）');
  if (!isValidEmail(value)) throw new BadRequestException('邮箱格式不正确');
  return value;
}

export function assertRole(value: unknown): UserRole {
  if (value === undefined) return 'user';   // 缺省 user
  if (!USER_ROLES.includes(value as UserRole)) {
    throw new BadRequestException("role 仅支持 'admin' / 'user' / 'customizer'");
  }
  return value as UserRole;
}
