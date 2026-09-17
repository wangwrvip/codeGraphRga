<template>
  <div class="diff">
    <div v-for="(f, fi) in files" :key="f.path" class="file">
      <div class="file-head" @click="toggle(fi)">
        <b>{{ collapsed.has(fi) ? '▸' : '▾' }} {{ f.path }}</b>
        <span class="add">+{{ f.additions }}</span>
        <span class="del">-{{ f.deletions }}</span>
        <span class="loc">（{{ rowCount(f) }} 行）</span>
      </div>
      <template v-if="!collapsed.has(fi)">
        <div v-for="(h, hi) in f.hunks" :key="hi" class="hunk">
          <div class="hunk-head">@@ -{{ h.oldStart }},{{ h.oldLines }} +{{ h.newStart }},{{ h.newLines }} @@</div>
          <div class="grid">
            <div v-for="(row, ri) in visibleRows(f)" :key="hi + ':' + ri" class="row">
              <span class="ln" :class="{ del: row.del !== undefined }">{{ row.lnDel ?? '' }}</span>
              <pre class="cell" :class="{ del: row.del !== undefined }">{{ row.del ?? row.ctx ?? '' }}</pre>
              <span class="ln" :class="{ add: row.add !== undefined }">{{ row.lnAdd ?? '' }}</span>
              <pre class="cell" :class="{ add: row.add !== undefined }">{{ row.add ?? row.ctx ?? '' }}</pre>
            </div>
          </div>
        </div>
        <el-alert v-if="isTruncated(f)" :closable="false" type="info"
          :title="`该文件共 ${rowCount(f)} 行，已截断显示前 ${TRUNCATE} 行`">
          <el-button size="small" @click="expandAll(fi)">展开全部</el-button>
        </el-alert>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import type { DiffFileDto, DiffHunkDto } from '../api';

const props = defineProps<{ files: DiffFileDto[] }>();
const TRUNCATE = 2000;   // design doc 第 5 节：单文件 >2000 行截断 + 展开

const collapsed = ref<Set<number>>(new Set());
const expandedAll = ref<Set<number>>(new Set());

// 默认仅展开第一个文件，其余折叠（大 diff 分文件折叠，design doc 第 7 节）
watch(() => props.files, (fs) => {
  collapsed.value = new Set(fs.map((_, i) => i).slice(1));
  expandedAll.value = new Set();
}, { immediate: true });

interface Row { del?: string; add?: string; ctx?: string; lnDel?: number; lnAdd?: number }

/** side-by-side 配对：hunk 内连续 - 块与 + 块按行号对齐成行，余量单边呈现 */
function rowsOf(h: DiffHunkDto): Row[] {
  const rows: Row[] = [];
  let i = 0;
  let oldNo = h.oldStart;
  let newNo = h.newStart;
  while (i < h.lines.length) {
    const l = h.lines[i];
    if (l.t === ' ') { rows.push({ ctx: l.s, lnDel: oldNo++, lnAdd: newNo++ }); i++; continue; }
    const dels: string[] = []; const adds: string[] = [];
    while (h.lines[i]?.t === '-') { dels.push(h.lines[i].s); oldNo++; i++; }
    while (h.lines[i]?.t === '+') { adds.push(h.lines[i].s); newNo++; i++; }
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) {
      rows.push({
        del: dels[k], add: adds[k],
        lnDel: dels[k] !== undefined ? oldNo - dels.length + k : undefined,
        lnAdd: adds[k] !== undefined ? newNo - adds.length + k : undefined,
      });
    }
  }
  return rows;
}

function allRows(f: DiffFileDto): Row[] {
  const out: Row[] = [];
  for (const h of f.hunks) {
    out.push({ ctx: `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@` });
    out.push(...rowsOf(h));
  }
  return out;
}

function rowCount(f: DiffFileDto): number {
  return allRows(f).length;
}

function visibleRows(f: DiffFileDto): Row[] {
  const rows = allRows(f);
  return expandedAll.value.has(filesIndex(f)) ? rows : rows.slice(0, TRUNCATE);
}

function filesIndex(f: DiffFileDto): number {
  return props.files.indexOf(f);
}

function isTruncated(f: DiffFileDto): boolean {
  return rowCount(f) > TRUNCATE && !expandedAll.value.has(filesIndex(f));
}

function toggle(i: number): void {
  const next = new Set(collapsed.value);
  if (next.has(i)) next.delete(i); else next.add(i);
  collapsed.value = next;
}

function expandAll(i: number): void {
  const next = new Set(expandedAll.value);
  next.add(i);
  expandedAll.value = next;
}
</script>

<style scoped>
.file { border: 1px solid #eee; border-radius: 4px; margin-bottom: 10px; overflow: hidden; }
.file-head { padding: 6px 10px; background: #f7f8fa; cursor: pointer; display: flex; gap: 10px; }
.add { color: #1a7f37; }
.del { color: #cf222e; }
.loc { color: #999; font-size: 12px; }
.hunk-head { padding: 2px 10px; background: #f0f6fc; color: #57606a; font-size: 12px; }
.grid { overflow-x: auto; }
.row { display: grid; grid-template-columns: 48px 1fr 48px 1fr; }
.ln { text-align: right; padding: 0 6px; color: #aaa; font-size: 12px; background: #fafbfc; user-select: none; }
.cell { margin: 0; padding: 0 8px; font-family: Menlo, Consolas, monospace; font-size: 12px; white-space: pre-wrap; word-break: break-all; }
.cell.del { background: #ffebe9; }
.cell.add { background: #e6ffec; }
</style>
