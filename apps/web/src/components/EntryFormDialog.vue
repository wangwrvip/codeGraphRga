<template>
  <el-dialog v-model="visible" :title="entry ? '编辑定制条目' : '新增定制'" width="640px" :close-on-click-modal="false">
    <el-form :model="form" label-width="96px">
      <el-form-item label="定制号" required>
        <el-input v-model="form.customId" placeholder="例：FF625350002868BB" />
      </el-form-item>
      <el-form-item label="产品型号" required>
        <el-select v-model="form.modelIndex" filterable placeholder="选择设备型号（同名型号按项目名区分）" style="width: 100%">
          <el-option v-for="(o, i) in options" :key="`${o.projectId}:${o.model}`" :label="modelOptionLabel(o)" :value="i" />
        </el-select>
      </el-form-item>
      <el-form-item label="定制日期" required>
        <el-date-picker v-model="form.customDate" type="date" value-format="YYYY-MM-DD" placeholder="选择日期" style="width: 100%" />
      </el-form-item>
      <el-form-item label="类别">
        <el-select v-model="form.category" clearable placeholder="选择类别（可空）" style="width: 100%">
          <el-option v-for="c in CATEGORY_OPTIONS" :key="c" :label="c" :value="c" />
        </el-select>
      </el-form-item>
      <el-form-item label="客户名"><el-input v-model="form.customer" /></el-form-item>
      <el-form-item label="摘要">
        <el-input v-model="form.summary" type="textarea" :rows="2" placeholder="可空后补" />
      </el-form-item>
      <el-form-item label="状态">
        <el-select v-model="form.status" style="width: 100%">
          <el-option v-for="(label, key) in STATUS_LABELS" :key="key" :label="label" :value="key" />
        </el-select>
      </el-form-item>
      <el-divider content-position="left">发布记录（人工维护，可空后补）</el-divider>
      <el-form-item label="研发确认人"><el-input v-model="form.releaseConfirmBy" /></el-form-item>
      <el-form-item label="测试发布人"><el-input v-model="form.releasePublishBy" /></el-form-item>
      <el-form-item label="固件版本"><el-input v-model="form.releaseFirmware" /></el-form-item>
      <el-form-item label="发布日期">
        <el-date-picker v-model="form.releaseDate" type="date" value-format="YYYY-MM-DD" placeholder="可空" style="width: 100%" clearable />
      </el-form-item>
      <el-divider content-position="left">定制文档关联（可空后补；项目相对路径点按跳浏览页，http(s) 链接开新窗）</el-divider>
      <div v-for="(link, i) in form.docLinks" :key="i" class="doc-row">
        <el-input v-model="link.ref" placeholder="doc/定制/FF.../需求.doc 或 https://…" />
        <el-input v-model="link.note" placeholder="备注（可选）" />
        <el-button size="small" text type="danger" @click="form.docLinks.splice(i, 1)">删除</el-button>
      </div>
      <el-button size="small" text type="primary" @click="form.docLinks.push({ ref: '', note: '' })">+ 加一条文档关联</el-button>
      <template v-if="entry">
        <el-divider content-position="left">平台上传件（文件名 / 大小 / 上传人 / 时间）</el-divider>
        <CustomizationDocsSection :face="{ kind: 'entry', cid: entry.id }" manageable />
      </template>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="save">{{ entry ? '保存' : '创建' }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import type { CustomizationStatus } from '@kb/shared';
import {
  createEntryCustomization, updateEntryCustomization,
  type EntryModelOption, type MyCustomizationView,
} from '../api';
import CustomizationDocsSection from './CustomizationDocsSection.vue';
import { CATEGORY_OPTIONS, STATUS_LABELS } from '../views/ledger-view-model';
import { modelOptionLabel } from '../views/entry-view-model';

const props = defineProps<{ projectId: number; productName: string; models: EntryModelOption[]; entry?: MyCustomizationView | null }>();
const emit = defineEmits<{ saved: [view: MyCustomizationView] }>();
const visible = defineModel<boolean>({ default: false });

const saving = ref(false);
const form = reactive({
  customId: '',
  modelIndex: 0,
  customDate: '',
  summary: '',
  category: '',
  customer: '',
  status: 'in_progress' as CustomizationStatus,
  releaseConfirmBy: '',
  releasePublishBy: '',
  releaseFirmware: '',
  releaseDate: '',
  docLinks: [] as Array<{ ref: string; note: string }>,
});

/** 下拉只列本条目所属项目的登记型号 + 当前值兜底（登记可能已被管理员清掉——兜底 option 保证可提交原值） */
const options = computed<EntryModelOption[]>(() => {
  const own: EntryModelOption[] = props.models.filter((o) => o.projectId === props.projectId);
  if (!props.entry) return own;
  const current = props.entry.models[0];
  if (current && !own.some((o) => o.model === current)) {
    return [...own, { model: current, projectId: props.entry.projectId, projectName: props.entry.projectName }];
  }
  return own;
});

watch(visible, (open) => {
  if (!open) return;
  if (props.entry) {
    const e = props.entry;
    const idx = options.value.findIndex((o) => o.model === e.models[0] && o.projectId === e.projectId);
    Object.assign(form, {
      customId: e.customId,
      modelIndex: idx >= 0 ? idx : Math.max(0, options.value.length - 1),   // 兜底 option 在末位
      customDate: e.customDate,
      summary: e.summary ?? '',
      category: e.category ?? '',
      customer: e.customer ?? '',
      status: e.status,
      releaseConfirmBy: e.releaseConfirmBy ?? '',
      releasePublishBy: e.releasePublishBy ?? '',
      releaseFirmware: e.releaseFirmware ?? '',
      releaseDate: e.releaseDate ?? '',
      docLinks: e.docLinks.map((d) => ({ ref: d.ref, note: d.note ?? '' })),
    });
  } else {
    Object.assign(form, {
      customId: '', modelIndex: 0, customDate: '', summary: '', category: '', customer: '',
      status: 'in_progress', releaseConfirmBy: '', releasePublishBy: '', releaseFirmware: '',
      releaseDate: '', docLinks: [],
    });
  }
});

async function save() {
  if (!form.customId.trim() || options.value.length === 0 || !form.customDate) {
    ElMessage.warning('产品型号、定制号、定制日期三项必填');
    return;
  }
  const opt = options.value[form.modelIndex] ?? options.value[0];
  saving.value = true;
  try {
    const body = {
      customId: form.customId.trim(),
      model: opt.model,
      customDate: form.customDate,
      // 编辑不改 project_id；新建同名多命中时带 projectId 消歧（服务端要求）
      projectId: opt.projectId,
      summary: form.summary || undefined,
      category: form.category || undefined,
      customer: form.customer || undefined,
      status: form.status,
      releaseConfirmBy: form.releaseConfirmBy || undefined,
      releasePublishBy: form.releasePublishBy || undefined,
      releaseFirmware: form.releaseFirmware || undefined,
      releaseDate: form.releaseDate || undefined,
      docLinks: form.docLinks.filter((d) => d.ref.trim()).map((d) => ({ ref: d.ref.trim(), note: d.note.trim() || null })),
    };
    const view = props.entry
      ? await updateEntryCustomization(props.entry.id, body)
      : await createEntryCustomization(body);
    ElMessage.success(props.entry ? '已保存' : '已创建');
    visible.value = false;
    emit('saved', view);
  } catch (e) {
    ElMessage.error(`保存失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.doc-row { display: flex; gap: 8px; margin-bottom: 8px; width: 100%; }
.doc-row .el-input { flex: 1 1 0; min-width: 0; }
</style>
