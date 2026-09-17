<template>
  <el-tag :type="map[status] ?? 'info'" size="small">{{ status }}</el-tag>
</template>

<script setup lang="ts">
defineProps<{ status: string }>();
const map: Record<string, 'success' | 'warning' | 'danger' | 'info'> = {
  ready: 'success', active: 'success',
  syncing: 'warning', building: 'warning', pending: 'info', creating: 'info',
  error: 'danger', disabled: 'info', ok: 'success',
};
</script>
