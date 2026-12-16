<template>
  <div class="diff" ref="rootEl">
    <div v-for="(f, fi) in files" :key="f.path" class="file">
      <div class="file-head" @click="toggle(fi)">
        <b>{{ collapsed.has(fi) ? '▸' : '▾' }} {{ f.path }}</b>
        <span class="add">+{{ f.additions }}</span>
        <span class="del">-{{ f.deletions }}</span>
        <span class="loc">（{{ contentRowCount(f) }} 行）</span>
      </div>
      <template v-if="!collapsed.has(fi)">
        <!-- 按文件渲染一次：行序列由 buildRows 统一构建（含各 hunk 头）。
             切勿在 hunk 循环里调用按文件构建的函数——那会把整个文件渲染 N 遍。 -->
        <div class="grid">
          <template v-for="(row, ri) in visibleRows(f, expandedAll.has(fi))" :key="ri">
            <div v-if="row.hunk !== undefined" class="hunk-head">{{ row.hunk }}</div>
            <template v-else>
              <div class="row" :class="{ 'with-comment': commentable }" :data-line="row.lnAdd">
                <span class="ln" :class="{ del: row.del !== undefined }">{{ row.lnDel ?? '' }}</span>
                <pre class="cell" :class="{ del: row.del !== undefined }">{{ row.del ?? row.ctx ?? '' }}</pre>
                <span class="ln" :class="{ add: row.add !== undefined }">{{ row.lnAdd ?? '' }}</span>
                <pre class="cell" :class="{ add: row.add !== undefined }">{{ row.add ?? row.ctx ?? '' }}</pre>
                <!-- 行级评论入口：只有新增侧行号的行才有；纯删除行没有可锚定的新文件行号 -->
                <span v-if="commentable" class="add-cell">
                  <button v-if="row.lnAdd !== undefined" type="button" class="add-line"
                    :title="`在 ${f.path}#L${row.lnAdd} 添加评审建议`"
                    @click="openEditor(f.path, row.lnAdd)">＋</button>
                </span>
              </div>
              <!-- diff 行内评论：默认折叠，只显示条数提示；点击展开该行全部评论（人工 + 当前可见 AI） -->
              <template v-if="row.lnAdd !== undefined && commentsFor(f.path, row.lnAdd).length">
                <div class="inline-toggle" @click="toggleInline(f.path, row.lnAdd)">
                  💬 {{ commentsFor(f.path, row.lnAdd).length }} 条评审建议 ·
                  {{ isInlineExpanded(f.path, row.lnAdd) ? '收起 ▴' : '展开 ▸' }}
                </div>
                <div v-if="isInlineExpanded(f.path, row.lnAdd)" class="inline-comments">
                  <div v-for="item in inlineItemsFor(f.path, row.lnAdd)" :key="item.comment.id" class="inline-comment">
                    <div class="inline-meta">
                      <el-tag v-if="item.comment.source === 'ai'" size="small" type="warning">
                        AI 生成（{{ item.comment.engine || '未知引擎' }}）
                      </el-tag>
                      <b v-else>{{ item.comment.authorName || '未知用户' }}</b>
                      <span class="inline-time">{{ localTime(item.comment.createdAt) }}</span>
                      <!-- 行内 AI 意见与 AI 意见区一致：可采纳（合并编辑框：只读引用原文 + 采纳评论） -->
                      <el-button v-if="item.comment.source === 'ai' && commentable" size="small"
                        :disabled="adopted(item.comment)" @click="openAdopt(item.comment)">
                        {{ adopted(item.comment) ? '已采纳' : '采纳' }}
                      </el-button>
                      <template v-if="canInlineEdit(item.comment)">
                        <el-button link size="small" @click="startInlineEdit(item.comment)">编辑</el-button>
                        <el-button link size="small" type="danger" :disabled="inlineSaving"
                          @click="deleteInline(item.comment)">删除</el-button>
                      </template>
                    </div>
                    <template v-if="inlineEditingId === item.comment.id">
                      <!-- 编辑采纳评论：AI 引用只读，只编辑下方采纳评论 -->
                      <template v-if="inlineEditingParsed">
                        <div class="inline-adopt-hint">AI 原文（引用内容，不可修改）：</div>
                        <pre class="inline-quote">{{ inlineEditingParsed.aiBody }}</pre>
                        <el-input v-model="inlineEditingBody" type="textarea" :rows="2" maxlength="4000"
                          class="inline-edit-input" placeholder="输入采纳评论内容（可选）…" />
                        <div class="inline-edit-actions">
                          <el-button size="small" type="primary" :loading="inlineSaving"
                            @click="saveInlineEdit(item.comment)">保存</el-button>
                          <el-button size="small" :disabled="inlineSaving" @click="inlineEditingId = null">取消</el-button>
                        </div>
                      </template>
                      <template v-else>
                        <el-input v-model="inlineEditingBody" type="textarea" :rows="2" maxlength="4000" class="inline-edit-input" />
                        <div class="inline-edit-actions">
                          <el-button size="small" type="primary" :loading="inlineSaving"
                            :disabled="!inlineEditingBody.trim()" @click="saveInlineEdit(item.comment)">保存</el-button>
                          <el-button size="small" :disabled="inlineSaving" @click="inlineEditingId = null">取消</el-button>
                        </div>
                      </template>
                    </template>
                    <!-- 采纳评论分区展示：AI 原文引用框 + 其下采纳评论，不把两层内容混成一段 -->
                    <template v-else-if="item.adopted">
                      <div class="inline-adopted-prefix">{{ item.adopted.prefix }}</div>
                      <div class="inline-adopt-hint">AI 原文（引用内容）：</div>
                      <pre class="inline-quote">{{ item.adopted.aiBody }}</pre>
                      <template v-if="item.adopted.comment">
                        <div class="inline-adopt-hint">采纳评论：</div>
                        <pre class="inline-body">{{ item.adopted.comment }}</pre>
                      </template>
                    </template>
                    <pre v-else class="inline-body">{{ item.comment.body }}</pre>
                    <!-- 行内采纳编辑框（与 AI 意见区同款）：AI 原文只读引用，下方输入可选采纳评论 -->
                    <div v-if="commentable && adoptEditor && adoptEditor.id === item.comment.id" class="inline-adopt">
                      <div class="inline-adopt-hint">AI 原文（引用内容，不可修改）：</div>
                      <pre class="inline-quote">{{ item.comment.body }}</pre>
                      <el-input v-model="adoptEditor.comment" type="textarea" :rows="2" maxlength="4000"
                        class="inline-edit-input" placeholder="输入采纳评论内容（可选）…" />
                      <div class="inline-edit-actions">
                        <el-button size="small" type="primary" :loading="adopting" :disabled="adopting"
                          @click="submitAdopt(item.comment)">确认采纳</el-button>
                        <el-button size="small" :disabled="adopting" @click="adoptEditor = null">取消</el-button>
                      </div>
                    </div>
                  </div>
                  <div v-if="commentable" class="inline-reply">
                    <el-button link size="small" type="primary" @click="openEditor(f.path, row.lnAdd)">评论这一行</el-button>
                  </div>
                </div>
              </template>
              <!-- 内联编辑器：挂在被评论行下方，随行内滚，不覆盖任何代码 -->
              <div v-if="commentable && editor && editor.path === f.path && editor.line === row.lnAdd" class="editor-row">
                <div class="editor-anchor">{{ f.path }}#L{{ row.lnAdd }}</div>
                <el-input v-model="editor.body" type="textarea" :rows="2" maxlength="4000"
                  placeholder="对这一行的意见…" class="editor-input" />
                <div class="editor-actions">
                  <el-button type="primary" size="small" :loading="editor.submitting"
                    :disabled="!editor.body.trim() || editor.submitting" @click="submitEditor">确认</el-button>
                  <el-button size="small" :disabled="editor.submitting" @click="editor = null">取消</el-button>
                </div>
                <div v-if="editor.error" class="editor-error">{{ editor.error }}</div>
              </div>
            </template>
          </template>
        </div>
        <el-alert v-if="isTruncated(f, expandedAll.has(fi))" :closable="false" type="info"
          :title="`该文件共 ${contentRowCount(f)} 行，已截断显示前 ${TRUNCATE} 行`">
          <el-button size="small" @click="expandAll(fi)">展开全部</el-button>
        </el-alert>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import type { DiffFileDto, ReviewComment } from '../api';
import { TRUNCATE, contentRowCount, isTruncated, visibleRows } from '../utils/diff-rows';
import {
  anchorKey, adoptedCommentBody, buildAdoptedCommentBody, canEditComment, commentsByAnchor, isAiCommentAdopted,
  parseAdoptedCommentBody, type ParsedAdoptedComment,
} from '../views/review-view-model';

const props = defineProps<{
  files: DiffFileDto[];
  /** 是否显示行级「＋」入口：**默认关闭**——历史 diff 页也复用本组件，不能改变它的只读行为 */
  commentable?: boolean;
  /** 提交行级评论；返回 true 才收起内联编辑器（失败时保留用户输入） */
  submitComment?: (target: { path: string; line: number; body: string }) => Promise<boolean>;
  /** 定位目标（新增侧行号）；nonce 变化即重新定位。未传时本组件行为不变 */
  focus?: { path: string; line: number; nonce: number } | null;
  /** diff 行内展示的评论（详情页已按 AI 过滤/忽略状态筛好）；不传时不渲染内联区块 */
  comments?: ReviewComment[];
  /** 行内「编辑/删除」的按人显隐：仅作者本人且评审未终态 */
  myId?: number | null;
  reviewStatus?: string;
  /** 行内编辑 / 删除回调；返回是否成功 */
  updateComment?: (id: number, body: string) => Promise<boolean>;
  removeComment?: (c: ReviewComment) => Promise<boolean>;
  /** 采纳行内 AI 意见的回调（与 AI 意见区共用 adoptAi）；返回是否提交成功 */
  adoptComment?: (c: ReviewComment, body: string) => Promise<boolean>;
  /** 当前评审的全部 AI 原文（用于解析旧格式采纳评论；不传时退回 comments 里的 AI 原文） */
  knownAiBodies?: string[];
}>();

const emit = defineEmits<{ locateMissed: [string] }>();

/** 根元素 ref：滚动容器（.diff 自身限高内滚），文件切换时归零滚动位置 */
const rootEl = ref<HTMLElement>();

const collapsed = ref<Set<number>>(new Set());
const expandedAll = ref<Set<number>>(new Set());

/** 当前展开的内联编辑器（同一时间只有一个）；line 为**新增侧**行号 */
interface LineEditor { path: string; line: number; body: string; submitting: boolean; error: string }
const editor = ref<LineEditor | null>(null);

/** 行内编辑态（作者本人修改已有的行内评论） */
const inlineEditingId = ref<number | null>(null);
const inlineEditingBody = ref('');
const inlineSaving = ref(false);
/** 正在编辑已采纳评论时为解析结果：AI 引用只读，编辑框只绑定采纳评论 */
const inlineEditingParsed = ref<ParsedAdoptedComment | null>(null);

/** 行内采纳编辑态：同一时间只开一条；与行内新增评论编辑器互斥 */
const adoptEditor = ref<{ id: number; comment: string } | null>(null);
const adopting = ref(false);

/** 行内 AI 意见是否已被当前用户采纳（同锚点 + 来源前缀；评论全集由 comments prop 提供） */
function adopted(c: ReviewComment): boolean {
  return isAiCommentAdopted(c, props.comments ?? [], props.myId ?? null);
}

function openAdopt(c: ReviewComment): void {
  if (!props.commentable || adopted(c)) return;
  editor.value = null;
  inlineEditingId.value = null;
  adoptEditor.value = { id: c.id, comment: '' };
}

async function submitAdopt(c: ReviewComment): Promise<void> {
  const ed = adoptEditor.value;
  if (!ed || ed.id !== c.id || adopting.value) return;
  const body = adoptedCommentBody(c.engine, c.body, ed.comment);
  if (!body || !props.adoptComment) return;
  adopting.value = true;
  try {
    if (await props.adoptComment(c, body)) adoptEditor.value = null;
  } finally {
    adopting.value = false;
  }
}

function openEditor(path: string, line: number | undefined): void {
  // commentable=false（历史 diff / 邮件分享只读页）时连编辑器都不该打开：
  // 「＋」本来就不渲染，但行内评论展开区的「评论这一行」必须同样被挡住。
  if (!props.commentable || line === undefined) return;
  inlineEditingId.value = null;
  adoptEditor.value = null;
  editor.value = { path, line, body: '', submitting: false, error: '' };
}

async function submitEditor(): Promise<void> {
  const e = editor.value;
  if (!props.commentable || !e || e.submitting) return;
  const body = e.body.trim();
  if (!body) return;
  if (!props.submitComment) {
    e.error = '评审建议提交入口未接线';
    return;
  }
  e.submitting = true;
  e.error = '';
  try {
    const ok = await props.submitComment({ path: e.path, line: e.line, body });
    if (ok) {
      editor.value = null;
      expandInline(e.path, e.line);   // 新评论提交成功后自动展开该行，刚写的内容立即可见
    } else {
      e.submitting = false;
      e.error = '提交失败，请重试';
    }
  } catch {
    e.submitting = false;
    e.error = '提交失败，请重试';
  }
}

// —— diff 行内评论：按锚点分组，默认折叠；展开后行内展示 + 作者编辑/删除 + 其他人评论 ——
const byAnchor = computed(() => commentsByAnchor(props.comments ?? []));
/** 解析旧格式采纳评论所需的 AI 原文全集（详情页传入全部 AI 意见；未传时用当前可见 AI） */
const knownAiBodies = computed(() =>
  props.knownAiBodies ?? (props.comments ?? []).filter((c) => c.source === 'ai').map((c) => c.body));
/** 已展开的锚点（默认空 = 全部折叠）；折叠是纯展示态，不持久化，换文件即重置 */
const expandedAnchors = ref<Set<string>>(new Set());

function commentsFor(path: string, line: number | undefined): ReviewComment[] {
  if (line === undefined) return [];
  return byAnchor.value.get(anchorKey(path, line)) ?? [];
}

/** 行内展示项：把采纳评论拆成 AI 原文引用 + 采纳评论两块，编辑时也能只读 AI 部分 */
function inlineItemsFor(
  path: string,
  line: number | undefined,
): Array<{ comment: ReviewComment; adopted: ParsedAdoptedComment | null }> {
  return commentsFor(path, line).map((comment) => ({
    comment,
    adopted: parseAdoptedCommentBody(comment.body, knownAiBodies.value),
  }));
}

function isInlineExpanded(path: string, line: number): boolean {
  return expandedAnchors.value.has(anchorKey(path, line));
}

function toggleInline(path: string, line: number): void {
  const key = anchorKey(path, line);
  const next = new Set(expandedAnchors.value);
  if (next.has(key)) next.delete(key); else next.add(key);
  expandedAnchors.value = next;
}

function expandInline(path: string, line: number): void {
  const key = anchorKey(path, line);
  if (expandedAnchors.value.has(key)) return;
  expandedAnchors.value = new Set([...expandedAnchors.value, key]);
}

function canInlineEdit(c: ReviewComment): boolean {
  return props.commentable === true && canEditComment(c, props.reviewStatus ?? '', props.myId ?? null);
}

function startInlineEdit(c: ReviewComment): void {
  editor.value = null;                 // 与「新增评论」编辑器互斥
  adoptEditor.value = null;            // 与行内采纳编辑器互斥
  inlineEditingParsed.value = parseAdoptedCommentBody(c.body, knownAiBodies.value);
  inlineEditingId.value = c.id;
  inlineEditingBody.value = inlineEditingParsed.value ? inlineEditingParsed.value.comment : c.body;
}

async function saveInlineEdit(c: ReviewComment): Promise<void> {
  const parsed = inlineEditingParsed.value;
  const body = parsed
    ? buildAdoptedCommentBody(parsed.prefix, parsed.aiBody, inlineEditingBody.value)
    : inlineEditingBody.value.trim();
  if (!body.trim() || !props.updateComment) return;
  inlineSaving.value = true;
  try {
    if (await props.updateComment(c.id, body)) {
      inlineEditingId.value = null;
      inlineEditingBody.value = '';
      inlineEditingParsed.value = null;
    }
  } finally {
    inlineSaving.value = false;
  }
}

async function deleteInline(c: ReviewComment): Promise<void> {
  if (!props.removeComment) return;
  inlineSaving.value = true;
  try {
    await props.removeComment(c);
  } finally {
    inlineSaving.value = false;
  }
}

function localTime(iso: string): string {
  return new Date(iso).toLocaleString();
}

watch(() => props.comments, (list) => {
  if (inlineEditingId.value !== null && !(list ?? []).some((c) => c.id === inlineEditingId.value)) {
    inlineEditingId.value = null;
    inlineEditingParsed.value = null;
  }
  if (adoptEditor.value && !(list ?? []).some((c) => c.id === adoptEditor.value!.id)) {
    adoptEditor.value = null;
  }
});

// 默认仅展开第一个文件，其余折叠（大 diff 分文件折叠，design doc 第 7 节）
watch(() => props.files, (fs) => {
  collapsed.value = new Set(fs.map((_, i) => i).slice(1));
  expandedAll.value = new Set();
  editor.value = null;
  inlineEditingId.value = null;
  inlineEditingParsed.value = null;
  adoptEditor.value = null;
  expandedAnchors.value = new Set();   // 换文件后回到默认折叠
  // 面板内滚动（本组件限高 80vh）：换文件后沿用上一个文件的滚动偏移会让人以为内容错了位，
  // 回到顶才是「新的一份内容从第一行开始」的直觉
  rootEl.value?.scrollTo({ top: 0 });
}, { immediate: true });

function toggle(i: number): void {
  const next = new Set(collapsed.value);
  if (next.has(i)) next.delete(i); else next.add(i);
  collapsed.value = next;
}

function expandAll(i: number): void {
  const next = new Set(expandedAll.value);
  next.add(i);
  expandedAll.value = next;
}

// —— 评论定位：只滚动 diff 容器，不动页面滚动位置 ——
let flashTimer: ReturnType<typeof setTimeout> | undefined;

async function applyFocus(): Promise<void> {
  const focus = props.focus;
  const container = rootEl.value;
  if (!focus || !container) return;
  const fi = props.files.findIndex((f) => f.path === focus.path);
  if (fi < 0) return;
  await nextTick();   // 等本次 files/collapsed 变化落 DOM
  if (collapsed.value.has(fi)) {
    const next = new Set(collapsed.value);
    next.delete(fi);
    collapsed.value = next;
    await nextTick();
  }
  const fileEl = container.querySelectorAll<HTMLElement>('.file')[fi];
  const rowEl = fileEl?.querySelector<HTMLElement>(`[data-line="${focus.line}"]`) ?? null;
  if (!rowEl) {
    // 预检已挡住绝大多数情况；这里是防御路径（行被截断/渲染尚未完成）
    emit('locateMissed', '该行不在当前差异中（可能被截断或未存储）');
    return;
  }
  container.querySelectorAll('.locate-flash').forEach((el) => el.classList.remove('locate-flash'));
  rowEl.classList.add('locate-flash');
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => rowEl.classList.remove('locate-flash'), 2000);
  const delta = rowEl.getBoundingClientRect().top - container.getBoundingClientRect().top;
  container.scrollTo({ top: container.scrollTop + delta - container.clientHeight / 2, behavior: 'smooth' });
}

watch(() => props.focus, () => { void applyFocus(); });
watch(() => props.files, () => { void applyFocus(); });
onUnmounted(() => { if (flashTimer) clearTimeout(flashTimer); });
</script>

<style scoped>
/* 限高内滚：diff 文本可达数千行（显示截断上限 2000 行也不小），不限高会把整页撑到
   视口好几倍，页脚/操作按钮被推没。80vh 与左右文件列表的限高同口径——列表滚到
   某文件、内容区滚到同一高度，视线不用在两个滚动节奏间来回适应。 */
.diff { max-height: 80vh; overflow-y: auto; border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); }
.file { border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); margin-bottom: 10px; overflow: hidden; }
/* 长列表滚动中路径与 ±N 恒可见（sticky 不占额外布局，收起态也随文件头一起停在容器顶） */
.file-head { padding: 6px 10px; background: var(--kb-bg-subtle); cursor: pointer; display: flex; gap: 10px;
  position: sticky; top: 0; z-index: 1; }
.add { color: var(--kb-success-text); }
.del { color: var(--kb-danger-text); }
.loc { color: var(--kb-text-tertiary); font-size: 12px; }
.hunk-head { padding: 2px 10px; background: var(--kb-primary-light-9); color: var(--kb-text-secondary); font-size: 12px; }
.grid { overflow-x: auto; }
.row { display: grid; grid-template-columns: 48px 1fr 48px 1fr; }
/* 评审页开启行级评论后多出 30px 的「＋」列；历史 diff 页（commentable=false）布局逐字不变 */
.row.with-comment { grid-template-columns: 48px 1fr 48px 1fr 30px; }
.ln { text-align: right; padding: 0 6px; color: var(--kb-text-tertiary); font-size: 12px; background: var(--kb-bg-subtle); user-select: none; }
.cell { margin: 0; padding: 0 8px; font-family: Menlo, Consolas, monospace; font-size: 12px; white-space: pre-wrap; word-break: break-all; }
.cell.del { background: var(--kb-del-bg); }
.cell.add { background: var(--kb-add-bg); }
.add-cell { display: flex; align-items: center; justify-content: center; }
.add-line { border: none; background: transparent; color: var(--kb-text-tertiary); cursor: pointer;
  font-size: 14px; line-height: 1; padding: 0 4px; opacity: .45; }
.row:hover .add-line, .add-line:focus-visible { opacity: 1; color: var(--kb-primary); }
.editor-row { display: flex; flex-direction: column; gap: 6px; padding: 6px 10px 8px;
  background: var(--kb-bg-subtle); border-top: 1px dashed var(--kb-border); border-bottom: 1px dashed var(--kb-border); }
.editor-anchor { font-family: Menlo, Consolas, monospace; font-size: 12px; color: var(--kb-text-tertiary); }
.editor-actions { display: flex; gap: 8px; }
.editor-error { color: var(--kb-danger-text); font-size: 12px; }
/* diff 行内评论：默认只显示一条折叠提示，点击后展开该行评论 */
.inline-toggle { display: inline-flex; align-items: center; gap: 4px; margin: 2px 0 0 10px;
  color: var(--kb-primary); font-size: 12px; cursor: pointer; user-select: none; }
.inline-toggle:hover { text-decoration: underline; }
.inline-comments { display: flex; flex-direction: column; gap: 6px; padding: 6px 10px 8px;
  background: var(--kb-bg-subtle); border-bottom: 1px dashed var(--kb-border); }
.inline-comment { border-left: 3px solid var(--kb-border); padding-left: 8px; }
.inline-meta { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.inline-time { color: var(--kb-text-tertiary); }
.inline-body { margin: 4px 0 0; font-family: inherit; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
.inline-edit-input { margin-top: 6px; }
.inline-edit-actions { display: flex; gap: 6px; margin-top: 6px; }
.inline-reply { border-top: 1px dashed var(--kb-border); padding-top: 4px; }
.inline-adopt { border-top: 1px dashed var(--kb-border); margin-top: 6px; padding-top: 6px; }
.inline-adopt-hint { color: var(--kb-text-tertiary); font-size: 12px; margin-bottom: 6px; }
.inline-adopted-prefix { color: var(--kb-text-secondary); font-size: 12px; margin-top: 4px; }
/* 行内采纳引用的 AI 原文：只读内容框，与下方可输入的采纳评论明显区分 */
.inline-quote {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--kb-border);
  border-radius: var(--kb-radius-sm);
  background: var(--el-fill-color-light);
  font-family: inherit;
  font-size: 13px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 200px;
  overflow: auto;
}
/* 定位命中行的短暂高亮（2s 后由脚本移除） */
.row.locate-flash { outline: 2px solid var(--kb-primary); outline-offset: -2px; background: var(--kb-primary-light-9); }
</style>
