<template>
  <div class="kb-page">
    <PageHeader title="项目" />
    <section v-for="g in groups" :key="g.product.slug" class="kb-card group">
      <div class="group-head">
        <h3 class="group-title">{{ g.product.name }}</h3>
        <span class="slug">{{ g.product.slug }}</span>
      </div>
      <el-table :data="g.projects" size="small">
        <el-table-column prop="slug" label="项目" min-width="140" />
        <el-table-column label="SVN 状态" width="110"><template #default="{ row }"><StatusBadge :status="row.status" /></template></el-table-column>
        <el-table-column label="索引" width="110"><template #default="{ row }"><StatusBadge :status="row.indexStatus" /></template></el-table-column>
        <el-table-column prop="lastSyncedRev" label="revision" width="100" />
        <el-table-column prop="errorMsg" label="失败原因" min-width="200" show-overflow-tooltip />
        <el-table-column label="凭据" width="140">
          <template #default="{ row }">{{ row.hasCredentials ? `已配置 ${row.usernameMasked ?? ''}` : '匿名' }}{{ row.hasCert ? ' · CA证书' : '' }}{{ row.hasClientCert ? ' · mTLS' : '' }}</template>
        </el-table-column>
        <!-- 列对全员渲染：详情入口是只读页（服务端已按名单过滤），授权用户可进；
             导入是管理动作保持 admin-only；同步对登录用户全员开放（用户行=名单内项目=项目管理员，
             服务端已过滤，project-admin-delegation）。 -->
        <el-table-column label="操作" width="220">
          <template #default="{ row }">
            <el-button v-if="isAdmin" size="small" @click="trigger(row, 'import')">导入</el-button>
            <el-button size="small" @click="trigger(row, 'sync')">同步</el-button>
            <el-button size="small" text type="primary" @click="router.push(`/projects/${row.id}`)">详情</el-button>
          </template>
        </el-table-column>
      </el-table>
    </section>
    <div v-if="!groups.length" class="kb-card">
      <el-empty description="暂无项目" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useRouter } from 'vue-router';
import { api } from '../api';
import type { ProductViewDto, ProjectViewDto } from '@kb/shared';
import StatusBadge from '../components/StatusBadge.vue';
import PageHeader from '../components/PageHeader.vue';

const router = useRouter();
const products = ref<ProductViewDto[]>([]);
const projects = ref<ProjectViewDto[]>([]);
const isAdmin = ref(false);
let timer: ReturnType<typeof setInterval> | undefined;

/** 分组：admin 用产品接口的完整清单（含空产品）；user 不拉 /admin/products（403），
 *  由项目行 productSlug 自分组（产品名展示退化为 slug——user 侧本就只见名单内项目）。 */
const groups = computed(() => {
  if (isAdmin.value) {
    return products.value.map((p) => ({ product: p, projects: projects.value.filter((x) => x.productSlug === p.slug) }));
  }
  const bySlug = new Map<string, ProjectViewDto[]>();
  for (const proj of projects.value) {
    const list = bySlug.get(proj.productSlug) ?? [];
    list.push(proj);
    bySlug.set(proj.productSlug, list);
  }
  return [...bySlug.entries()].map(([slug, ps]) => ({ product: { slug, name: slug } as ProductViewDto, projects: ps }));
});

async function refresh() {
  // admin 走管理端接口（含产品列表）；user 走只读接口按 productSlug 分组
  if (isAdmin.value) {
    const [ps, js] = await Promise.all([api.get('/admin/products'), api.get('/admin/projects')]);
    products.value = ps.data;
    projects.value = js.data;
  } else {
    projects.value = (await api.get('/projects')).data;
  }
}

async function trigger(row: ProjectViewDto, action: 'import' | 'sync') {
  const r = await api.post(`/admin/projects/${row.id}/${action}`);
  ElMessage.success(`已入队：${r.data.jobId}（5 秒后自动刷新）`);
}

onMounted(async () => {
  isAdmin.value = (await api.get('/auth/me')).data.role === 'admin';
  await refresh();
  timer = setInterval(refresh, 5000);   // 4.3：状态轮询
});
onUnmounted(() => clearInterval(timer));
</script>

<style scoped>
.group { margin-bottom: var(--kb-space-6); }
.group-head { display: flex; align-items: baseline; gap: var(--kb-space-2); margin-bottom: var(--kb-space-3); }
.group-title { margin: 0; font-size: var(--kb-font-size-section); font-weight: var(--kb-font-weight-section); }
.slug { font-size: var(--kb-font-size-minor); color: var(--kb-text-tertiary); }
</style>
