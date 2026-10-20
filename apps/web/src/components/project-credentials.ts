/**
 * 建项目对话框凭据区的纯逻辑（svn-mtls-cred）。
 *
 * 抽成独立模块的原因与 impact-rows.ts 相同：payload 组装规则（哪些字段进请求、
 * 密码依附于 p12、全空=匿名）值得单测锁定，而组件体不好测。FileReader 是浏览器 API，
 * 留在组件里；这里只放纯函数。
 */

/** 客户端预检用的证书大小上限（KB）。权威值是 shared 的 CERT_MAX_BYTES（api 二次校验），
 *  这里不复用常量：web 引 @kb/shared 的运行时值要走其 dist 产物，为一个数字引入构建
 *  顺序耦合不值当——服务端兜底，这里只是提前给个友好提示 */
export const CERT_MAX_KB = 100;

/** 对话框凭据区的表单形状（v-model 直接绑定的字段） */
export interface CredentialFormState {
  username: string;
  password: string;
  /** CA 信任链 PEM（信任服务端证书；改名自旧字段 certPem） */
  caPem: string;
  /** 客户端证书 p12 的 base64（FileReader 读入产物；空串=未选择文件） */
  clientCertP12Base64: string;
  /** 客户端证书密码（无密码的 p12 留空） */
  clientCertPassword: string;
}

/** 全空 → undefined（匿名只读）；否则只带非空字段，clientCertPassword 依附 p12 存在才发送
 *  （只填密码没选 p12 等于没配——服务端会丢弃该字段，这里直接当匿名处理） */
export function buildCredentialsPayload(
  f: CredentialFormState,
): { username?: string; password?: string; caPem?: string; clientCertP12Base64?: string; clientCertPassword?: string } | undefined {
  const effectivePassword = f.clientCertP12Base64 ? f.clientCertPassword : '';
  if (!f.username && !f.password && !f.caPem && !f.clientCertP12Base64 && !effectivePassword) return undefined;
  return {
    ...(f.username ? { username: f.username } : {}),
    ...(f.password ? { password: f.password } : {}),
    ...(f.caPem ? { caPem: f.caPem } : {}),
    ...(f.clientCertP12Base64 ? { clientCertP12Base64: f.clientCertP12Base64 } : {}),
    ...(effectivePassword ? { clientCertPassword: effectivePassword } : {}),
  };
}

export function emptyCredentialForm(): CredentialFormState {
  return { username: '', password: '', caPem: '', clientCertP12Base64: '', clientCertPassword: '' };
}

/**
 * **既有项目**换凭据的 payload（PATCH /admin/projects/:id credentials 合并语义；年度轮换入口）。
 * 与创建版 buildCredentialsPayload 有两点刻意不同：
 * - 全空返回 **null** 而非 undefined 的「不带键」——PATCH 不带 credentials 是空操作，用户会以为
 *   换成功了实际没换；null 让调用方禁用保存按钮，把误操作挡在发请求之前（清除走 `credentials: null`，
 *   由对话框的独立按钮显式触发，绝不与「没填」混淆）；
 * - clientCertPassword **不依附**新选的 p12：库内已有 p12、年度只换证书密码是合法场景
 *   （创建时无 p12 单填密码等于没配，故创建版丢弃该字段）。
 * 其余字段同规则：非空才带 = 替换，留空 = 保持库内现值（只换证书不掉用户名密码）。
 */
export function buildCredentialsUpdatePayload(
  f: CredentialFormState,
): { username?: string; password?: string; caPem?: string; clientCertP12Base64?: string; clientCertPassword?: string } | null {
  if (!f.username && !f.password && !f.caPem && !f.clientCertP12Base64 && !f.clientCertPassword) return null;
  return {
    ...(f.username ? { username: f.username } : {}),
    ...(f.password ? { password: f.password } : {}),
    ...(f.caPem ? { caPem: f.caPem } : {}),
    ...(f.clientCertP12Base64 ? { clientCertP12Base64: f.clientCertP12Base64 } : {}),
    ...(f.clientCertPassword ? { clientCertPassword: f.clientCertPassword } : {}),
  };
}
