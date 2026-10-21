/**
 * SVN 访问凭据。三种认证形态按需组合：
 * - 匿名：全空；
 * - Basic：username/password；
 * - 自签/私有 CA：caPem（信任服务端证书链）；
 * - mTLS（服务端也要求客户端证书，如 four-faith 内网 SVN）：clientCertP12Base64 + clientCertPassword。
 *
 * caPem 改名自 certPem（2026-09 mTLS 支持时）：旧名语义含混（「证书」既可指信任的服务端 CA，
 * 也可指客户端证书），且当时挂的配置项 ssl-trust-file 并不存在（见 client.ts run() 的修正说明）。
 */
export interface SvnAuth {
  username?: string;
  password?: string;
  /** CA 信任链 PEM（落盘后经 servers:global:ssl-authority-files 交给 svn） */
  caPem?: string;
  /** 客户端证书 p12 的 base64（mTLS 必需；svn 的 ssl-client-cert-file 只接受 PKCS#12 文件路径） */
  clientCertP12Base64?: string;
  /** 客户端证书密码（无密码的 p12 可不填） */
  clientCertPassword?: string;
}

export interface SvnInfoResult { url: string; revision: number; repositoryRoot?: string }

export interface SvnLogEntry {
  revision: number;
  author: string;
  date: string;
  message: string;
  changedFiles: string[];
}

export interface SvnLogOptions { fromRev?: number; limit?: number }
