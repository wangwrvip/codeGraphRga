<template>
  <el-dialog v-model="visible" title="文件夹批量导入（建档 + 挂文档）" width="900px" :close-on-click-modal="false" @closed="reset">
    <!-- ── 第一步：选文件夹 ── -->
    <template v-if="step === 'pick'">
      <el-alert type="info" :closable="false" show-icon class="gap"
        title="选择一个本地文件夹：根目录放 backlog.csv 先建档，其余文件按「定制号 / 型号 / 定制日期 /」三级目录自动挂到对应条目。已存在的条目整行跳过、同名文件跳过，绝不覆盖。" />
      <div class="pick-row">
        <input ref="dirInput" type="file" webkitdirectory multiple hidden @change="onFolderPicked" />
        <el-button type="primary" :disabled="picking" @click="dirInput?.click()">选择文件夹</el-button>
        <el-button text type="primary" :disabled="picking" @click="downloadTemplate">下载模板</el-button>
      </div>
      <p class="hint">
        目录结构示例：<code>你选的文件夹/FF001/M1/20260703/需求.docx</code>；日期写 <code>20260703</code> 或
        <code>2026-07-03</code> 都认，子目录会被递归收集。单次最多 500 个文件（含 backlog.csv）。
        单个文件仍受 50MB 与类型白名单限制，每条目最多 20 个上传件。
      </p>
      <p class="hint">选完后会先列出待传清单供你核对，确认无误再提交。大文件夹会自动拆成多批提交，无需手动分批。</p>
    </template>

    <!-- ── 第二步：待传清单（提交前核对）── -->
    <template v-else-if="step === 'review' && plan">
      <el-alert v-if="plan.problemCount" type="warning" :closable="false" show-icon class="gap"
        :title="`有 ${plan.problemCount} 个文件归属不到条目（下方标红），提交后这些文件会失败；建议先调整目录再提交。`" />
      <div class="plan-summary">
        共 <b>{{ plan.totalFiles }}</b> 个文件 / <b>{{ humanBytes(plan.totalBytes) }}</b>
        · 将分 <b>{{ plan.batches.length }}</b> 批提交
      </div>
      <el-table :data="plan.rows" size="small" border max-height="360" class="gap">
        <el-table-column prop="path" label="文件路径" min-width="260" show-overflow-tooltip />
        <el-table-column label="归属条目" min-width="220" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.entryLabel" class="mono">{{ row.entryLabel }}</span>
            <el-tag v-else type="danger" size="small">归属不到</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="大小" width="92" align="right">
          <template #default="{ row }">{{ humanBytes(row.size) }}</template>
        </el-table-column>
        <el-table-column label="批次" width="66" align="center">
          <template #default="{ row }">{{ row.batchIndex + 1 }}</template>
        </el-table-column>
        <el-table-column label="问题" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.problem" class="text-bad">{{ row.problem }}</span>
            <span v-else class="text-ok">—</span>
          </template>
        </el-table-column>
      </el-table>
    </template>

    <!-- ── 第三步：上传进度 ── -->
    <template v-else-if="step === 'uploading'">
      <div class="prog-head">
        <span>正在上传第 <b>{{ progress.batch }}</b> / <b>{{ progress.batches }}</b> 批</span>
        <span class="prog-pct">{{ Math.floor(progress.percent * 100) }}%</span>
      </div>
      <el-progress :percentage="Math.floor(progress.percent * 100)" :stroke-width="14" :show-text="false" />
      <p class="hint">
        {{ progress.phase === 'uploading' ? '正在传输文件…' : '文件已送达，服务器正在建档与挂载，请稍候…' }}
        <template v-if="progress.filesDone !== null">（已完成 {{ progress.filesDone }} / {{ progress.filesTotal }} 个文件）</template>
      </p>
      <el-alert type="info" :closable="false" show-icon
        title="请勿关闭窗口或刷新页面，否则本次导入会被中断。" />
    </template>

    <!-- ── 第四步：结果（就地填充清单表）── -->
    <template v-else-if="step === 'result' && plan && outcome">
      <h4 class="sec">建档：{{ createSummary }}</h4>
      <div class="result-summary">
        <span class="ok">新建 {{ outcome.create?.inserted.length ?? 0 }}</span>
        <span class="skip">跳过 {{ outcome.create?.skipped.length ?? 0 }}</span>
        <span class="bad">失败 {{ outcome.create?.failed.length ?? 0 }}</span>
        <span class="warn">警告 {{ outcome.create?.warnings.length ?? 0 }}</span>
      </div>
      <div v-if="outcome.create?.failed.length" class="block bad gap">
        <div v-for="f in outcome.create.failed" :key="f.line" class="line">
          第 {{ f.line }} 行{{ f.customId ? `（${f.customId}）` : '' }} — {{ f.reason }}
        </div>
      </div>

      <h4 class="sec">挂文档：共 {{ outcome.files.total }} 个文件</h4>
      <div class="result-summary">
        <span class="ok">成功 {{ outcome.files.succeeded.length }}</span>
        <span class="skip">跳过 {{ outcome.files.skipped.length }}</span>
        <span class="bad">失败 {{ outcome.files.failed.length }}</span>
      </div>
      <el-table :data="resultRows" size="small" border max-height="360" class="gap">
        <el-table-column prop="path" label="文件路径" min-width="260" show-overflow-tooltip />
        <el-table-column label="归属条目" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.entry" class="mono">{{ row.entry }}</span>
            <span v-else class="text-muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="结果" width="80" align="center">
          <template #default="{ row }">
            <el-tag :type="row.kind === 'ok' ? 'success' : row.kind === 'skip' ? 'info' : 'danger'" size="small">
              {{ row.kind === 'ok' ? '成功' : row.kind === 'skip' ? '跳过' : '失败' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="原因" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.reason" :class="row.kind === 'fail' ? 'text-bad' : 'text-muted'">{{ row.reason }}</span>
            <span v-else class="text-ok">—</span>
          </template>
        </el-table-column>
      </el-table>
    </template>

    <!-- footer 必须是 el-dialog 直接子节点（vite 编译约束） -->
    <template #footer>
      <template v-if="step === 'review'">
        <el-button :disabled="submitting" @click="reset">重选文件夹</el-button>
        <el-button type="primary" :disabled="submitting" @click="doSubmit">确认提交</el-button>
      </template>
      <template v-else-if="step === 'result'">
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
import { fetchDocAccept, importCustomizationFolder } from '../api';
import { buildTemplateZip } from '../views/batch-template';
import { humanBytes, isBacklogCsv, mergeOutcomes, planBatches, relativePathOf, type BatchPlan } from '../views/batch-import';

const props = defineProps<{ projectId: number }>();
const emit = defineEmits<{ imported: [] }>();
const visible = defineModel<boolean>({ default: false });

const step = ref<'pick' | 'review' | 'uploading' | 'result'>('pick');
/** 选中的原始文件（重选时整体替换） */
const picked = ref<File[]>([]);
const plan = ref<BatchPlan | null>(null);
const picking = ref(false);
const submitting = ref(false);
const outcome = ref<BatchImportOutcome | null>(null);
const dirInput = ref<HTMLInputElement | null>(null);
/** 运行时后缀白名单（KB_DOC_EXT_WHITELIST 可配，服务端下发；未配置回退编译期默认） */
const exts = ref<readonly string[]>([]);

/** 上传进度：bytes 维度做整体百分比，另报当前批序号 */
const progress = ref({ batch: 0, batches: 0, percent: 0, phase: 'uploading' as 'uploading' | 'processing', filesDone: null as number | null, filesTotal: 0 });

const createSummary = computed(() => {
  const c = outcome.value?.create;
  return c ? `共 ${c.total} 行` : '未提交 CSV';
});

/** 结果表：以待传清单为底（本地已知全部文件），按 path 匹配后端结果就地填充；
 *  本地已剔除的（白名单外后缀，batchIndex=-1）直接标失败——它们没发给后端。 */
const resultRows = computed(() => {
  const f = outcome.value?.files;
  if (!f || !plan.value) return [] as Array<{ path: string; entry: string | null; kind: 'ok' | 'skip' | 'fail'; reason?: string }>;
  const byPath = new Map<string, { kind: 'ok' | 'skip' | 'fail'; entry: string | null; reason?: string }>();
  for (const x of f.succeeded) byPath.set(x.path, { kind: 'ok', entry: x.entry });
  for (const x of f.skipped) byPath.set(x.path, { kind: 'skip', entry: x.entry, reason: x.reason ?? '同名文件已存在' });
  for (const x of f.failed) byPath.set(x.path, { kind: 'fail', entry: x.entry, reason: x.reason ?? '未知原因' });
  return plan.value.rows
    .filter((r) => !isBacklogCsv(r.file))   // CSV 行走建档汇总，不进文件结果表
    .map((r) => byPath.get(r.path)
      ?? { path: r.path, entry: r.entryLabel, kind: 'fail' as const, reason: r.problem ?? '未提交' });
});

async function onFolderPicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';                       // 允许重复选同一文件夹
  if (files.length === 0) return;

  // 前端口径的即时反馈（服务端仍是权威判定）
  if (files.length > DOC_BATCH_MAX_FILES) {
    ElMessage.warning(`共 ${files.length} 个文件，超过单次 ${DOC_BATCH_MAX_FILES} 个上限，请分批导入`);
    return;
  }
  if (!files.some(isBacklogCsv)) {
    ElMessage.warning(`未找到根目录 ${DOC_BATCH_CSV_NAME}，请把它放在所选文件夹的第一层`);
    return;
  }

  picked.value = files;
  // 包根 filetypes.txt：逗号/换行分隔的追加后缀——与默认白名单合并后做预检（服务端同源逻辑）
  let whitelist = exts.value.length ? [...exts.value] : undefined;
  const ft = files.find((f) => {
    const segs = relativePathOf(f).replaceAll('\\', '/').split('/').filter(Boolean);
    return segs.length <= 2 && segs[segs.length - 1].toLowerCase() === 'filetypes.txt';
  });
  if (ft) {
    // UTF-16 兼容（Windows 记事本/PowerShell 默认可能是 UTF-16）：检测 BOM 用对应解码
    const buf = await ft.arrayBuffer();
    const u8 = new Uint8Array(buf);
    let text: string;
    if (u8[0] === 0xff && u8[1] === 0xfe) text = new TextDecoder('utf-16le').decode(buf.slice(2));
    else if (u8[0] === 0xfe && u8[1] === 0xff) text = new TextDecoder('utf-16be').decode(buf.slice(2));
    else text = new TextDecoder('utf-8').decode(buf);
    const extra = text.replaceAll('\x00', '').split(/[\n,，]/).map((t) => t.trim()).filter((t) => t && !t.startsWith('#')).map((t) => t.toLowerCase().replace(/^\./, ''));
    if (extra.length > 0) {
      const base = whitelist ?? [];
      whitelist = [...new Set([...base, ...extra])];
      ElMessage.info(`filetypes.txt 追加后缀：${extra.join(', ')}`);
    }
  }
  plan.value = planBatches(files, undefined, whitelist);
  step.value = 'review';                  // 先核对清单，不直接上传
}

/** 分批提交：逐批调用接口，合并结果。任一批失败即中止并保留已完成部分的提示。 */
async function doSubmit(): Promise<void> {
  if (!plan.value || submitting.value) return;
  const batches = plan.value.batches;
  const totalBytes = plan.value.totalBytes || 1;

  submitting.value = true;
  step.value = 'uploading';
  progress.value = { batch: 1, batches: batches.length, percent: 0, phase: 'uploading', filesDone: 0, filesTotal: plan.value.totalFiles };

  const outcomes: BatchImportOutcome[] = [];
  let bytesDone = 0;
  // 每批的发送列表都包含 backlog.csv（2026-10-29 实测缺陷修正：后端对**每一批**都强制校验
  // 「本批内须有 backlog.csv」，只给第 1 批带会让后续批次全部 400「未找到根目录 backlog.csv」。
  // CSV 每批重传是幂等的——三元组已存在全部整行跳过；建档报告只取首批，见 mergeOutcomes）
  const csv = picked.value.find(isBacklogCsv);
  // filetypes.txt 也要随批发送（服务端从提交内容里解析追加后缀——前端 planBatches 把它过滤出
  // 挂载批次是正确行为【不是文档】，但服务端 controller 靠 multipart 里收到它才能解析 extraExts。
  // 与 backlog.csv 同款：每批都带，幂等无害）
  const ftFile = picked.value.find((f) => {
    const segs = relativePathOf(f).replaceAll('\\', '/').split('/').filter(Boolean);
    return segs.length <= 2 && segs[segs.length - 1].toLowerCase() === 'filetypes.txt';
  });
  const withMeta = (list: File[]): File[] => {
    let out = list;
    if (csv && !out.includes(csv)) out = [csv, ...out];
    if (ftFile && !out.includes(ftFile)) out = [ftFile, ...out];
    return out;
  };
  const sendLists = batches.map((b, i) => (i > 0 ? withMeta(b) : withMeta(b)));
  const batchBytes = sendLists.map((b) => b.reduce((n, f) => n + f.size, 0));
  const filesPerBatch = batches.map((b) => b.length);
  let filesDone = 0;

  try {
    for (let i = 0; i < sendLists.length; i++) {
      const batch = sendLists[i];
      progress.value = { ...progress.value, batch: i + 1, phase: 'uploading', percent: bytesDone / totalBytes, filesDone };

      const result = await importCustomizationFolder(props.projectId, batch, (loaded, total) => {
        // 批内百分比：浏览器未给 total 时退化为不确定态（保持上一帧）
        const inBatch = total > 0 ? Math.min(loaded / total, 1) : 0;
        progress.value = {
          ...progress.value,
          percent: Math.min((bytesDone + batchBytes[i] * inBatch) / totalBytes, 1),
          phase: inBatch >= 1 ? 'processing' : 'uploading',
        };
      });

      outcomes.push(result);
      bytesDone += batchBytes[i];
      filesDone += filesPerBatch[i];
      progress.value = { ...progress.value, percent: Math.min(bytesDone / totalBytes, 1), filesDone };
    }

    outcome.value = mergeOutcomes(outcomes);
    step.value = 'result';
    emit('imported');
  } catch (err) {
    const msg = (err as { response?: { data?: { message?: string | string[] } } }).response?.data?.message;
    const doneNote = outcomes.length > 0 ? `已完成 ${outcomes.length}/${batches.length} 批（这部分的文件已落库）。` : '';
    ElMessage.error(`${doneNote}${typeof msg === 'string' ? msg : Array.isArray(msg) ? msg.join('；') : '导入失败'}`);
    if (outcomes.length > 0) {
      // 部分成功：把已完成批次的结果展示出来，避免用户重复提交已完成部分
      outcome.value = mergeOutcomes(outcomes);
      step.value = 'result';
      emit('imported');
    } else {
      step.value = 'review';
    }
  } finally {
    submitting.value = false;
  }
}

// 弹窗打开即拉一次（失败静默回退默认，上传时服务端仍是权威判定）
void fetchDocAccept().then((r) => { exts.value = r.exts; }).catch(() => {});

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
  picked.value = [];
  plan.value = null;
  outcome.value = null;
}

function done(): void {
  emit('imported');
  visible.value = false;
}

// 供模板内使用
void relativePathOf;
</script>

<style scoped>
.gap { margin-bottom: 12px; }
.pick-row { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; }
.hint { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.7; }
.hint code { background: var(--el-fill-color-light); padding: 1px 4px; border-radius: 3px; }
.plan-summary { font-size: 13px; margin-bottom: 10px; }
.sec { margin: 14px 0 8px; font-size: 13px; }
.result-summary { display: flex; gap: 14px; font-size: 13px; margin-bottom: 8px; }
.result-summary .ok { color: var(--el-color-success); }
.result-summary .skip { color: var(--el-text-color-secondary); }
.result-summary .bad { color: var(--el-color-danger); }
.result-summary .warn { color: var(--el-color-warning); }
.block.bad { max-height: 160px; overflow-y: auto; }
.line { font-size: 12px; color: var(--el-color-danger); line-height: 1.8; }
.prog-head { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 10px; }
.prog-pct { color: var(--el-color-primary); font-weight: 600; }
.mono { font-family: var(--el-font-family-mono, monospace); font-size: 12px; }
.text-bad { color: var(--el-color-danger); }
.text-ok { color: var(--el-text-color-secondary); }
.text-muted { color: var(--el-text-color-secondary); }
</style>
