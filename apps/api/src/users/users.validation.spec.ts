import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { assertRole } from './users.validation';

describe('assertRole（角色三档）', () => {
  it('缺省回 user；三档全放行', () => {
    expect(assertRole(undefined)).toBe('user');
    expect(assertRole('admin')).toBe('admin');
    expect(assertRole('user')).toBe('user');
    expect(assertRole('customizer')).toBe('customizer');
  });
  it('未知角色 400', () => {
    expect(() => assertRole('root')).toThrow(BadRequestException);
    expect(() => assertRole('root')).toThrow(/role 仅支持/);
  });
});
