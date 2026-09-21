<template>
  <div v-if="p">
    <h2>{{ p.name }} <StatusBadge :status="p.status" /> <StatusBadge :status="p.indexStatus" /></h2>
    <el-descriptions :column="2" border size="small">
      <el-descriptions-item label="SVN 地址">{{ p.svnUrl }}</el-descriptions-item>
      <el-descriptions-item label="工作目录">{{ p.workdir }}</el-descriptions-item>
      <el-descriptions-item label="revision">{{ p.lastSyncedRev ?? '—' }}</el-descriptions-item>
      <el-descriptions-item label="凭据">{{ p.hasCredentials ? `已配置 ${p.usernameMasked ?? ''}` : '匿名' }}{{ p.hasCert ? ' · CA证书' : '' }}{{ p.hasClientCert ? ' · mTLS客户端证书' : '' }}</el-descriptions-item>
    </el-descriptions>
    <el-alert v-if="p.errorMsg" type="error" :title="p.errorMsg" style="margin-top: 12px" />
    <div v-if="isAdmin" style="margin: 12px 0">
      <el-button size="small" @click="trigger('sync')">同步</el-button>
      <el-button size="small" @click="trigger('reindex')">重建索引</el-button>
    </div>
    <h3>同步历史（sync_events，倒序）</h3>
    <SyncEventTimeline :events="events" />
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useRoute } from 'vue-router';
import { api } from '../api';
import type { ProjectViewDto, SyncEventViewDto } from '@kb/shared';
import StatusBadge from '../components/StatusBadge.vue';
import SyncEventTimeline from '../components/SyncEventTimeline.vue';

const route = useRoute();
const id = route.params.id as string;
const p = ref<ProjectViewDto>();
const events = ref<SyncEventViewDto[]>([]);
const isAdmin = ref(false);
let timer: ReturnType<typeof setInterval> | undefined;

async function refresh() {
  p.value = (await api.get(`/projects/${id}`)).data;
  if (isAdmin.value) events.value = (await api.get(`/admin/projects/${id}/events`)).data;
}
async function trigger(action: 'sync' | 'reindex') {
  const r = await api.post(`/admin/projects/${id}/${action}`);
  ElMessage.success(`已入队：${r.data.jobId}`);
}
onMounted(async () => {
  isAdmin.value = (await api.get('/auth/me')).data.role === 'admin';
  await refresh();
  timer = setInterval(refresh, 5000);
});
onUnmounted(() => clearInterval(timer));
</script>
