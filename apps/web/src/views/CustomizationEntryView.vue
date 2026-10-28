<template>
  <div class="cev kb-page">
    <PageHeader title="定制录入">
      <template #actions>
        <span class="hint-inline">选择产品型号自动落到对应项目的定制台账；只管理与您创建的条目</span>
      </template>
    </PageHeader>

    <!-- 新增表单卡 -->
    <div class="kb-card form-card">
      <div class="form-row">
        <el-select v-model="form.modelIndex" filterable placeholder="产品型号（同名按项目名区分）" class="model-select">
          <el-option v-for="(o, i) in models" :key="`${o.projectId}:${o.model}`" :label="modelOptionLabel(o)" :value="i" />
        </el-select>
        <el-input v-model="form.customId" placeholder="定制号（必填）" class="cid-input" />
        <el-date-picker v-model="form.customDate" type="date" value-format="YYYY-MM-DD" placeholder="定制日期（必填）" class="date-picker" />
        <el-button type="primary" :loading="creating" @click="create">新增定制</el-button>
        <el-button @click="moreVisible = !moreVisible">{{ moreVisible ? '收起' : '更多属性' }}</el-button>
      </div>
      <!-- 可空后补属性：v-if 直渲染（原 el-collapse+v-show 双重控制导致内容永远展不开，走查暴露后简化） -->
      <div v-if="moreVisible">
          <div class="form-grid">
            <el-select v-model="form.category" clearable placeholder="选择类别" style="width: 100%">
              <el-option v-for="c in CATEGORY_OPTIONS" :key="c" :label="c" :value="c" />
            </el-select>
            <el-input v-model="form.customer" placeholder="客户名" />
            <el-input v-model="form.releaseFirmware" placeholder="固件版本" />
            <el-input v-model="form.releaseConfirmBy" placeholder="研发确认人" />
            <el-input v-model="form.releasePublishBy" placeholder="测试发布人" />
            <el-date-picker v-model="form.releaseDate" type="date" value-format="YYYY-MM-DD" placeholder="发布日期" clearable style="width: 100%" />
          </div>
          <el-input v-model="form.summary" type="textarea" :rows="2" placeholder="摘要" class="summary" />
      </div>
      <el-alert v-if="models.length === 0 && !loadingModels" type="info" :closable="false" show-icon class="gap"
        title="暂无已登记的产品型号，请联系管理员在「管理 → 型号配置」页登记" />
    </div>

    <!-- 我的条目 -->
    <div class="kb-card">
      <div class="list-head">
        <h2>我的条目</h2>
        <el-input v-model="query" clearable placeholder="按定制号、型号、客户名、摘要或项目筛选" class="search" />
      </div>
      <el-table :data="filtered" size="default">
        <!-- 平台上传件（spec「录入员上传文档」）：展开行按需拉列表；录入员面天然限自己条目（服务端 created_by 闸），
             故 manageable 恒真；@changed 重拉 mine 让统计与行内数据一致 -->
        <el-table-column type="expand">
          <template #default="{ row }">
            <CustomizationDocsSection :key="row.id" :face="{ kind: 'entry', cid: row.id }" manageable @changed="reload" />
          </template>
        </el-table-column>
        <el-table-column label="定制号" min-width="170">
          <template #default="{ row }"><span class="mono">{{ row.customId }}</span></template>
        </el-table-column>
        <el-table-column label="型号" min-width="120">
          <template #default="{ row }">
            <el-tag v-for="m in row.models" :key="m" size="small" type="info" class="mtag">{{ m }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="customDate" label="定制日期" width="108" />
        <el-table-column label="状态" width="86">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'released' ? 'success' : row.status === 'closed' ? 'info' : 'warning'">
              {{ STATUS_LABELS[row.status as CustomizationStatus] }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="projectName" label="所在项目" min-width="140" show-overflow-tooltip />
        <el-table-column label="操作" width="80">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="openEdit(row)">编辑</el-button>
          </template>
        </el-table-column>
        <template #empty>还没有您创建的定制条目</template>
      </el-table>
    </div>

    <EntryFormDialog v-model="editVisible" :project-id="editing?.projectId ?? 0" :product-name="editing?.projectName ?? ''"
      :models="models" :entry="editing" @saved="onSaved" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import type { CustomizationStatus } from '@kb/shared';
import {
  createEntryCustomization, fetchEntryModels, fetchMyCustomizations,
  type EntryModelOption, type MyCustomizationView,
} from '../api';
import CustomizationDocsSection from '../components/CustomizationDocsSection.vue';
import EntryFormDialog from '../components/EntryFormDialog.vue';
import PageHeader from '../components/PageHeader.vue';
import { CATEGORY_OPTIONS, STATUS_LABELS } from './ledger-view-model';
import { filterMyEntries, modelOptionLabel } from './entry-view-model';

const models = ref<EntryModelOption[]>([]);
const mine = ref<MyCustomizationView[]>([]);
const loadingModels = ref(false);
const creating = ref(false);
const query = ref('');
const moreVisible = ref(false);
const editVisible = ref(false);
const editing = ref<MyCustomizationView | null>(null);

const form = ref({
  modelIndex: 0,
  customId: '',
  customDate: '',
  category: '',
  customer: '',
  summary: '',
  releaseFirmware: '',
  releaseConfirmBy: '',
  releasePublishBy: '',
  releaseDate: '',
});

const filtered = computed(() => filterMyEntries(mine.value, query.value));

async function reload(): Promise<void> {
  const [ms, list] = await Promise.all([fetchEntryModels(), fetchMyCustomizations()]);
  models.value = ms;
  mine.value = list;
}

onMounted(async () => {
  loadingModels.value = true;
  try {
    await reload();
  } catch (e) {
    ElMessage.error(`加载失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  } finally {
    loadingModels.value = false;
  }
});

async function create(): Promise<void> {
  const opt = models.value[form.value.modelIndex];
  if (!opt || !form.value.customId.trim() || !form.value.customDate) {
    ElMessage.warning('产品型号、定制号、定制日期三项必填');
    return;
  }
  creating.value = true;
  try {
    const f = form.value;
    const view = await createEntryCustomization({
      customId: f.customId.trim(),
      model: opt.model,
      customDate: f.customDate,
      projectId: opt.projectId,   // 下拉已带项目名消歧，始终显式提交
      category: f.category || undefined,
      customer: f.customer || undefined,
      summary: f.summary || undefined,
      releaseFirmware: f.releaseFirmware || undefined,
      releaseConfirmBy: f.releaseConfirmBy || undefined,
      releasePublishBy: f.releasePublishBy || undefined,
      releaseDate: f.releaseDate || undefined,
    });
    ElMessage.success(`已创建（落在 ${view.projectName} 的定制台账）`);
    mine.value.unshift(view);
    form.value.customId = '';
    form.value.customDate = '';
  } catch (e) {
    ElMessage.error(`创建失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  } finally {
    creating.value = false;
  }
}

function openEdit(row: MyCustomizationView): void {
  editing.value = row;
  editVisible.value = true;
}

function onSaved(view: MyCustomizationView): void {
  const i = mine.value.findIndex((it) => it.id === view.id);
  if (i >= 0) Object.assign(mine.value[i], view);   // 原地更新（不替换行对象）
  else mine.value.unshift(view);
  if (editing.value) editing.value = null;
}

watch(editVisible, (open) => {
  if (!open) editing.value = null;
});
</script>

<style scoped>
.form-card { margin-bottom: 16px; }
.form-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.model-select { flex: 1 1 260px; max-width: 360px; }
.cid-input { flex: 1 1 200px; max-width: 280px; }
.date-picker { width: 180px; }
.form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; margin-bottom: 10px; }
.summary { margin-top: 2px; }
.list-head { display: flex; align-items: baseline; gap: 14px; margin-bottom: 12px; flex-wrap: wrap; }
.list-head h2 { font-size: 15px; margin: 0; }
.search { flex: 1 1 240px; max-width: 360px; margin-left: auto; }
.mono { font-family: var(--kb-font-mono, Menlo, Consolas, monospace); }
.mtag { margin-right: 4px; }
.gap { margin-top: 12px; }
.hint-inline { color: var(--kb-text-tertiary, #909399); font-size: 12.5px; }
</style>
