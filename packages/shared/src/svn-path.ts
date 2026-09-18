/** 反斜杠归一为斜杠、折叠连续斜杠（与 linkify.normalizeRelPath 同款语义，但不剥首部斜杠——
 *  本函数的输入是 svn diff 的 Index 路径，可能带仓库根前缀，剥前导斜杠会改变前缀判定）。 */
function normalize(p: string): string {
  return p.replaceAll('\\', '/').replace(/\/{2,}/g, '/');
}

/** svn_url 的 pathname 段（去掉前导/尾随斜杠）；非 URL 形态（本地路径、空串）返回 [] 表示跳过剥离 */
function urlPathSegments(svnUrl: string): string[] {
  try {
    const u = new URL(svnUrl);
    return decodeURIComponent(u.pathname).replace(/\/+$/, '').split('/').filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * svn URL diff 的 Index 路径 → 项目相对路径：先剥仓库根（svn_url 去掉最后一段），再剥项目段。
 *
 * 三条实测事实（2026-09-18 本机核实）决定了这个形状：
 * 1. `svn diff -r N:M <URL>` 打印的 Index 路径相对**该 URL**：svn_url 已是项目目录（FGV100 即如此）时
 *    路径本就是项目相对的（本函数是空操作）；只有 svn_url 指向上级目录/仓库根时，路径才是仓库根相对的
 *    （形如 `trunk/NVR_APP/branches/projectMixmultiple/libStore/x.c`）。
 * 2. 仓库根**无法**从 svn_url 单点推出（拿到的只有 URL 自己的路径），而 svn diff 又给出仓库根相对的路径，
 *    所以项目段必须按「URL 最后一段在路径中的出现位置」剔除——这就是「再剥项目段」的落地方式。
 * 3. 与 history.service.ts 的 svnDiffParsed 内联逻辑同源（同一套 new URL + 剥前缀规则），
 *    但那里只服务 api 的渲染；本函数供 worker 复用。已知的少量重复由两侧用例各自守护。
 *
 * 若路径里根本不含项目段（属于仓库里别的目录），原样返回，不做任何猜测性裁剪。
 */
export function toProjectRelativePath(svnUrl: string, rawPath: string): string {
  const rel = normalize(rawPath);
  const segs = urlPathSegments(svnUrl);
  if (segs.length === 0) return rel;

  // ① 剥仓库根：svn_url 去掉最后一段
  const repoRoot = segs.slice(0, -1).join('/');
  let out = rel;
  if (repoRoot && out.startsWith(`${repoRoot}/`)) out = out.slice(repoRoot.length + 1);

  // ② 剥项目段：svn_url 的最后一段（其后即项目内路径）
  const projectSub = segs[segs.length - 1];
  const cut = out.indexOf(`${projectSub}/`);
  return cut >= 0 ? out.slice(cut + projectSub.length + 1) : out;
}
