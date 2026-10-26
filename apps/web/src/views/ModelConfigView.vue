<template>
  <div class="mcv kb-page">
    <PageHeader title="型号配置">
      <template #actions>
        <span class="hint-inline">为项目登记设备型号：录入员在下拉中选择型号即自动落到对应项目的定制台账</span>
      </template>
    </PageHeader>

    <div class="kb-card">
      <el-table :data="projects" size="default" v-loading="loading">
        <el-table-column prop="productSlug" label="产品" width="130" />
        <el-table-column prop="name" label="项目" min-width="160" show-overflow-tooltip />
        <el-table-column label="已登记型号" min-width="380">
          <template #default="{ row }">
            <div class="tags-cell">
              <el-tag v-for="m in row.models" :key="m" closable size="small" class="mtag"
                @close="removeModel(row, m)">{{ m }}</el-tag>
              <span v-if="row.models.length === 0" class="none">未登记</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="添加" width="240">
          <template #default="{ row }">
            <div class="add-cell">
              <el-input v-model="adding[row.id]" size="small" placeholder="新型号" @keyup.enter="addModel(row)" />
              <el-button size="small" @click="addModel(row)">添加</el-button>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="150">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="bulkTarget = row; bulkVisible = true">批量粘贴</el-button>
            <el-button v-if="row.models.length > 0" link type="danger" size="small" @click="clearModels(row)">清空</el-button>
          </template>
        </el-table-column>
        <template #empty>暂无项目</template>
      </el-table>
    </div>

    <el-dialog v-model="bulkVisible" :title="`批量登记型号 — ${bulkTarget?.name ?? ''}`" width="480px">
      <el-input v-model="bulkText" type="textarea" :rows="8" placeholder="每行一个型号，也可用逗号/分号分隔；提交前自动去重" />
      <template #footer>
        <el-button @click="bulkVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="applyBulk">解析并替换该项目的型号清单</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { fetchAdminProjects, updateProjectModels, type ProjectView } from '../api';
import PageHeader from '../components/PageHeader.vue';
import { parseBulkModels } from './entry-view-model';

const projects = ref<ProjectView[]>([]);
const loading = ref(false);
const saving = ref(false);
const adding = reactive<Record<number, string>>({});
const bulkVisible = ref(false);
const bulkText = ref('');
const bulkTarget = ref<ProjectView | null>(null);

onMounted(async () => {
  loading.value = true;
  try {
    projects.value = await fetchAdminProjects();
  } catch (e) {
    ElMessage.error(`加载失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  } finally {
    loading.value = false;
  }
});

async function save(row: ProjectView, models: string[]): Promise<void> {
  saving.value = true;
  try {
    const updated = await updateProjectModels(row.id, models);
    Object.assign(row, updated);   // 服务端归一后的回显
    ElMessage.success('已保存');
  } catch (e) {
    ElMessage.error(`保存失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  } finally {
    saving.value = false;
  }
}

async function addModel(row: ProjectView): Promise<void> {
  const v = (adding[row.id] ?? '').trim();
  if (!v) return;
  if (row.models.includes(v)) {
    ElMessage.warning('该型号已登记');
    return;
  }
  adding[row.id] = '';
  await save(row, [...row.models, v]);
}

async function removeModel(row: ProjectView, m: string): Promise<void> {
  await save(row, row.models.filter((x) => x !== m));
}

async function clearModels(row: ProjectView): Promise<void> {
  try {
    await ElMessageBox.confirm(`清空 ${row.name} 的全部已登记型号？录入页下拉将不再出现该项目的型号。`, '清空型号登记', { type: 'warning' });
  } catch {
    return;
  }
  await save(row, []);
}

async function applyBulk(): Promise<void> {
  if (!bulkTarget.value) return;
  const models = parseBulkModels(bulkText.value);
  if (models.length === 0) {
    ElMessage.warning('未解析到任何型号');
    return;
  }
  await save(bulkTarget.value, models);
  bulkVisible.value = false;
  bulkText.value = '';
}
</script>

<style scoped>
.tags-cell { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.mtag { margin: 1px 4px 1px 0; }
.none { color: var(--kb-text-tertiary, #909399); font-size: 12.5px; }
.add-cell { display: flex; gap: 6px; }
.add-cell .el-input { flex: 1 1 auto; }
.hint-inline { color: var(--kb-text-tertiary, #909399); font-size: 12.5px; }
</style>
