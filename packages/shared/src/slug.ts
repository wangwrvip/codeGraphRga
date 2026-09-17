import { SLUG_PATTERN } from './constants';

export function isValidSlug(slug: string): boolean {
  return slug.length <= 64 && SLUG_PATTERN.test(slug);
}

/** 项目工作副本目录规范（delta spec：products/<product-slug>/<project-slug>/） */
export function projectWorkdir(productsRoot: string, productSlug: string, projectSlug: string): string {
  return `${productsRoot.replace(/\/+$/, '')}/${productSlug}/${projectSlug}`;
}
