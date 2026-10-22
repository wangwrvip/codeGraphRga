import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('DirectoryTable 纯展示契约', () => {
  const src = readFileSync(join(__dirname, 'DirectoryTable.vue'), 'utf8');

  it('三列表头 + 名称/提交/时间', () => {
    expect(src).toMatch(/>名称</);
    expect(src).toMatch(/>最后提交</);
    expect(src).toMatch(/>时间</);
  });

  it('三个 emit 与 DirectoryEntry 形状', () => {
    expect(src).toMatch(/openDir: \[name: string\]/);
    expect(src).toMatch(/openFile: \[name: string\]/);
    expect(src).toMatch(/openCommit: \[revision: number\]/);
    expect(src).toMatch(/export interface DirectoryEntry \{[\s\S]*?kind: 'dir' \| 'file'[\s\S]*?\}/);
  });

  it('无提交显示 — 且不可点击', () => {
    expect(src).toMatch(/class="dt-none">—<\/span>/);
    expect(src).toMatch(/v-if="e\.lastCommit"/);
  });

  it('长日志单行省略并带 title', () => {
    expect(src).toMatch(/:title="e\.lastCommit\.message"/);
    expect(src).toMatch(/overflow: hidden/);
    expect(src).toMatch(/text-overflow: ellipsis/);
    expect(src).toMatch(/white-space: nowrap/);
  });

  it('窄屏隐藏时间列', () => {
    expect(src).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.dt-time \{ display: none; \}/);
  });

  it('组件不取数、不依赖路由', () => {
    expect(src).not.toMatch(/api\.|useRouter|useRoute/);
  });

  it('版本号、日志、时间三处点击都 emit 同一个 openCommit', () => {
    const count = Array.from(src.matchAll(/@click="emitCommit\(e\)"/g)).length;
    expect(count).toBe(3);
  });
});
