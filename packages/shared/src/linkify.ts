/** 统一定位链接：唯一生成/解析点（检索结果、调用链、后续评审评论与 AI 回答复用）。
 *  格式：/browse/<productSlug>/<projectSlug>/<path>#L<line>（path 可空、line 可省略）。
 *  采用三元格式：(product_id, slug) 是复合唯一键，二元 slug 无法唯一定位项目。 */
export interface BrowseLocation { productSlug: string; projectSlug: string; path: string; line?: number }

/** 反斜杠归一为斜杠、折叠连续斜杠、剥离首部斜杠（尾部斜杠保留——由调用方决定是否去尾） */
export function normalizeRelPath(p: string): string {
  return p.replaceAll('\\', '/').replace(/\/{2,}/g, '/').replace(/^\/+/, '');
}

export function buildBrowseUrl(loc: BrowseLocation): string {
  const path = normalizeRelPath(loc.path).replace(/\/+$/, '');
  const base = `/browse/${loc.productSlug}/${loc.projectSlug}${path ? `/${path}` : ''}`;
  return loc.line && loc.line > 0 ? `${base}#L${loc.line}` : base;
}

export function parseBrowseUrl(url: string): BrowseLocation | null {
  const m = /^\/browse\/([^/?#\s]+)\/([^/?#\s]+)\/?([^?#]*)(?:\?[^#]*)?(?:#L(\d+))?$/.exec(url);
  if (!m) return null;
  return {
    productSlug: decodeURIComponent(m[1]),
    projectSlug: decodeURIComponent(m[2]),
    path: normalizeRelPath(decodeURIComponent(m[3] ?? '')),
    line: m[4] ? Number(m[4]) : undefined,
  };
}
