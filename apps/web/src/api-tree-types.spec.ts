import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('web /tree 类型契约', () => {
  const src = readFileSync(join(__dirname, 'api.ts'), 'utf8');

  it('CommitBrief 四字段', () => {
    expect(src).toMatch(/export interface CommitBrief \{ revision: number; author: string; date: string; message: string \}/);
  });

  it('TreeResp 纯增量：dirs 不变，files 带 lastCommit，新增 dirLastCommits/asOf', () => {
    expect(src).toMatch(/dirs: string\[\]/);
    expect(src).toMatch(/lastCommit: CommitBrief \| null/);
    expect(src).toMatch(/dirLastCommits: Record<string, CommitBrief>/);
    expect(src).toMatch(/asOf: string \| null/);
  });
});
