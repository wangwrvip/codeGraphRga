<template>
  <div>
    <div class="head">
      <h2 style="margin: 0">提交历史</h2>
      <template v-if="project">
        <el-tag>{{ project.productSlug }} / {{ project.slug }}</el-tag>
        <StatusBadge :status="project.status" />
        <!-- 单文件历史模式（从文件浏览页 History 按钮带 path 进来）：标签可清除 = 回全项目历史 -->
        <el-tag v-if="filePath" closable type="info" @close="clearFilePath">文件：{{ filePath }}</el-tag>
        <router-link v-if="project.id" :to="`/projects/${project.id}`" class="back">← 项目首页</router-link>
      </template>
    </div>

    <el-alert v-if="data?.asOf" type="info" :closable="false" show-icon
      :title="`数据截止于 ${new Date(data.asOf).toLocaleString()}`" />
    <el-alert v-if="data?.syncing" type="warning" :closable="false" show-icon
      title="缓存滞后于 SVN HEAD，正在回源同步（每 5 秒自动刷新）…" style="margin-top: 6px" />

    <div class="filters">
      <el-input v-model="author" placeholder="作者" style="width: 140px" clearable @keyup.enter="reload" />
      <el-date-picker v-model="range" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开始" end-placeholder="结束" />
      <el-input v-model="kw" placeholder="提交说明关键字" style="width: 220px" clearable @keyup.enter="reload" />
      <el-button type="primary" @click="reload">查询</el-button>
      <span style="flex: 1" />
      <span class="loc">对比：</span>
      <el-input-number v-model="cmpFrom" :min="1" controls-position="right" />
      <span class="loc">→</span>
      <el-input-number v-model="cmpTo" :min="1" controls-position="right" />
      <el-button @click="doCompare">对比</el-button>
    </div>

    <el-table v-loading="loading" :data="data?.items ?? []" style="margin-top: 10px">
      <el-table-column prop="revision" label="Revision" width="100" />
      <el-table-column prop="author" label="作者" width="160" />
      <el-table-column label="时间" width="180">
        <template #default="{ row }">{{ new Date(row.date).toLocaleString() }}</template>
      </el-table-column>
      <el-table-column prop="message" label="说明" show-overflow-tooltip />
      <el-table-column prop="changedCount" label="改动文件数" width="110" />
      <el-table-column label="操作" width="120">
        <template #default="{ row }">
          <el-button link type="primary" @click="toggleDiff(row.revision)">
            {{ expandedRev === row.revision ? '收起 diff' : '查看 diff' }}
          </el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-pagination v-model:current-page="page" :page-size="pageSize" :total="data?.total ?? 0"
      layout="prev, pager, next, total" style="margin-top: 10px" @current-change="load" />

    <div v-if="expandedRev" style="margin-top: 12px">
      <el-alert v-if="diffErr" type="error" :title="`${diffErr}（可点'查看 diff'重试）`" :closable="false" show-icon />
      <el-skeleton v-else-if="diffLoading" :rows="4" animated />
      <DiffViewer v-else :files="diffFiles" />
    </div>

    <div v-if="compareFiles" style="margin-top: 12px">
      <h3>r{{ cmpFrom }} → r{{ cmpTo }} 对比</h3>
      <el-alert v-if="cmpErr" type="error" :title="cmpErr" :closable="false" show-icon />
      <DiffViewer v-else :files="compareFiles" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type CommitsPage, type DiffFileDto, type ProjectView } from '../api';
import DiffViewer from '../components/DiffViewer.vue';
import StatusBadge from '../components/StatusBadge.vue';

const route = useRoute();
const router = useRouter();
const productSlug = computed(() => String(route.params.productSlug));
const projectSlug = computed(() => String(route.params.projectSlug));
const project = ref<ProjectView | null>(null);
/** 单文件历史：?path=<项目相对路径>（文件浏览页 History 按钮带入；服务端按 changed_files 后缀反查） */
const filePath = computed(() => (typeof route.query.path === 'string' ? route.query.path : ''));

const author = ref('');
const range = ref<[string, string] | null>(null);
const kw = ref('');
const page = ref(1);
const pageSize = 50;
const data = ref<CommitsPage | null>(null);
const loading = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;

const expandedRev = ref<number | null>(null);
const diffCache = new Map<number, DiffFileDto[]>();
const diffFiles = ref<DiffFileDto[]>([]);
const diffLoading = ref(false);
const diffErr = ref('');

const cmpFrom = ref(1);
const cmpTo = ref(2);
const compareFiles = ref<DiffFileDto[] | null>(null);
const cmpErr = ref('');

onMounted(async () => {
  const list: ProjectView[] = (await api.get('/projects')).data;
  project.value = list.find((p) => p.productSlug === productSlug.value && p.slug === projectSlug.value) ?? null;
  await load();
});

onBeforeUnmount(stopPolling);

watch(() => route.fullPath, async () => {
  const list: ProjectView[] = (await api.get('/projects')).data;
  project.value = list.find((p) => p.productSlug === productSlug.value && p.slug === projectSlug.value) ?? null;
  page.value = 1;
  await load();
});

function stopPolling(): void {
  if (timer) { clearInterval(timer); timer = null; }
}

async function load(): Promise<void> {
  if (!project.value) return;
  loading.value = true;
  try {
    const params: Record<string, unknown> = { page: page.value, pageSize };
    if (author.value) params.author = author.value;
    if (range.value) { params.from = range.value[0]; params.to = range.value[1]; }
    if (kw.value) params.q = kw.value;
    if (filePath.value) params.path = filePath.value;
    data.value = (await api.get<CommitsPage>(`/projects/${project.value.id}/commits`, { params })).data;
    stopPolling();
    if (data.value.syncing) timer = setInterval(() => void load(), 5000);   // syncing 轮询（design doc 第 5 节）
  } finally {
    loading.value = false;
  }
}

function reload(): void {
  page.value = 1;
  void load();
}

/** 去掉 ?path 回全项目历史（watch route.fullPath 会自动重拉） */
function clearFilePath(): void {
  void router.push({ path: `/history/${productSlug.value}/${projectSlug.value}`, query: {} });
}

async function toggleDiff(rev: number): Promise<void> {
  diffErr.value = '';
  if (expandedRev.value === rev) { expandedRev.value = null; return; }
  expandedRev.value = rev;
  if (diffCache.has(rev)) { diffFiles.value = diffCache.get(rev)!; return; }
  diffLoading.value = true;
  try {
    const r = await api.get<DiffFileDto[]>(`/projects/${project.value!.id}/commits/${rev}/diff`);
    diffCache.set(rev, r.data);
    diffFiles.value = r.data;
  } catch (e) {
    diffErr.value = (e as { response?: { data?: { reason?: string } } }).response?.data?.reason ?? 'diff 加载失败';
  } finally {
    diffLoading.value = false;
  }
}

async function doCompare(): Promise<void> {
  cmpErr.value = '';
  compareFiles.value = null;
  try {
    const r = await api.get<DiffFileDto[]>(`/projects/${project.value!.id}/compare`, { params: { from: cmpFrom.value, to: cmpTo.value } });
    compareFiles.value = r.data;
  } catch (e) {
    cmpErr.value = (e as { response?: { data?: { reason?: string } } }).response?.data?.reason ?? '对比失败（from 必须小于 to）';
  }
}
</script>

<style scoped>
.head { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; flex-wrap: wrap; }
.filters { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 10px; }
.loc { color: #888; font-size: 12px; }
.back { color: #0969da; text-decoration: none; font-size: 13px; }
</style>
