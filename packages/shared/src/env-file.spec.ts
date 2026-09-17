import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvFile } from './env-file';

describe('loadEnvFile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-env-'));
  afterEach(() => { for (const k of ['KB_A', 'KB_B', 'KB_C']) delete process.env[k]; });
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });
  it('剥离行内注释（# 前有空白）', () => {
    const p = join(dir, 'a.env');
    writeFileSync(p, 'KB_A=admin       # 首个管理员（仅 users 空表时 seed）\n');
    loadEnvFile(p);
    expect(process.env.KB_A).toBe('admin');
  });
  it('值中的 #（无前置空白）不视为注释', () => {
    const p = join(dir, 'b.env');
    writeFileSync(p, 'KB_B=p#ss#word\n');
    loadEnvFile(p);
    expect(process.env.KB_B).toBe('p#ss#word');
  });
  it('引号包裹的值正常去引号', () => {
    const p = join(dir, 'c.env');
    writeFileSync(p, 'KB_C="hello world"\n');
    loadEnvFile(p);
    expect(process.env.KB_C).toBe('hello world');
  });
});
