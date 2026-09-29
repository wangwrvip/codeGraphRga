<template>
  <el-timeline>
    <el-timeline-item v-for="e in events" :key="e.id" :timestamp="e.createdAt" :type="e.status === 'error' ? 'danger' : e.status === 'ok' ? 'success' : 'info'">
      <b>{{ e.kind }}</b> · {{ e.status }}
      <pre v-if="e.detail" class="detail-pre">{{ JSON.stringify(e.detail, null, 2) }}</pre>
    </el-timeline-item>
  </el-timeline>
</template>

<script setup lang="ts">
import type { SyncEventViewDto } from '@kb/shared';
defineProps<{ events: SyncEventViewDto[] }>();
</script>

<style scoped>
.detail-pre {
  font-size: var(--kb-font-size-minor);
  font-family: var(--kb-font-mono);
  background: var(--kb-bg-subtle);
  padding: var(--kb-space-1) var(--kb-space-2);
  overflow-x: auto;
  border-radius: var(--kb-radius-sm);
}
</style>
