<template>
  <div class="diff" ref="rootEl">
    <div v-for="(f, fi) in files" :key="f.path" class="file">
      <div class="file-head" @click="toggle(fi)">
        <b>{{ collapsed.has(fi) ? '▸' : '▾' }} {{ f.path }}</b>
        <span class="add">+{{ f.additions }}</span>
        <span class="del">-{{ f.deletions }}</span>
        <span class="loc">（{{ contentRowCount(f) }} 行）</span>
      </div>
      <template v-if="!collapsed.has(fi)">
        <!-- 按文件渲染一次：行序列由 buildRows 统一构建（含各 hunk 头）。
             切勿在 hunk 循环里调用按文件构建的函数——那会把整个文件渲染 N 遍。 -->
        <div class="grid">
          <template v-for="(row, ri) in visibleRows(f, expandedAll.has(fi))" :key="ri">
            <div v-if="row.hunk !== undefined" class="hunk-head">{{ row.hunk }}</div>
            <div v-else class="row">
              <span class="ln" :class="{ del: row.del !== undefined }">{{ row.lnDel ?? '' }}</span>
              <pre class="cell" :class="{ del: row.del !== undefined }">{{ row.del ?? row.ctx ?? '' }}</pre>
              <span class="ln" :class="{ add: row.add !== undefined }">{{ row.lnAdd ?? '' }}</span>
              <pre class="cell" :class="{ add: row.add !== undefined }">{{ row.add ?? row.ctx ?? '' }}</pre>
            </div>
          </template>
        </div>
        <el-alert v-if="isTruncated(f, expandedAll.has(fi))" :closable="false" type="info"
          :title="`该文件共 ${contentRowCount(f)} 行，已截断显示前 ${TRUNCATE} 行`">
          <el-button size="small" @click="expandAll(fi)">展开全部</el-button>
        </el-alert>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import type { DiffFileDto } from '../api';
import { TRUNCATE, contentRowCount, isTruncated, visibleRows } from '../utils/diff-rows';

const props = defineProps<{ files: DiffFileDto[] }>();

/** 根元素 ref：滚动容器（.diff 自身限高内滚），文件切换时归零滚动位置 */
const rootEl = ref<HTMLElement>();

const collapsed = ref<Set<number>>(new Set());
const expandedAll = ref<Set<number>>(new Set());

// 默认仅展开第一个文件，其余折叠（大 diff 分文件折叠，design doc 第 7 节）
watch(() => props.files, (fs) => {
  collapsed.value = new Set(fs.map((_, i) => i).slice(1));
  expandedAll.value = new Set();
  // 面板内滚动（本组件限高 80vh）：换文件后沿用上一个文件的滚动偏移会让人以为内容错了位，
  // 回到顶才是「新的一份内容从第一行开始」的直觉
  rootEl.value?.scrollTo({ top: 0 });
}, { immediate: true });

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
/* 限高内滚：diff 文本可达数千行（显示截断上限 2000 行也不小），不限高会把整页撑到
   视口好几倍，页脚/操作按钮被推没。80vh 与左右文件列表的限高同口径——列表滚到
   某文件、内容区滚到同一高度，视线不用在两个滚动节奏间来回适应。 */
.diff { max-height: 80vh; overflow-y: auto; border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); }
.file { border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); margin-bottom: 10px; overflow: hidden; }
/* 长列表滚动中路径与 ±N 恒可见（sticky 不占额外布局，收起态也随文件头一起停在容器顶） */
.file-head { padding: 6px 10px; background: var(--kb-bg-subtle); cursor: pointer; display: flex; gap: 10px;
  position: sticky; top: 0; z-index: 1; }
.add { color: var(--kb-success-text); }
.del { color: var(--kb-danger-text); }
.loc { color: var(--kb-text-tertiary); font-size: 12px; }
.hunk-head { padding: 2px 10px; background: var(--kb-primary-light-9); color: var(--kb-text-secondary); font-size: 12px; }
.grid { overflow-x: auto; }
.row { display: grid; grid-template-columns: 48px 1fr 48px 1fr; }
.ln { text-align: right; padding: 0 6px; color: var(--kb-text-tertiary); font-size: 12px; background: var(--kb-bg-subtle); user-select: none; }
.cell { margin: 0; padding: 0 8px; font-family: Menlo, Consolas, monospace; font-size: 12px; white-space: pre-wrap; word-break: break-all; }
.cell.del { background: var(--kb-del-bg); }
.cell.add { background: var(--kb-add-bg); }
</style>
