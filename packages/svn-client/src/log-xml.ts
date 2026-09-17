import { XMLParser } from 'fast-xml-parser';
import type { SvnLogEntry } from './types';

export function parseSvnLogXml(xml: string): SvnLogEntry[] {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@' });
  const root = parser.parse(xml);
  const raw = root.log?.logentry;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((e: Record<string, unknown>) => ({
    revision: Number(e['@revision']),
    author: String(e.author ?? ''),
    date: String(e.date ?? ''),
    message: String(e.msg ?? ''),
    changedFiles: collectPaths(e.paths),
  }));
}

function collectPaths(paths: unknown): string[] {
  if (!paths) return [];
  const p = (paths as Record<string, unknown>).path;
  const list = Array.isArray(p) ? p : p ? [p] : [];
  return list.map((x) =>
    typeof x === 'object' && x !== null ? String((x as Record<string, unknown>)['#text'] ?? '') : String(x),
  );
}
