<template>
  <div class="clv kb-page">
    <ProjectNotFound v-if="notFound" />
    <template v-else>
      <PageHeader :title="`定制台账${project ? ` · ${project.name}` : ''}`">
        <template #actions>
          <el-tag v-if="project" type="info">{{ project.productSlug }} / {{ project.slug }}</el-tag>
          <router-link v-if="project" :to="`/projects/${project.id}`" class="back">← 项目详情</router-link>
        </template>
      </PageHeader>

      <!-- 汇总磁贴：四状态计数 + 两条关联线缺口 -->
      <div class="tiles">
        <div class="kb-card tile"><span class="t-label">条目总数</span><span class="t-value">{{ stats.total }}</span></div>
        <div class="kb-card tile"><span class="t-label">进行中</span><span class="t-value">{{ stats.inProgress }}</span></div>
        <div class="kb-card tile ok"><span class="t-label">已发布</span><span class="t-value">{{ stats.released }}</span></div>
        <div class="kb-card tile dim"><span class="t-label">已关闭</span><span class="t-value">{{ stats.closed }}</span></div>
      </div>
      <p class="tile-note">无文档关联 {{ stats.noDocs }} 条 · 无代码关联 {{ stats.noRevisions }} 条</p>

      <div class="kb-card">
        <div class="toolbar">
          <el-input v-model="query" clearable placeholder="按定制号、型号、客户名或摘要筛选" class="search" />
          <div class="chips">
            <button v-for="c in statusChips" :key="c.key" class="chip" :class="{ on: statusFilter === c.key }"
              @click="statusFilter = c.key">{{ c.label }} {{ c.n }}</button>
          </div>
          <div v-if="canManage" class="acts">
            <el-button type="primary" size="small" @click="openCreate">新建</el-button>
            <el-button size="small" @click="importVisible = true">CSV 导入</el-button>
          </div>
        </div>

        <div class="split">
          <el-table ref="tableRef" :data="filtered" size="default" highlight-current-row class="ledger"
            @current-change="(row: CustomizationView | null) => (selected = row)">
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
            <el-table-column label="文档" width="76">
              <template #default="{ row }">{{ row.docLinks.length ? `${row.docLinks.length} 个` : '—' }}</template>
            </el-table-column>
            <el-table-column label="代码关联" width="92">
              <template #default="{ row }">{{ row.revisions.length ? `${row.revisions.length} 个修订` : '—' }}</template>
            </el-table-column>
            <el-table-column v-if="canManage" label="操作" width="116">
              <template #default="{ row }">
                <el-button link type="primary" size="small" @click.stop="openEdit(row)">编辑</el-button>
                <el-button link type="danger" size="small" @click.stop="removeEntry(row)">删除</el-button>
              </template>
            </el-table-column>
            <template #empty>暂无定制条目{{ canManage ? '，点右上「新建」或「CSV 导入」开始建档' : '' }}</template>
          </el-table>

          <!-- 右侧详情卡：三条关联线（对齐 ledger-web-demo 的形态） -->
          <aside v-if="selected" class="detail kb-card">
            <div class="d-head">
              <span class="d-id mono">{{ selected.customId }}</span>
              <el-tag size="small" :type="selected.status === 'released' ? 'success' : selected.status === 'closed' ? 'info' : 'warning'">
                {{ STATUS_LABELS[selected.status] }}
              </el-tag>
              <el-tag v-for="m in selected.models" :key="m" size="small" type="info">{{ m }}</el-tag>
              <span class="d-date">{{ selected.customDate }}</span>
              <span v-if="canManage" class="d-acts">
                <el-button link type="primary" size="small" @click="openEdit(selected)">编辑</el-button>
                <el-button link type="danger" size="small" @click="removeEntry(selected)">删除</el-button>
              </span>
            </div>

            <section class="d-line">
              <h4>定制文档<span class="d-n">{{ selected.docLinks.length || '未关联' }}</span></h4>
              <ul v-if="selected.docLinks.length" class="docs">
                <li v-for="(d, i) in selected.docLinks" :key="i">
                  <a v-if="isHttpLink(d.ref)" :href="d.ref" target="_blank" rel="noopener" class="mono">{{ d.ref }}</a>
                  <!-- 项目相对路径：点按进浏览页看文件/目录（浏览页自有不存在态，承担未同步展示） -->
                  <a v-else class="mono doc-path" :title="`浏览页查看 ${d.ref}`" @click="openDoc(d.ref)">{{ d.ref }}</a>
                  <span v-if="d.note" class="d-note">{{ d.note }}</span>
                </li>
              </ul>
              <p v-else class="d-hint">未关联文档；编辑条目可添加项目相对路径（如 doc/定制/…/需求.doc）或链接。</p>
              <!-- 平台上传件子区（三形态并存：路径 ref / 外链 URL / 上传件；spec「上传件三形态并存」）。
                   canManage 沿用本页既有口径（admin ∨ 项目可加载，ProjectDetailView 同款判定）——
                   不可管理时列表可见可下载、上传/删除入口不渲染。
                   :key 随选中条目重挂载：行间直切时 aside 不卸载，onMounted 拉取不会重发，须换实例才切列表。 -->
              <CustomizationDocsSection :key="selected.id" class="up-area" :face="{ kind: 'ledger', projectId, cid: selected.id }"
                :manageable="canManage" @changed="reload" />
            </section>

            <section class="d-line">
              <h4>代码关联<span class="d-n">{{ selected.revisions.length ? `${selected.revisions.length} 个修订` : '未关联' }}</span></h4>
              <ul v-if="selected.revisions.length" class="revs">
                <li v-for="r in selected.revisions" :key="r.id" :class="{ sync: r.commit }" @click="openRev(r)">
                  <span class="mono rev">r{{ r.revision }}</span>
                  <span v-if="r.commit" class="rev-meta">{{ r.commit.author }} · {{ shortDate(r.commit.date) }} · {{ firstLine(r.commit.message) }}</span>
                  <el-tag v-else size="small" type="info">未同步</el-tag>
                  <el-button v-if="canManage" link type="danger" size="small" class="rev-del"
                    @click.stop="removeRev(r.revision)">移除</el-button>
                </li>
              </ul>
              <p v-else class="d-hint">未关联修订；在下方输入已同步进知识库的修订号。</p>
              <div v-if="canManage" class="rev-add">
                <el-button size="small" type="primary" plain @click="pickerVisible = true">从提交历史选择</el-button>
              </div>
            </section>

            <section class="d-line">
              <h4>发布记录<span class="d-n">{{ hasRelease ? '' : '未填写' }}</span></h4>
              <dl class="kv">
                <dt>研发确认人</dt><dd>{{ selected.releaseConfirmBy ?? '—' }}</dd>
                <dt>测试发布人</dt><dd>{{ selected.releasePublishBy ?? '—' }}</dd>
                <dt>固件版本</dt><dd class="mono">{{ selected.releaseFirmware ?? '—' }}</dd>
                <dt>发布日期</dt><dd>{{ selected.releaseDate ?? '—' }}</dd>
              </dl>
              <p class="d-hint">人工维护字段；发布系统接入后以发布系统为准。</p>
            </section>
          </aside>
          <aside v-else class="detail kb-card d-empty">点击左侧任意条目查看三条关联线</aside>
        </div>
      </div>

      <CustomizationFormDialog v-model="formVisible" :project-id="projectId" :entry="editing"
        :project-models="project?.models ?? []" @saved="onSaved" @changed="reload" />
      <CustomizationImportDialog v-model="importVisible" :project-id="projectId" @imported="reload" />
      <CustomizationPickerDialog v-if="selected" v-model="pickerVisible" :project-id="projectId"
        :customization-id="selected.id" :linked-revisions="selected.revisions.map((r) => r.revision)" @added="reload" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { CustomizationStatus } from '@kb/shared';
import {
  api, deleteCustomization, fetchCustomizations,
  removeCustomizationRevision, type CustomizationRevisionView, type CustomizationView, type ProjectView,
} from '../api';
import CustomizationDocsSection from '../components/CustomizationDocsSection.vue';
import CustomizationFormDialog from '../components/CustomizationFormDialog.vue';
import CustomizationImportDialog from '../components/CustomizationImportDialog.vue';
import CustomizationPickerDialog from '../components/CustomizationPickerDialog.vue';
import PageHeader from '../components/PageHeader.vue';
import ProjectNotFound from '../components/ProjectNotFound.vue';
import { authState, ensureAuthState } from '../auth-state';
import { STATUS_LABELS, diffUrl, filterLedger, firstLine, isHttpLink, ledgerStats, type StatusFilter } from './ledger-view-model';

const route = useRoute();
const router = useRouter();
const projectId = Number(route.params.id);

const project = ref<ProjectView | null>(null);
const notFound = ref(false);
const items = ref<CustomizationView[]>([]);
const selected = ref<CustomizationView | null>(null);
const query = ref('');
const statusFilter = ref<StatusFilter>('all');
const isAdmin = ref(false);

/** el-table 句柄：数组整体替换（reload）后 current row 会被清，需 setCurrentRow 恢复选中 */
const tableRef = ref<{ setCurrentRow: (row: CustomizationView | null) => void } | null>(null);
const formVisible = ref(false);
const importVisible = ref(false);
const editing = ref<CustomizationView | null>(null);
const pickerVisible = ref(false);

const canManage = computed(() => isAdmin.value || !!project.value);
const stats = computed(() => ledgerStats(items.value));
const filtered = computed(() => filterLedger(items.value, query.value, statusFilter.value));
const statusChips = computed(() => [
  { key: 'all' as StatusFilter, label: '全部', n: stats.value.total },
  { key: 'in_progress' as StatusFilter, label: STATUS_LABELS.in_progress, n: stats.value.inProgress },
  { key: 'released' as StatusFilter, label: STATUS_LABELS.released, n: stats.value.released },
  { key: 'closed' as StatusFilter, label: STATUS_LABELS.closed, n: stats.value.closed },
]);
const hasRelease = computed(() =>
  selected.value ? !!(selected.value.releaseConfirmBy || selected.value.releasePublishBy || selected.value.releaseFirmware || selected.value.releaseDate) : false,
);

async function reload(): Promise<void> {
  items.value = await fetchCustomizations(projectId);
  // 数组整体替换会让 el-table 清当前行（current-change(null) 把详情面板清空）：
  // 按 id 找回新行对象并 setCurrentRow 恢复高亮与选中；行已删则清空
  if (selected.value) {
    const again = items.value.find((it) => it.id === selected.value!.id) ?? null;
    tableRef.value?.setCurrentRow(again);   // 触发 current-change，selected 由其统一维护
    if (!again) selected.value = null;
  }
}

function openCreate(): void {
  editing.value = null;
  formVisible.value = true;
}

function openEdit(row: CustomizationView): void {
  editing.value = row;
  formVisible.value = true;
}

function onSaved(view: CustomizationView): void {
  const i = items.value.findIndex((it) => it.id === view.id);
  if (i >= 0) {
    // 原地赋值而非 splice 替换：splice 换掉行对象会让 el-table 判定当前行消失，
    // 触发 current-change(null) 把详情面板清空（编辑保存/加修订都会踩）
    Object.assign(items.value[i], view);
    selected.value = items.value[i];
  } else {
    items.value.push(view);
    selected.value = view;
  }
}

async function removeEntry(row: CustomizationView): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除 ${row.customId}（${row.models.join('/')} · ${row.customDate}）？关联的 ${row.revisions.length} 个修订一并删除。`,
      '删除定制条目',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  try {
    await deleteCustomization(projectId, row.id);
    ElMessage.success('已删除');
    if (selected.value?.id === row.id) selected.value = null;
    await reload();
  } catch (e) {
    ElMessage.error(`删除失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  }
}

/** 点修订跳整修订 diff（CommitDiffView 自行处理未落库的 202 轮询代拉） */
function openRev(r: CustomizationRevisionView): void {
  if (!r.commit || !project.value) return;
  void router.push(diffUrl(project.value.productSlug, project.value.slug, r.revision));
}

/** 项目相对路径的文档：跳浏览页（文件全文/目录平铺，浏览页自有 404 态） */
function openDoc(ref: string): void {
  if (!project.value) return;
  void router.push(`/browse/${project.value.productSlug}/${project.value.slug}/${ref}`);
}

async function removeRev(revision: number): Promise<void> {
  if (!selected.value) return;
  try {
    const view = await removeCustomizationRevision(projectId, selected.value.id, revision);
    onSaved(view);
  } catch (e) {
    ElMessage.error(`移除失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  }
}

function shortDate(iso: string): string {
  return iso.slice(0, 10);
}

onMounted(async () => {
  await ensureAuthState();
  isAdmin.value = authState.role === 'admin';
  try {
    project.value = (await api.get(`/projects/${projectId}`)).data;
  } catch {
    notFound.value = true;
    return;
  }
  await reload();
  applyFocus();
});

/** ?focus=<id>（历史页「定制」列跳入）：定位选中并滚到可见 */
function applyFocus(): void {
  const focus = Number(route.query.focus);
  if (!Number.isInteger(focus) || focus <= 0) return;
  const item = items.value.find((it) => it.id === focus);
  if (!item) return;
  tableRef.value?.setCurrentRow(item);   // selected 与高亮统一由 current-change 维护
  void nextTick(() => {
    const el = document.querySelector('.clv .el-table__body tr.current-row');
    el?.scrollIntoView({ block: 'center' });
  });
}

watch(() => route.query.focus, () => void applyFocus());
</script>

<script lang="ts">
// 仅用于向模板暴露全局声明的辅助（不引入运行时逻辑）
export default { name: 'CustomizationLedgerView' };
</script>

<style scoped>
.tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 4px; }
.tile { padding: 12px 18px; display: flex; flex-direction: column; gap: 2px; }
.t-label { font-size: 13px; color: var(--kb-text-secondary, #4b5563); }
.t-value { font-size: 26px; font-weight: 600; font-variant-numeric: tabular-nums; }
.tile.ok .t-value { color: var(--kb-success-text, #1a7f37); }
.tile.dim .t-value { color: var(--kb-text-tertiary, #909399); }
.tile-note { font-size: 12px; color: var(--kb-text-tertiary, #909399); margin: 0 0 16px; }
.toolbar { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
.search { flex: 1 1 260px; max-width: 420px; min-width: 0; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chip { border: 1px solid var(--kb-border, #e5e7eb); background: none; border-radius: 999px;
  padding: 2px 10px; font-size: 12px; line-height: 1.7; cursor: pointer; color: var(--kb-text-secondary, #4b5563);
  font-family: inherit; font-variant-numeric: tabular-nums; }
.chip.on { outline: 2px solid var(--kb-primary, #4f46e5); outline-offset: 1px; color: var(--kb-primary, #4f46e5); }
.acts { margin-left: auto; display: flex; gap: 8px; }
.split { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 16px; align-items: start; }
.mono { font-family: var(--kb-font-mono, Menlo, Consolas, monospace); }
.mtag { margin-right: 4px; }
.detail { position: sticky; top: 16px; max-height: calc(100vh - 32px); overflow: auto; padding: 16px; }
.d-empty { color: var(--kb-text-tertiary, #909399); font-size: 13px; text-align: center; padding: 32px 16px; }
.d-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 4px; }
.d-id { font-size: 15px; font-weight: 600; word-break: break-all; }
.d-date { color: var(--kb-text-tertiary, #909399); font-size: 12px; margin-left: auto; }
.d-acts { display: flex; }
.d-line { border-top: 1px solid var(--kb-border, #e5e7eb); margin-top: 14px; padding-top: 12px; }
.d-line h4 { margin: 0 0 8px; font-size: 13.5px; display: flex; align-items: center; gap: 8px; }
.d-n { font-size: 12px; color: var(--kb-text-tertiary, #909399); font-weight: 400; }
.docs, .revs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.docs li { font-size: 12px; word-break: break-all; display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.docs a { color: var(--kb-link, #0969da); }
.docs a.doc-path { cursor: pointer; text-decoration: none; }
.docs a.doc-path:hover { text-decoration: underline; }
.d-note { color: var(--kb-text-tertiary, #909399); }
.revs li { display: flex; gap: 8px; align-items: baseline; font-size: 12.5px; padding: 4px 6px; border-radius: 6px; }
.revs li.sync { cursor: pointer; }
.revs li.sync:hover { background: var(--kb-bg-app, #f6f7fb); }
.revs .rev { color: var(--kb-link, #0969da); }
.revs li:not(.sync) .rev { color: var(--kb-text-tertiary, #909399); }
.rev-meta { color: var(--kb-text-tertiary, #909399); flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rev-del { margin-left: auto; }
.rev-add { display: flex; gap: 8px; margin-top: 10px; }
.rev-input { width: 140px; }
.d-hint { font-size: 12px; color: var(--kb-text-tertiary, #909399); margin: 6px 0 0; line-height: 1.7; }
.up-area { margin-top: 10px; }
.kv { display: grid; grid-template-columns: auto 1fr; gap: 4px 16px; margin: 0; font-size: 12.5px; }
.kv dt { color: var(--kb-text-secondary, #4b5563); }
.kv dd { margin: 0; word-break: break-all; }
.back { color: var(--kb-link, #0969da); text-decoration: none; font-size: 13px; }
@media (max-width: 1180px) {
  .split { grid-template-columns: minmax(0, 1fr); }
  .detail { position: static; max-height: none; }
}
@media (max-width: 720px) {
  .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
