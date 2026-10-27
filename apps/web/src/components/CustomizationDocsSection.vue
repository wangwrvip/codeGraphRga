<template>
  <div class="cds">
    <div class="cds-head">
      <span class="cds-title">平台上传件<span v-if="docs.length" class="cds-n">{{ docs.length }} 个</span></span>
      <span v-if="manageable">
        <input ref="fileInputRef" type="file" :accept="DOC_ACCEPT" hidden @change="onFile" />
        <el-button size="small" type="primary" plain :loading="uploading" @click="fileInputRef?.click()">上传文件</el-button>
      </span>
    </div>
    <p v-if="loading" class="cds-hint">加载中…</p>
    <ul v-else-if="docs.length" class="cds-list">
      <li v-for="d in docs" :key="d.id">
        <span class="cds-name" :title="d.filename">{{ d.filename }}</span>
        <span class="cds-meta">{{ formatBytes(d.sizeBytes) }}<template v-if="d.uploadedByName"> · {{ d.uploadedByName }}</template> · {{ shortTime(d.createdAt) }}</span>
        <span class="cds-ops">
          <el-button link type="primary" size="small" @click="download(d)">下载</el-button>
          <el-button v-if="manageable" link type="danger" size="small" @click="remove(d)">删除</el-button>
        </span>
      </li>
    </ul>
    <p v-else class="cds-hint">暂无平台上传件{{ manageable ? '；点「上传文件」上传（单文件 ≤50MB，办公文档与常用归档格式，每条目至多 20 个）' : '' }}。</p>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  deleteCustomizationDoc, fetchCustomizationDocBlob, fetchCustomizationDocs, uploadCustomizationDoc,
  type CustomizationDocView, type DocFace,
} from '../api';
import { DOC_ACCEPT, formatBytes, saveBlob } from '../views/doc-file';

/** 上传件列表（文件名/大小/上传人/时间）+ 可管理时的上传/删除；三消费方共用。
 *  @changed 在上传/删除成功后触发——父层刷新条目列表（磁贴 docFiles 计数）。 */
const props = defineProps<{ face: DocFace; manageable?: boolean }>();
const emit = defineEmits<{ changed: [] }>();

const docs = ref<CustomizationDocView[]>([]);
const loading = ref(false);
const uploading = ref(false);
const fileInputRef = ref<HTMLInputElement | null>(null);

async function load(): Promise<void> {
  loading.value = true;
  try {
    docs.value = await fetchCustomizationDocs(props.face);
  } catch (e) {
    ElMessage.error(`上传件加载失败：${errMsg(e)}`);
  } finally {
    loading.value = false;
  }
}

async function onFile(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';   // 清值允许连续选同一文件
  if (!file) return;
  uploading.value = true;
  try {
    await uploadCustomizationDoc(props.face, file);
    ElMessage.success(`已上传 ${file.name}`);
    await load();
    emit('changed');
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    uploading.value = false;
  }
}

async function download(d: CustomizationDocView): Promise<void> {
  try {
    saveBlob(await fetchCustomizationDocBlob(props.face, d.id), d.filename);
  } catch (e) {
    // responseType:'blob' 时错误响应体也是未解析的 Blob——读出中文 message 再展示（410 文案直达用户）
    ElMessage.error(`下载失败：${await blobErrMsg(e)}`);
  }
}

async function remove(d: CustomizationDocView): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除上传件「${d.filename}」（${formatBytes(d.sizeBytes)}）？`, '删除上传件',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' });
  } catch {
    return;
  }
  try {
    await deleteCustomizationDoc(props.face, d.id);
    ElMessage.success('已删除');
    await load();
    emit('changed');
  } catch (e) {
    ElMessage.error(`删除失败：${errMsg(e)}`);
  }
}

function shortTime(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

function errMsg(e: unknown): string {
  return (e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误';
}

async function blobErrMsg(e: unknown): Promise<string> {
  const data = (e as { response?: { data?: unknown } }).response?.data;
  if (data instanceof Blob) {
    try {
      return JSON.parse(await data.text()).message ?? '未知错误';
    } catch {
      return '未知错误';
    }
  }
  return (data as { message?: string } | undefined)?.message ?? '未知错误';
}

onMounted(() => void load());
</script>

<style scoped>
.cds-head { display: flex; align-items: center; gap: 8px; }
.cds-title { font-size: 12.5px; font-weight: 600; }
.cds-n { font-weight: 400; color: var(--kb-text-tertiary, #909399); margin-left: 4px; }
.cds-list { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.cds-list li { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; font-size: 12px; }
.cds-name { word-break: break-all; max-width: 46%; }
.cds-meta { color: var(--kb-text-tertiary, #909399); flex: 1 1 0; min-width: 0; }
.cds-ops { margin-left: auto; display: flex; }
.cds-hint { font-size: 12px; color: var(--kb-text-tertiary, #909399); margin: 6px 0 0; line-height: 1.7; }
</style>
