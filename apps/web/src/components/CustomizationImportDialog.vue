<template>
  <el-dialog v-model="visible" title="CSV 批量导入（只新增，不改动已有条目）" width="720px" :close-on-click-modal="false" @closed="resetIfDone">
    <!-- 第一步：选文件 -->
    <template v-if="step === 'pick'">
      <el-alert type="info" :closable="false" show-icon class="gap"
        title="按「定制号 + 型号 + 定制日期」识别已有条目：已存在的整行跳过（含关联版本列也不追认），绝不改动现有数据。" />
      <div class="pick-row">
        <input type="file" accept=".csv,text/csv" @change="onFilePicked" />
        <el-button text type="primary" @click="downloadTemplate">下载模板</el-button>
      </div>
      <p class="hint">
        列：定制号、型号（分号分隔可多个）、定制日期（YYYY-MM-DD）、类别、客户名、摘要、状态（进行中/已发布/已关闭）、
        研发确认人、测试发布人、固件版本、发布日期、关联版本（分号分隔修订号，可带 r 前缀；建议该列设为文本格式）。
        前三项必填；其余可空，导入后在页面补填。单次最多 500 行。
      </p>
    </template>

    <!-- 第二步：预览 -->
    <template v-else-if="step === 'preview'">
      <el-alert type="success" :closable="false" show-icon class="gap"
        :title="`识别到 ${rows.length} 行数据（编码 ${encoding}）。字段级校验在导入时逐行进行，失败行不会入库。`" />
      <el-table :data="rows.slice(0, 20)" size="small" border max-height="320">
        <el-table-column prop="line" label="行" width="56" />
        <el-table-column prop="customId" label="定制号" min-width="160" show-overflow-tooltip />
        <el-table-column label="型号" min-width="110">
          <template #default="{ row }">{{ row.models.join(' / ') }}</template>
        </el-table-column>
        <el-table-column prop="customDate" label="定制日期" width="104" />
        <el-table-column prop="status" label="状态" width="72" />
        <el-table-column label="关联版本" min-width="90">
          <template #default="{ row }">{{ row.revisions.join(';') || '—' }}</template>
        </el-table-column>
      </el-table>
      <p v-if="rows.length > 20" class="hint">仅预览前 20 行，共 {{ rows.length }} 行。</p>
    </template>

    <!-- 第三步：逐行结果 -->
    <template v-else>
      <div class="result-summary">
        <span class="ok">新建 {{ outcome!.inserted.length }}</span>
        <span class="skip">跳过 {{ outcome!.skipped.length }}</span>
        <span class="bad">失败 {{ outcome!.failed.length }}</span>
        <span class="warn">警告 {{ outcome!.warnings.length }}</span>
      </div>
      <el-alert v-if="outcome!.warnings.length" type="warning" :closable="false" class="gap"
        :title="`警告：${outcome!.warnings[0].reason}${outcome!.warnings.length > 1 ? `（等 ${outcome!.warnings.length} 条）` : ''}`" />
      <div class="result-blocks">
        <div v-if="outcome!.inserted.length">
          <h4>新建（{{ outcome!.inserted.length }}）</h4>
          <el-tag v-for="e in outcome!.inserted" :key="e" size="small" class="tag">{{ e }}</el-tag>
        </div>
        <div v-if="outcome!.skipped.length">
          <h4>跳过（{{ outcome!.skipped.length }}）</h4>
          <div v-for="s in outcome!.skipped" :key="s.entry + s.reason" class="line skip">{{ s.entry }} — {{ s.reason === 'exists' ? '已存在' : '文件内重复' }}</div>
        </div>
        <div v-if="outcome!.failed.length">
          <h4>失败（{{ outcome!.failed.length }}）</h4>
          <div v-for="f in outcome!.failed" :key="f.line" class="line bad">第 {{ f.line }} 行{{ f.customId ? `（${f.customId}）` : '' }} — {{ f.reason }}</div>
        </div>
        <div v-if="outcome!.warnings.length">
          <h4>警告（{{ outcome!.warnings.length }}）</h4>
          <div v-for="w in outcome!.warnings" :key="w.entry + w.reason" class="line warn">{{ w.entry }} — {{ w.reason }}</div>
        </div>
      </div>
    </template>

    <!-- footer 必须是 el-dialog 直接子节点：按步骤条件渲染按钮 -->
    <template #footer>
      <template v-if="step === 'preview'">
        <el-button @click="step = 'pick'">重选文件</el-button>
        <el-button type="primary" :loading="importing" @click="doImport">确认导入</el-button>
      </template>
      <template v-else-if="step === 'result'">
        <el-button @click="restart">再导一份</el-button>
        <el-button type="primary" @click="done">刷新台账</el-button>
      </template>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { ElMessage } from 'element-plus';
import { importCustomizations, type CustomizationImportOutcome, type CustomizationImportRow } from '../api';
import { TEMPLATE_CSV, decodeCsvText, gridToRows, parseCsv } from '../views/ledger-csv';

const props = defineProps<{ projectId: number }>();
const emit = defineEmits<{ imported: [] }>();
const visible = defineModel<boolean>({ default: false });

const step = ref<'pick' | 'preview' | 'result'>('pick');
const rows = ref<CustomizationImportRow[]>([]);
const encoding = ref<'utf-8' | 'gbk'>('utf-8');
const importing = ref(false);
const outcome = ref<CustomizationImportOutcome | null>(null);

function onFilePicked(e: Event): void {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const reader = new FileReader();
  // readAsArrayBuffer + TextDecoder(fatal)：readAsText 默认对 GBK 静默替换 U+FFFD 不报错
  reader.onload = () => {
    try {
      const decoded = decodeCsvText(reader.result as ArrayBuffer);
      const grid = parseCsv(decoded.text);
      const mapped = gridToRows(grid);
      if (mapped.length === 0) {
        ElMessage.warning('文件里没有数据行');
        return;
      }
      if (mapped.length > 500) {
        ElMessage.warning(`共 ${mapped.length} 行，超过单次 500 行上限，请拆分文件`);
        return;
      }
      rows.value = mapped;
      encoding.value = decoded.encoding;
      step.value = 'preview';
    } catch (err) {
      ElMessage.error((err as Error).message || '文件解析失败');
    }
  };
  reader.onerror = () => ElMessage.error('文件读取失败');
  reader.readAsArrayBuffer(file);
  (e.target as HTMLInputElement).value = '';
}

function downloadTemplate(): void {
  const blob = new Blob([TEMPLATE_CSV], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = '定制台账模板.csv';
  a.click();
  URL.revokeObjectURL(url);
}

async function doImport(): Promise<void> {
  importing.value = true;
  try {
    outcome.value = await importCustomizations(props.projectId, rows.value);
    step.value = 'result';
  } catch (e) {
    ElMessage.error(`导入失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  } finally {
    importing.value = false;
  }
}

function restart(): void {
  step.value = 'pick';
  rows.value = [];
  outcome.value = null;
}

function done(): void {
  visible.value = false;
  emit('imported');
}

function resetIfDone(): void {
  if (!visible.value) {
    step.value = 'pick';
    rows.value = [];
    outcome.value = null;
  }
}
</script>

<style scoped>
.gap { margin-bottom: 12px; }
.pick-row { display: flex; align-items: center; gap: 12px; margin: 12px 0 8px; }
.hint { color: var(--kb-text-tertiary); font-size: 12px; line-height: 1.8; margin: 8px 0 0; }
.result-summary { display: flex; gap: 16px; font-size: 14px; margin-bottom: 12px; }
.result-summary .ok { color: var(--kb-success-text, #1a7f37); }
.result-summary .skip { color: var(--kb-text-secondary, #4b5563); }
.result-summary .bad { color: var(--kb-danger-text, #cf222e); }
.result-summary .warn { color: #9a6700; }
.result-blocks h4 { margin: 10px 0 6px; font-size: 13px; }
.result-blocks .line { font-size: 12.5px; margin-bottom: 3px; word-break: break-all; }
.result-blocks .tag { margin: 0 4px 4px 0; max-width: 100%; }
</style>
