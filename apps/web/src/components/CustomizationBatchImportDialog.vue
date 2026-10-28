<template>
  <el-dialog v-model="visible" title="文件夹批量导入（建档 + 挂文档）" width="820px" :close-on-click-modal="false" @closed="reset">
    <template v-if="step === 'pick'">
      <el-alert type="info" :closable="false" show-icon class="gap"
        title="选择一个本地文件夹：根目录放 backlog.csv 先建档，其余文件按「定制号 / 型号 / 定制日期 /」三级目录自动挂到对应条目。已存在的条目整行跳过、同名文件跳过，绝不覆盖。" />
      <div class="pick-row">
        <input ref="dirInput" type="file" webkitdirectory multiple hidden @change="onFolderPicked" />
        <el-button type="primary" @click="dirInput?.click()">选择文件夹</el-button>
        <el-button text type="primary" @click="downloadTemplate">下载模板</el-button>
      </div>
      <p v-if="pickedCount" class="hint">已选 {{ pickedCount }} 个文件，提交中…</p>
      <p class="hint">
        目录结构示例：<code>你选的文件夹/FF001/M1/20260703/需求.docx</code>；日期写 <code>20260703</code> 或
        <code>2026-07-03</code> 都认，子目录会被递归收集。单次最多 500 个文件（含 backlog.csv），超出请分批。
        单个文件仍受 50MB 与类型白名单限制，每条目最多 20 个上传件。
      </p>
    </template>

    <template v-else-if="step === 'result' && outcome">
      <!-- 建档结果 -->
      <h4 class="sec">建档：{{ createSummary }}</h4>
      <div class="result-summary">
        <span class="ok">新建 {{ outcome.create?.inserted.length ?? 0 }}</span>
        <span class="skip">跳过 {{ outcome.create?.skipped.length ?? 0 }}</span>
        <span class="bad">失败 {{ outcome.create?.failed.length ?? 0 }}</span>
        <span class="warn">警告 {{ outcome.create?.warnings.length ?? 0 }}</span>
      </div>
      <div v-if="outcome.create?.failed.length" class="block bad">
        <div v-for="f in outcome.create.failed" :key="f.line" class="line">
          第 {{ f.line }} 行{{ f.customId ? `（${f.customId}）` : '' }} — {{ f.reason }}
        </div>
      </div>

      <!-- 文件结果 -->
      <h4 class="sec">挂文档：共 {{ outcome.files.total }} 个文件</h4>
      <div class="result-summary">
        <span class="ok">成功 {{ outcome.files.succeeded.length }}</span>
        <span class="skip">跳过 {{ outcome.files.skipped.length }}</span>
        <span class="bad">失败 {{ outcome.files.failed.length }}</span>
      </div>
      <el-table v-if="problemFiles.length" :data="problemFiles" size="small" border max-height="320" class="gap">
        <el-table-column prop="path" label="文件路径" min-width="240" show-overflow-tooltip />
        <el-table-column label="结果" width="72">
          <template #default="{ row }">
            <el-tag :type="row.kind === 'failed' ? 'danger' : 'info'" size="small">{{ row.kind === 'failed' ? '失败' : '跳过' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="reason" label="原因" min-width="220" show-overflow-tooltip />
      </el-table>
      <p v-if="!problemFiles.length" class="hint">全部文件均已成功挂载。</p>
    </template>

    <!-- footer 必须是 el-dialog 直接子节点（vite 编译约束） -->
    <template #footer>
      <template v-if="step === 'result'">
        <el-button @click="reset">再导一批</el-button>
        <el-button type="primary" @click="done">刷新台账</el-button>
      </template>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { DOC_BATCH_MAX_FILES, DOC_BATCH_CSV_NAME, CSV_HEADERS, type BatchImportOutcome } from '@kb/shared';
import { importCustomizationFolder } from '../api';
import { buildTemplateZip } from '../views/batch-template';

const props = defineProps<{ projectId: number }>();
const emit = defineEmits<{ imported: [] }>();
const visible = defineModel<boolean>({ default: false });

const step = ref<'pick' | 'result'>('pick');
const picking = ref(false);
const pickedCount = ref(0);
const outcome = ref<BatchImportOutcome | null>(null);
const dirInput = ref<HTMLInputElement | null>(null);

const createSummary = computed(() => {
  const c = outcome.value?.create;
  return c ? `共 ${c.total} 行` : '未提交 CSV';
});

/** 问题文件（失败 + 跳过）合并成一张表，成功的只在计数里体现 */
const problemFiles = computed(() => {
  const f = outcome.value?.files;
  if (!f) return [] as Array<{ path: string; reason: string; kind: 'failed' | 'skipped' }>;
  return [
    ...f.failed.map((x) => ({ path: x.path, reason: x.reason ?? '未知原因', kind: 'failed' as const })),
    ...f.skipped.map((x) => ({ path: x.path, reason: x.reason ?? '同名文件已存在', kind: 'skipped' as const })),
  ];
});

async function onFolderPicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';                       // 允许重复选同一文件夹
  if (files.length === 0) return;
  if (picking.value) return;
  // 前端口径：总量闸在服务端是权威，这里先给一次即时反馈（体验，不替代服务端判定）
  if (files.length > DOC_BATCH_MAX_FILES) {
    ElMessage.warning(`共 ${files.length} 个文件，超过单次 ${DOC_BATCH_MAX_FILES} 个上限，请分批导入`);
    return;
  }
  const hasCsv = files.some((f) => {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    const segs = rel.replace(/\\/g, '/').split('/');
    return segs.length === 2 && segs[1].toLowerCase() === DOC_BATCH_CSV_NAME;
  });
  if (!hasCsv) {
    ElMessage.warning(`未找到根目录 ${DOC_BATCH_CSV_NAME}，请把它放在所选文件夹的第一层`);
    return;
  }

  picking.value = true;
  pickedCount.value = files.length;
  try {
    outcome.value = await importCustomizationFolder(props.projectId, files);
    step.value = 'result';
    emit('imported');
  } catch (err) {
    const msg = (err as { response?: { data?: { message?: string | string[] } } }).response?.data?.message;
    ElMessage.error(typeof msg === 'string' ? msg : Array.isArray(msg) ? msg.join('；') : '导入失败');
  } finally {
    picking.value = false;
    pickedCount.value = 0;
  }
}

function downloadTemplate(): void {
  const url = URL.createObjectURL(buildTemplateZip(CSV_HEADERS));
  const a = document.createElement('a');
  a.href = url;
  a.download = '定制台账文件夹导入模板.zip';
  a.click();
  URL.revokeObjectURL(url);
}

function reset(): void {
  step.value = 'pick';
  outcome.value = null;
}

function done(): void {
  emit('imported');
  visible.value = false;
}
</script>

<style scoped>
.gap { margin-bottom: 12px; }
.pick-row { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; }
.hint { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.7; }
.hint code { background: var(--el-fill-color-light); padding: 1px 4px; border-radius: 3px; }
.sec { margin: 14px 0 8px; font-size: 13px; }
.result-summary { display: flex; gap: 14px; font-size: 13px; margin-bottom: 8px; }
.result-summary .ok { color: var(--el-color-success); }
.result-summary .skip { color: var(--el-text-color-secondary); }
.result-summary .bad { color: var(--el-color-danger); }
.result-summary .warn { color: var(--el-color-warning); }
.block.bad { max-height: 160px; overflow-y: auto; }
.line { font-size: 12px; color: var(--el-color-danger); line-height: 1.8; }
</style>
