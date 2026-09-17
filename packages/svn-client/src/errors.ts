export type SvnErrorKind = 'network' | 'cert' | 'auth' | 'other';

export class SvnError extends Error {
  constructor(
    public readonly kind: SvnErrorKind,
    message: string,
    public readonly stderr: string,
    public readonly command: string,
  ) {
    super(message);
    this.name = 'SvnError';
  }
}

// 顺序敏感：cert 优先于 auth 优先于 network（一条 stderr 可能同时含多层报错，取最具体的原因）
const PATTERNS: Array<[SvnErrorKind, RegExp]> = [
  ['cert', /certificate|E230001|trust-server-cert|\bSSL\b/i],
  ['auth', /E170001|E215004|E175013|authentication|Unauthorized|401|forbidden/i],
  ['network', /E170013|E175002|E000103|E000106|Connection refused|timed out|Could not resolve|unable to connect/i],
];

export function classifySvnError(stderr: string, exitCode: number, command = ''): SvnError {
  for (const [kind, re] of PATTERNS) {
    if (re.test(stderr)) {
      return new SvnError(kind, `svn 命令失败（${kind}，exit=${exitCode}）：${firstLine(stderr)}`, stderr, command);
    }
  }
  return new SvnError('other', `svn 命令失败（other，exit=${exitCode}）：${firstLine(stderr)}`, stderr, command);
}

function firstLine(s: string): string {
  return (s.trim().split('\n')[0] ?? '').slice(0, 200);
}
