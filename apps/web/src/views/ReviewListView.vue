<template>
  <div class="kb-page">
    <PageHeader title="评审">
      <template #actions>
        <el-switch v-model="mine" data-test="mine" active-text="待我评审" @change="reload" />
      </template>
    </PageHeader>

    <div class="kb-filters">
      <el-select v-model="projectId" placeholder="全部项目" clearable class="f-project" @change="reload">
        <el-option v-for="p in projects" :key="p.id" :label="p.name" :value="p.id" />
      </el-select>
      <el-select v-model="status" placeholder="全部状态" clearable class="f-status" @change="reload">
        <el-option v-for="s in STATUS_OPTIONS" :key="s.value" :label="s.label" :value="s.value" />
      </el-select>
      <el-button type="primary" @click="reload">查询</el-button>
    </div>

    <el-alert v-if="error" type="error" :title="error" :closable="false" show-icon class="alert-gap" />

    <div class="kb-card">
      <el-table v-loading="loading" :data="page?.items ?? []" data-test="reviews" @row-click="openDetail">
        <el-table-column prop="projectName" label="项目" width="200" />
        <el-table-column prop="revision" label="Revision" width="100" />
        <el-table-column label="状态" width="110">
          <template #default="{ row }">
            <el-tag :type="STATUS_TAG[row.status] ?? 'info'" size="small">{{ statusLabel(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="AI 状态" width="120">
          <template #default="{ row }">
            <el-tag size="small" type="info">{{ aiStateLabel(row.aiState) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="author" label="提交人" width="160" />
        <el-table-column label="创建时间" width="180">
          <template #default="{ row }">{{ new Date(row.createdAt).toLocaleString() }}</template>
        </el-table-column>
        <el-table-column label="操作" width="100">
          <template #default="{ row }">
            <el-button link type="primary" @click.stop="openDetail(row)">查看</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-pagination v-model:current-page="pageNo" :page-size="PAGE_SIZE" :total="page?.total ?? 0"
      layout="prev, pager, next, total" class="pager" @current-change="load" />
  </div>
</template>

<script setup lang="ts">
import { onActivated, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, fetchReviews, type ProjectView, type ReviewsPage } from '../api';
import { buildReviewsQuery, statusLabel } from './review-view-model';
import PageHeader from '../components/PageHeader.vue';

/** 服务端 `pageSize` 上限 200（`ListReviewsQueryDto` 的 `@Max`），这里取一个够用且不触顶的值 */
const PAGE_SIZE = 20;

const STATUS_OPTIONS = [
  { value: 'pending', label: '待评审' },
  { value: 'reviewing', label: '评审中' },
  { value: 'approved', label: '已通过' },
  { value: 'rejected', label: '已驳回' },
];
/** Element 的 tag type（`statusLabel` 只管中文名，颜色在这里） */
const STATUS_TAG: Record<string, string> = { pending: 'warning', reviewing: '', approved: 'success', rejected: 'danger' };

const AI_STATE_LABELS: Record<string, string> = {
  pending: '待初判', running: '初判中', done: '已初判', partial: '部分完成', unavailable: '不可用', failed: '失败',
};

// keep-alive 的 include 按组件名匹配（见 App.vue），script setup 不会自动带名字
defineOptions({ name: 'ReviewListView' });

const router = useRouter();
const projects = ref<ProjectView[]>([]);
const projectId = ref<number | null>(null);
const status = ref<string | null>(null);
const mine = ref(false);
const pageNo = ref(1);
const page = ref<ReviewsPage | null>(null);
const loading = ref(false);
const error = ref('');

onMounted(async () => {
  try {
    projects.value = (await api.get<ProjectView[]>('/projects')).data;
  } catch {
    // 项目下拉取不到不影响列表主体（仍可按状态/待我评审过滤）
    projects.value = [];
  }
  await load();
});

/**
 * keep-alive 复活（从评审详情返回）：页码/过滤条件随组件缓存原样保留，这里只静默
 * 刷新当前页——在详情页流转过状态后回来，列表的状态列要能看到变化。
 * 首次激活时 onMounted 尚在装载（page 还没就绪），跳过避免重复首拉。
 */
onActivated(() => {
  if (page.value) void load();
});

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    page.value = await fetchReviews(buildReviewsQuery({
      projectId: projectId.value, status: status.value, mine: mine.value, page: pageNo.value, pageSize: PAGE_SIZE,
    }));
  } catch {
    // 列表读不到是错误态（与影响面的「恒 200 + 合成降级」不同构，不能混同）
    error.value = '评审列表加载失败';
    page.value = null;
  } finally {
    loading.value = false;
  }
}

function reload(): void {
  pageNo.value = 1;
  void load();
}

function openDetail(row: { id: number }): void {
  void router.push(`/reviews/${row.id}`);
}

function aiStateLabel(s: string): string {
  return AI_STATE_LABELS[s] ?? s;
}
</script>

<style scoped>
.f-project { width: 220px; }
.f-status { width: 160px; }
.alert-gap { margin-top: var(--kb-space-2); }
.pager { margin-top: var(--kb-space-3); justify-content: flex-end; }
</style>
