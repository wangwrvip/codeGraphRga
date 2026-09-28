import type { SvnAuth } from './types';

/**
 * 所有网络 svn 命令统一携带的证书豁免面。
 *
 * 四类豁免的由来：`unknown-ca`（自签证书，change 1 起就有）＋ `cn-mismatch`＋`expired`
 * ＋`other`——后三类是 **svn_url 为 IP 直连**部署的常态：服务器证书发给域名，用 IP 访问必然
 * cn-mismatch；内网证书过期是运维常态。dev 模式（宿主 svn）常因 ~/.subversion 里
 * 历史交互接受缓存而「看起来没事」，compose 全栈的容器是干净环境，非交互模式下只豁免
 * unknown-ca 会直接 E230001（fgv100 r4156 AI 初审实测：diff 取数失败降级 unavailable）。
 * `other` 为弱证书服务器补齐：fgv100 证书 RSA1024/RSA-MD5，实测 E230001 错误含
 * `expired + cn-mismatch + other reason(s)`，缺 `other` 时弱算法类失败仍拦截
 * （2026-09-28 服务器容器实测加 `other` 后通过，`not-yet-valid` 未出现故不加）。
 * **安全留痕**：至此豁免列表已覆盖 svn 全部失败类别，等于服务端证书校验全豁免——
 * 平台定位是内网只读同步客户端（update/log/diff，不写仓库、不依赖服务器身份做授权），
 * 可接受；证书升级后可从此处收紧。
 * svn 1.9 与 1.14 均支持逗号分隔的完整类别列表，宿主/容器口径一致。
 */
export const BASE_SVN_FLAGS = ['--non-interactive', '--trust-server-cert-failures', 'unknown-ca,cn-mismatch,expired,other',
  // 不落任何密码缓存（keyring/明文 auth）：干净 HOME 下 svn 1.9 的 keyring 未解锁会让非交互
  // Basic 认证直接 E215000（mTLS 隔离验证实测）；也符合「凭据只活在调用栈内」的安全纪律
  '--config-option', 'config:auth:password-stores='] as const;

export function buildAuthArgs(auth?: SvnAuth): string[] {
  const args: string[] = [];
  if (auth?.username) args.push('--username', auth.username);
  if (auth?.password) args.push('--password', auth.password);
  return args;
}
