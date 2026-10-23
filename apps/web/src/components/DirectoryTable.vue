<template>
  <div class="directory-table">
    <div class="dt-head">
      <span class="dt-name">名称</span>
      <span class="dt-commit">最后提交</span>
      <span class="dt-time">时间</span>
    </div>
    <el-skeleton v-if="loading" :rows="4" animated />
    <ul v-else class="dt-list">
      <li v-for="e in entries" :key="`${e.kind}:${e.name}`" class="dt-row">
        <span class="dt-name dt-name-cell" @click="open(e)">
          <TreeIcon :kind="e.kind" />
          <span class="dt-name-text">{{ e.name}}</span>
          <span v-if="e.kind === 'file' && e.size !== undefined" class="dt-size">{{ e.size }} 字节</span>
        </span>

        <span class="dt-commit">
          <template v-if="e.lastCommit">
            <a class="dt-rev" @click="emitCommit(e)">r{{ e.lastCommit.revision }}</a>
            <template v-if="firstLine(e.lastCommit.message)">
              <span class="dt-dot">·</span>
              <a class="dt-msg" :title="e.lastCommit.message" @click="emitCommit(e)">{{ firstLine(e.lastCommit.message) }}</a>
            </template>
          </template>
          <span v-else class="dt-none">—</span>
        </span>

        <span class="dt-time">
          <a v-if="e.lastCommit" class="dt-time-text" @click="emitCommit(e)">{{ fmtDate(e.lastCommit.date) }}</a>
          <span v-else class="dt-none">—</span>
        </span>
      </li>
    </ul>
  </div>
</template>

<script lang="ts">
import type { CommitBrief } from '../api';

export interface DirectoryEntry {
  name: string;
  kind: 'dir' | 'file';
  size?: number;
  lastCommit: CommitBrief | null;
}
</script>

<script setup lang="ts">
import TreeIcon from './TreeIcon.vue';

defineProps<{ entries: DirectoryEntry[]; loading?: boolean }>();
const emit = defineEmits<{
  openDir: [name: string];
  openFile: [name: string];
  openCommit: [revision: number];
}>();

function open(e: DirectoryEntry): void {
  if (e.kind === 'dir') emit('openDir', e.name);
  else emit('openFile', e.name);
}

function emitCommit(e: DirectoryEntry): void {
  if (e.lastCommit) emit('openCommit', e.lastCommit.revision);
}

function firstLine(message: string): string {
  return message.split('\n')[0] ?? '';
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { hour12: false });
}
</script>

<style scoped>
.directory-table { min-width: 0; }
/* 三列用 grid 统一列模板：列宽由容器宽度决定、与行内内容长度无关，
   否则 flex 的 `flex: 1 1 auto` 会让每行「名称」列按内容伸缩，
   「最后提交」列的左缘逐行漂移（左右参差）。 */
.dt-head, .dt-row {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 45%) 150px;
  align-items: center; gap: 12px; padding: 6px 10px; min-width: 0;
}
/* 表头吸顶：目录列表在 .dir-box / 浏览页滚动容器内滚动时，三列表头保持在顶部。
   底色必须不透明（卡片白），否则滚动中的行会从表头下面透出来。 */
.dt-head { position: sticky; top: 0; z-index: 1; background: var(--kb-bg-card);
  border-bottom: 1px solid var(--kb-border); color: var(--kb-text-tertiary); font-size: 12px; }
.dt-list { list-style: none; margin: 0; padding: 0; }
.dt-row { border-radius: var(--kb-radius-sm); font-size: 14px; }
.dt-row:hover { background: var(--kb-bg-subtle); }
.dt-name { min-width: 0; display: flex; align-items: center; gap: 8px; }
.dt-name-cell { cursor: pointer; }
.dt-name-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dt-size { color: var(--kb-text-tertiary); font-size: 12px; flex: none; }
.dt-commit { min-width: 0; display: flex; align-items: center; gap: 4px;
  color: var(--kb-text-secondary); font-size: 13px; }
.dt-rev { color: var(--kb-link); text-decoration: none; cursor: pointer; flex: none; }
.dt-msg { color: var(--kb-text-secondary); text-decoration: none; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; min-width: 0; cursor: pointer; }
.dt-rev:hover, .dt-msg:hover { text-decoration: underline; }
/* 时间列左对齐：与「最后提交」列同起于各自列的左缘，三列统一左对齐 */
.dt-time { text-align: left; color: var(--kb-text-tertiary); font-size: 12px; }
.dt-time-text { color: var(--kb-text-tertiary); text-decoration: none; cursor: pointer; }
.dt-time-text:hover { color: var(--kb-link); text-decoration: underline; }
.dt-none { color: var(--kb-text-tertiary); }
@media (max-width: 640px) {
  /* 窄屏隐藏时间列 → 列模板同步收成两列（隐藏项不生成 grid 单元，不占列） */
  .dt-head, .dt-row { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  .dt-time { display: none; }
}
</style>
