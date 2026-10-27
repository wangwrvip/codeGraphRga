<template>
  <el-dialog v-model="visible" :title="entry ? '编辑定制条目' : '新建定制条目'" width="640px" :close-on-click-modal="false">
    <el-form :model="form" label-width="96px">
      <el-form-item label="定制号" required>
        <el-input v-model="form.customId" placeholder="例：FF625350002868BB（史前定制可填目录名）" />
      </el-form-item>
      <el-form-item label="型号" required>
        <!-- tweak：选项=该项目已登记型号（管理员在型号配置页维护）；allow-create 兜底存量未登记值（CSV/旧数据） -->
        <el-select v-model="form.models" multiple filterable allow-create default-first-option
          :reserve-keyword="false" placeholder="选择型号（可多个）；可手输未登记值兜底" style="width: 100%">
          <el-option v-for="m in modelOptions" :key="m" :label="m" :value="m" />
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
        <el-input v-model="form.summary" type="textarea" :rows="2" placeholder="需求摘要，可空后补" />
      </el-form-item>
      <el-form-item label="状态">
        <el-select v-model="form.status" style="width: 100%">
          <el-option v-for="(label, key) in STATUS_LABELS" :key="key" :label="label" :value="key" />
        </el-select>
      </el-form-item>

      <el-divider content-position="left">发布记录（人工维护，可空后补）</el-divider>
      <el-form-item label="研发确认人"><el-input v-model="form.releaseConfirmBy" /></el-form-item>
      <el-form-item label="测试发布人"><el-input v-model="form.releasePublishBy" /></el-form-item>
      <el-form-item label="固件版本"><el-input v-model="form.releaseFirmware" placeholder="例：NVR_flash_FF...-22032913.bin" /></el-form-item>
      <el-form-item label="发布日期">
        <el-date-picker v-model="form.releaseDate" type="date" value-format="YYYY-MM-DD" placeholder="可空" style="width: 100%" clearable />
      </el-form-item>

      <el-divider content-position="left">定制文档关联（可空后补；项目相对路径点按跳浏览页，如 doc/定制/FF.../需求.doc；http(s) 链接开新窗）</el-divider>
      <div v-for="(link, i) in form.docLinks" :key="i" class="doc-row">
        <el-input v-model="link.ref" placeholder="doc/定制/FF.../需求.doc 或 https://…" />
        <el-input v-model="link.note" placeholder="备注（可选）" />
        <el-button size="small" text type="danger" @click="form.docLinks.splice(i, 1)">删除</el-button>
      </div>
      <el-button size="small" text type="primary" @click="form.docLinks.push({ ref: '', note: '' })">+ 加一条文档关联</el-button>

      <!-- 平台上传件：与录入页编辑弹窗同款（复用 Task 11 组件）；仅编辑态显示——新建条目尚无 id 无法挂载 -->
      <template v-if="entry">
        <el-divider content-position="left">平台上传件（文件名 / 大小 / 上传人 / 时间）</el-divider>
        <CustomizationDocsSection :face="{ kind: 'ledger', projectId, cid: entry.id }" manageable @changed="emit('changed')" />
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
import { createCustomization, updateCustomization, type CustomizationView } from '../api';
import { CATEGORY_OPTIONS, STATUS_LABELS } from '../views/ledger-view-model';
import CustomizationDocsSection from './CustomizationDocsSection.vue';

const props = defineProps<{ projectId: number; entry?: CustomizationView | null; projectModels?: string[] }>();
const emit = defineEmits<{ saved: [view: CustomizationView]; changed: [] }>();
const visible = defineModel<boolean>({ default: false });

const saving = ref(false);

/** 型号下拉选项：项目登记型号 + 当前条目既有值去重（存量未登记值兜底显示） */
const modelOptions = computed(() => {
  const registered = props.projectModels ?? [];
  const existing = props.entry?.models ?? [];
  return [...new Set([...registered, ...existing])].sort();
});
const form = reactive({
  customId: '',
  models: [] as string[],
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

/** 打开时按 entry 预填（新建则清空） */
watch(visible, (open) => {
  if (!open) return;
  if (props.entry) {
    const e = props.entry;
    Object.assign(form, {
      customId: e.customId,
      models: [...e.models],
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
      customId: '', models: [], customDate: '', summary: '', category: '', customer: '',
      status: 'in_progress', releaseConfirmBy: '', releasePublishBy: '', releaseFirmware: '',
      releaseDate: '', docLinks: [],
    });
  }
});

async function save() {
  // 三元组三项必填（服务端同样强制；这里先挡一道给出即时反馈）
  if (!form.customId.trim() || form.models.length === 0 || !form.customDate) {
    ElMessage.warning('定制号、型号、定制日期三项必填');
    return;
  }
  saving.value = true;
  try {
    const body = {
      customId: form.customId.trim(),
      models: form.models,
      customDate: form.customDate,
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
      ? await updateCustomization(props.projectId, props.entry.id, body)
      : await createCustomization(props.projectId, body);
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
