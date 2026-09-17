<template>
  <el-timeline>
    <el-timeline-item v-for="e in events" :key="e.id" :timestamp="e.createdAt" :type="e.status === 'error' ? 'danger' : e.status === 'ok' ? 'success' : 'info'">
      <b>{{ e.kind }}</b> · {{ e.status }}
      <pre v-if="e.detail" style="font-size: 12px; background: #f5f7fa; padding: 6px; overflow-x: auto">{{ JSON.stringify(e.detail, null, 2) }}</pre>
    </el-timeline-item>
  </el-timeline>
</template>

<script setup lang="ts">
import type { SyncEventViewDto } from '@kb/shared';
defineProps<{ events: SyncEventViewDto[] }>();
</script>
