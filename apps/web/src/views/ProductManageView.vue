<template>
  <div class="kb-page">
    <PageHeader title="产品管理" />
    <div class="manage-cols">
      <div class="col kb-card">
        <h3 class="section-title">产品</h3>
        <el-table :data="products" size="small">
          <el-table-column prop="slug" label="slug" />
          <el-table-column prop="name" label="名称" />
          <el-table-column label="状态" width="100"><template #default="{ row }"><StatusBadge :status="row.status" /></template></el-table-column>
          <el-table-column label="操作" width="180">
            <template #default="{ row }">
              <el-button size="small" @click="openCreate(row.slug)">建项目</el-button>
              <el-button v-if="row.status === 'active'" size="small" text type="warning" @click="setStatus(row, 'disabled')">停用</el-button>
              <el-button v-else size="small" text type="success" @click="setStatus(row, 'active')">启用</el-button>
            </template>
          </el-table-column>
        </el-table>
        <el-form inline class="form-gap">
          <el-form-item><el-input v-model="newProduct.slug" placeholder="slug（kebab-case）" /></el-form-item>
          <el-form-item><el-input v-model="newProduct.name" placeholder="产品名称" /></el-form-item>
          <el-button type="primary" @click="createProduct">新增产品</el-button>
        </el-form>
      </div>
    </div>
  </div>
  <ProjectFormDialog v-model="dialogVisible" :product-slug="dialogProduct" @created="load" />
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api';
import type { ProductViewDto } from '@kb/shared';
import StatusBadge from '../components/StatusBadge.vue';
import ProjectFormDialog from '../components/ProjectFormDialog.vue';
import PageHeader from '../components/PageHeader.vue';

const products = ref<ProductViewDto[]>([]);
const newProduct = reactive({ slug: '', name: '' });
const dialogVisible = ref(false);
const dialogProduct = ref('');
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

async function load() { products.value = (await api.get('/admin/products')).data; }
async function createProduct() {
  if (!SLUG.test(newProduct.slug)) { ElMessage.warning('slug 必须是 kebab-case'); return; }
  await api.post('/admin/products', newProduct);
  ElMessage.success('产品已创建');
  Object.assign(newProduct, { slug: '', name: '' });
  await load();
}
async function setStatus(row: ProductViewDto, status: 'active' | 'disabled') {
  await api.patch(`/admin/products/${row.id}`, { status });
  await load();
}
function openCreate(slug: string) { dialogProduct.value = slug; dialogVisible.value = true; }
onMounted(load);
</script>

<style scoped>
.manage-cols { display: flex; gap: var(--kb-space-7); flex-wrap: wrap; }
.col { flex: 1; min-width: 380px; }
.section-title { margin: 0 0 var(--kb-space-3); font-size: var(--kb-font-size-section); font-weight: var(--kb-font-weight-section); }
.form-gap { margin-top: var(--kb-space-4); }
</style>
