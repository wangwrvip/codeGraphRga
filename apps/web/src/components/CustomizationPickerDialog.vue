<template>
  <el-dialog v-model="visible" title="从提交历史选择修订" width="760px" :close-on-click-modal="false">
    <div class="pick-toolbar">
      <el-input v-model="kw" clearable placeholder="按提交说明关键词检索" class="kw" @keyup.enter="search" @clear="search" />
      <el-input v-model="author" clearable placeholder="按作者过滤（可选）" class="au" @keyup.enter="search" @clear="search" />
      <el-button type="primary" size="small" :loading="loading" @click="search">检索</el-button>
    </div>
    <el-table :data="data?.items ?? []" size="small" border max-height="360" row-key="revision"
      @selection-change="(rows: CommitItem[]) => (selected = rows.map((r) => r.revision))">
      <el-table-column type="selection" width="42" :selectable="(row: CommitItem) => !linked.has(row.revision)" />
      <el-table-column prop="revision" label="Revision" width="92">
        <template #default="{ row }"><span class="mono">r{{ row.revision }}</span></template>
      </el-table-column>
      <el-table-column prop="author" label="作者" width="130" show-overflow-tooltip />
      <el-table-column label="时间" width="150">
        <template #default="{ row }">{{ (row.date ?? '').slice(0, 16).replace('T', ' ') }}</template>
      </el-table-column>
      <el-table-column prop="message" label="说明" min-width="200" show-overflow-tooltip />
      <el-table-column label="已关联" width="70">
        <template #default="{ row }">
          <el-tag v-if="linked.has(row.revision)" size="small" type="info">已挂</el-tag>
        </template>
      </el-table-column>
      <template #empty>{{ loading ? '加载中…' : '没有匹配的提交' }}</template>
    </el-table>
    <div class="pick-foot">
      <el-pagination layout="prev, pager, next, total" :total="data?.total ?? 0" :page-size="pageSize"
        :current-page="page" @current-change="turn" />
    </div>
    <template #footer>
      <span class="sel-hint">已选 {{ selected.length }} 个修订</span>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :disabled="selected.length === 0" :loading="adding" @click="confirm">挂载到本条目</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { addCustomizationRevision, api, type CommitItem, type CommitsPage } from '../api';

const props = defineProps<{ projectId: number; customizationId: number; linkedRevisions: number[] }>();
const emit = defineEmits<{ added: [] }>();
const visible = defineModel<boolean>({ default: false });

const kw = ref('');
const author = ref('');
const page = ref(1);
const pageSize = 20;
const data = ref<CommitsPage | null>(null);
const loading = ref(false);
const adding = ref(false);
const selected = ref<number[]>([]);
const linked = computed(() => new Set(props.linkedRevisions));

watch(visible, (open) => {
  if (open) {
    kw.value = '';
    author.value = '';
    page.value = 1;
    selected.value = [];
    void load();
  }
});

async function load(): Promise<void> {
  loading.value = true;
  try {
    const params: Record<string, unknown> = { page: page.value, pageSize };
    if (kw.value.trim()) params.q = kw.value.trim();
    if (author.value.trim()) params.author = author.value.trim();
    data.value = (await api.get<CommitsPage>(`/projects/${props.projectId}/commits`, { params })).data;
  } catch (e) {
    ElMessage.error(`提交历史加载失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  } finally {
    loading.value = false;
  }
}

function search(): void {
  page.value = 1;
  void load();
}

function turn(p: number): void {
  page.value = p;
  void load();
}

/** 逐条挂载（复用单条语义：未同步 400 / 重复 409——来自历史的修订都已同步，重复已在置灰里挡掉） */
async function confirm(): Promise<void> {
  adding.value = true;
  let ok = 0;
  const fails: string[] = [];
  try {
    for (const rev of selected.value) {
      try {
        await addCustomizationRevision(props.projectId, props.customizationId, rev);
        ok += 1;
      } catch (e) {
        fails.push(`r${rev}：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
      }
    }
    if (ok > 0) ElMessage.success(`已挂载 ${ok} 个修订`);
    if (fails.length) ElMessage.warning(fails.slice(0, 3).join('；') + (fails.length > 3 ? ` 等 ${fails.length} 条` : ''));
    if (ok > 0) {
      visible.value = false;
      emit('added');
    }
  } finally {
    adding.value = false;
  }
}
</script>

<style scoped>
.pick-toolbar { display: flex; gap: 8px; margin-bottom: 10px; }
.pick-toolbar .kw { flex: 1 1 200px; }
.pick-toolbar .au { flex: 0 1 170px; }
.pick-foot { display: flex; justify-content: flex-end; margin-top: 10px; }
.sel-hint { margin-right: auto; align-self: center; font-size: 12.5px; color: var(--kb-text-secondary, #4b5563); }
.mono { font-family: var(--kb-font-mono, Menlo, Consolas, monospace); }
</style>
