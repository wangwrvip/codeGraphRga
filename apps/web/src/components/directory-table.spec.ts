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

  it('三列用 grid 统一列模板：列宽与行内内容长度无关（左右不参差）', () => {
    // flex 的 `flex: 1 1 auto` 让「名称」列按内容伸缩 → 每行「最后提交」列左缘漂移。
    // grid 的固定列模板让三列左缘逐行一致。
    expect(src).toMatch(/display: grid; grid-template-columns: minmax\(0, 1fr\) minmax\(0, 45%\) 150px;/);
    expect(src).not.toMatch(/\.dt-name \{[^}]*flex:\s*1 1 auto/);
    expect(src).not.toMatch(/\.dt-commit \{[^}]*flex:\s*1 1 45%/);
  });

  it('窄屏列模板同步收成两列（隐藏时间列不占列）', () => {
    expect(src).toMatch(/@media \(max-width: 640px\)[\s\S]*?grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\);/);
  });

  it('表头在滚动容器内吸顶（sticky + 不透明底色，滚动行不从下面透出）', () => {
    const head = src.match(/\.dt-head \{[^}]*\}/)?.[0] ?? '';
    expect(head).toMatch(/position:\s*sticky/);
    expect(head).toMatch(/top:\s*0/);
    expect(head).toMatch(/background:\s*var\(--kb-bg-card\)/);
  });

  it('时间列左对齐（与「最后提交」列统一左缘）', () => {
    expect(src).toMatch(/\.dt-time \{ text-align: left;/);
    expect(src).not.toMatch(/\.dt-time \{[^}]*text-align:\s*right/);
  });

  it('组件不取数、不依赖路由', () => {
    expect(src).not.toMatch(/api\.|useRouter|useRoute/);
  });

  it('版本号、日志、时间三处点击都 emit 同一个 openCommit', () => {
    const count = Array.from(src.matchAll(/@click="emitCommit\(e\)"/g)).length;
    expect(count).toBe(3);
  });
});
