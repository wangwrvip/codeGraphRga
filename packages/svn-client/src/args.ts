import type { SvnAuth } from './types';

/** 所有网络 svn 命令统一携带（自签证书仅放行 unknown-ca 一类；change 1 实测可用） */
export const BASE_SVN_FLAGS = ['--non-interactive', '--trust-server-cert-failures', 'unknown-ca'] as const;

export function buildAuthArgs(auth?: SvnAuth): string[] {
  const args: string[] = [];
  if (auth?.username) args.push('--username', auth.username);
  if (auth?.password) args.push('--password', auth.password);
  return args;
}
