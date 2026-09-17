import { createHighlighter, type Highlighter } from 'shiki';

/** 单例异步 highlighter：按 design doc 第 3 节按需加载 c/cpp/h/js/ts/xml 等 grammar，一次性预热 */
let cached: Promise<Highlighter> | null = null;
const LANGS = ['c', 'cpp', 'javascript', 'typescript', 'xml', 'json', 'shell'];

export function getHighlighter(): Promise<Highlighter> {
  cached ??= createHighlighter({ themes: ['github-light'], langs: [...LANGS] });
  return cached;
}

const EXT_MAP: Record<string, string> = {
  c: 'c', h: 'c',
  cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  xml: 'xml', json: 'json', sh: 'shell',
};

/** 按扩展名识别语言；未知扩展名 → 'text'（不高亮，直接渲染） */
export function langOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return EXT_MAP[ext] ?? 'text';
}
