<template>
  <div class="comments">
    <!-- AI 意见区在前：设计 §6 要求显著标注，避免把机器判定读成人写的结论。
         OPT-01：AI 意见默认折叠为摘要条（保留警示与严重度统计），避免长 AI 意见把
         下方的「评审建议」与表态推得很远；点击「展开」后恢复完整列表与等级过滤。 -->
    <div class="group">
      <div class="group-head">
        <b>AI 意见</b>
        <el-tag v-if="aiAll.length" size="small" type="warning">{{ aiCountText }}</el-tag>
        <span v-if="aiAll.length" class="ai-summary">{{ aiSummaryText }}</span>
        <span v-if="aiAll.length" class="ai-head-actions">
          <!-- 过滤语义是「>= 所选等级」：选 warn 时 error + warn 显示，info 隐藏 -->
          <el-select v-if="aiExpanded" :model-value="filter" size="small" class="sev-filter"
            title="按等级过滤（显示所选等级及更高等级）" @update:model-value="setFilter">
            <el-option label="全部等级" value="all" />
            <el-option label="严重及以上" value="error" />
            <el-option label="一般及以上" value="warn" />
            <el-option label="建议及以上" value="info" />
          </el-select>
          <el-button link size="small" @click="toggleAi">{{ aiExpanded ? '收起 ▴' : '展开 ▾' }}</el-button>
        </span>
      </div>
      <el-alert v-if="aiAll.length" type="warning" :closable="false" show-icon
        :title="`以下判定由 AI 生成（${engines}），仅供参考，不代表评审结论`" />
      <div v-if="aiAll.length === 0" class="none">{{ aiEmptyText }}</div>
      <template v-else>
        <div v-if="!aiExpanded" class="none ai-collapsed-hint">
          AI 意见已折叠（{{ aiRemaining.length }} 条），点击右上角「展开」查看；人工评审建议见下方。
        </div>
        <template v-else>
          <div v-if="aiVisible.length === 0" class="none">当前过滤 / 忽略条件下没有 AI 意见</div>
          <div v-for="c in aiVisible" :key="c.id" class="item ai">
            <div class="meta">
              <el-tag size="small" type="warning">AI 生成（{{ c.engine || '未知引擎' }}）</el-tag>
              <span v-if="c.path" class="anchor">{{ c.path }}#L{{ c.line }}</span>
              <span v-else class="anchor">整体判定</span>
              <span class="time">{{ localTime(c.createdAt) }}</span>
              <el-button v-if="c.path && c.line !== null" link size="small" type="primary"
                @click="locate(c)">定位</el-button>
              <span v-if="!readonly" class="ai-actions">
                <el-button size="small" :disabled="adopted(c)" @click="openAdopt(c)">
                  {{ adopted(c) ? '已采纳' : '采纳' }}
                </el-button>
                <el-button size="small" @click="ignore(c)">忽略</el-button>
              </span>
            </div>
            <pre class="body">{{ c.body }}</pre>
            <!-- 采纳与评论合并为一个入口：AI 原文框起只读引用，下方输入采纳评论内容 -->
            <div v-if="!readonly && adoptEditor && adoptEditor.id === c.id" class="ai-editor">
              <div class="hint">AI 原文（引用内容，不可修改）：</div>
              <pre class="ai-quote">{{ c.body }}</pre>
              <el-input v-model="adoptEditor.comment" type="textarea" :rows="3" maxlength="4000"
                class="edit-input" placeholder="输入采纳评论内容（可选）…" />
              <div class="edit-actions">
                <el-button size="small" type="primary" :loading="adopting"
                  :disabled="adopting" @click="submitAdopt(c)">确认采纳</el-button>
                <el-button size="small" :disabled="adopting" @click="adoptEditor = null">取消</el-button>
              </div>
            </div>
          </div>
        </template>
      </template>
    </div>

    <!-- 人工意见区（评审建议）在后；作者本人可在评审未终态时编辑/删除 -->
    <div class="group">
      <div class="group-head">
        <b>评审建议</b>
        <el-tag v-if="human.length" size="small">{{ human.length }} 条</el-tag>
      </div>
      <div v-if="human.length === 0" class="none">还没有评审建议</div>
      <div v-for="item in humanItems" :key="item.comment.id" class="item">
        <div class="meta">
          <b>{{ item.comment.authorName || '未知用户' }}</b>
          <span v-if="item.comment.path" class="anchor">{{ item.comment.path }}#L{{ item.comment.line }}</span>
          <span v-else class="anchor">整体评论</span>
          <span class="time">{{ localTime(item.comment.createdAt) }}</span>
          <el-button v-if="item.comment.path && item.comment.line !== null" link size="small" type="primary"
            @click="locate(item.comment)">定位</el-button>
          <template v-if="canEdit(item.comment) && !readonly">
            <el-button link size="small" @click="startEdit(item.comment)">编辑</el-button>
            <el-button link size="small" type="danger" @click="emit('remove', item.comment)">删除</el-button>
          </template>
        </div>
        <template v-if="editingId === item.comment.id">
          <!-- 编辑采纳评论：AI 原文只读引用不可改，只编辑下方的采纳评论 -->
          <template v-if="editingParsed">
            <div class="hint">AI 原文（引用内容，不可修改）：</div>
            <pre class="ai-quote">{{ editingParsed.aiBody }}</pre>
            <el-input v-model="editingBody" type="textarea" :rows="2" maxlength="4000" class="edit-input"
              placeholder="输入采纳评论内容（可选）…" />
            <div class="edit-actions">
              <el-button size="small" type="primary" @click="saveEdit(item.comment)">保存</el-button>
              <el-button size="small" @click="editingId = null">取消</el-button>
            </div>
          </template>
          <template v-else>
            <el-input v-model="editingBody" type="textarea" :rows="2" maxlength="4000" class="edit-input" />
            <div class="edit-actions">
              <el-button size="small" type="primary" :disabled="!editingBody.trim()" @click="saveEdit(item.comment)">保存</el-button>
              <el-button size="small" @click="editingId = null">取消</el-button>
            </div>
          </template>
        </template>
        <!-- 采纳评论分区展示：AI 原文引用框 + 其下采纳评论，不把两层内容混成一段 -->
        <template v-else-if="item.adopted">
          <div class="adopted-prefix">{{ item.adopted.prefix }}</div>
          <div class="hint">AI 原文（引用内容）：</div>
          <pre class="ai-quote">{{ item.adopted.aiBody }}</pre>
          <template v-if="item.adopted.comment">
            <div class="hint adopted-note-label">采纳评论：</div>
            <pre class="body">{{ item.adopted.comment }}</pre>
          </template>
        </template>
        <pre v-else class="body">{{ item.comment.body }}</pre>
      </div>
    </div>

    <!-- 手动写行级评论。
         行级评论的主入口是 diff 行尾的「＋」（DiffViewer 的行内编辑器）；这里只保留
         「文件 + 行号 + 正文」表单作为兜底：二进制/未存差异/存量评审仍可手输定位。
         页面不再提供锚点索引列表——评论正文已在「AI 意见」与「评审建议」区各呈现一次。 -->
    <div v-if="!readonly" class="group">
      <div class="group-head"><b>手动写行级评论</b></div>
      <div class="form">
        <div class="hint">按「文件 + 行号」写行级评论（行号与 diff 的行号列对应）</div>
        <!-- allow-create：评审没有变更文件记录时（4.4 的存量账）仍能手输路径，否则这里又变成死路 -->
        <el-select v-model="draftPath" filterable allow-create default-first-option clearable size="small"
          placeholder="选择或输入项目相对路径" class="path-select">
          <el-option v-for="f in files" :key="f" :label="f" :value="f" />
        </el-select>
        <div class="form-row">
          <el-input-number v-model="draftLine" :min="1" :step="1" :controls="false" size="small"
            placeholder="行号" class="line-input" />
          <el-input v-model="draftBody" size="small" placeholder="对这一行的意见…" />
          <el-button type="primary" size="small" :disabled="!draftReady" @click="submitDraft">写评论</el-button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ReviewComment } from '../api';
import {
  adoptedCommentBody, aiSeveritySummary, buildAdoptedCommentBody, canEditComment, isAiCommentAdopted,
  parseAdoptedCommentBody, parseAnchorInput, splitComments, visibleAiComments, type AiSeverityFilter,
  type ParsedAdoptedComment,
} from '../views/review-view-model';

const props = defineProps<{
  comments: ReviewComment[];
  /** AI 意见区空态的文案：`ai_state='pending'|'unavailable'` 时是**正常业务状态**，不是接口错误 */
  aiEmptyText?: string;
  /** 变更文件（下拉候选项）。允许为空数组：表单仍可手输路径，见模板里的 allow-create */
  files?: string[];
  /** 当前登录用户 id：采纳判定与「编辑/删除」按钮的按人显隐都依赖它 */
  myId?: number | null;
  /** 评审状态：终态（approved/rejected）后隐藏编辑/删除（服务端仍会拒绝） */
  reviewStatus?: string;
  /** AI 等级过滤（由详情页持有，使 diff 行内与 AI 意见区共用同一状态） */
  aiFilter?: AiSeverityFilter;
  /** 已忽略的 AI 评论 id（由详情页持有，同上） */
  ignoredIds?: ReadonlySet<number>;
  /** 分享只读模式（review-share-token）：隐藏采纳/评论/忽略、编辑/删除与手动写评论表单 */
  readonly?: boolean;
  /**
   * 采纳 AI 意见的提交回调（OPT-02）：入参是组件按「来源前缀 + 只读引用的 AI 原文 + 采纳评论」
   * 组合好的完整正文，返回是否提交成功。由详情页提供——评论组件不直接调 API，保持与其它写操作同一出口。
   */
  adoptComment?: (c: ReviewComment, body: string) => Promise<boolean>;
}>();

const emit = defineEmits<{
  /** 人工评论（手动表单 / diff 行内编辑）；整体评论时 path/line 省略 */
  comment: [{ path?: string; line?: number; body: string }];
  locate: [{ path: string; line: number }];
  update: [{ id: number; body: string }];
  remove: [ReviewComment];
  'ai-filter-change': [AiSeverityFilter];
  ignore: [ReviewComment];
}>();

const files = computed(() => props.files ?? []);
const groups = computed(() => splitComments(props.comments));
const aiAll = computed(() => groups.value.ai);
const human = computed(() => groups.value.human);
const myId = computed(() => props.myId ?? null);
/** 当前评审的全部 AI 原文：解析 0.1.5 及以前无引用标记的采纳评论，用于切分 AI 原文与采纳评论 */
const knownAiBodies = computed(() => aiAll.value.map((c) => c.body));
/** 评审建议的展示项：普通人工评论或已采纳评论（解析出 AI 原文引用与采纳评论分别渲染） */
const humanItems = computed(() => human.value.map((comment) => ({
  comment,
  adopted: parseAdoptedCommentBody(comment.body, knownAiBodies.value),
})));

/**
 * 等级过滤与忽略状态由详情页持有（review-detail-inline-comments）：
 * AI 意见区与 diff 行内必须看到同一份可见集合，状态放在任一侧都会漂移。
 */
const filter = computed(() => props.aiFilter ?? 'all');
const ignored = computed<ReadonlySet<number>>(() => props.ignoredIds ?? new Set<number>());
/** 忽略后的全集：被忽略的条目退出列表，也退出「共 Y 条」的计数（spec：从计数中移除） */
const aiRemaining = computed(() => aiAll.value.filter((c) => !ignored.value.has(c.id)));
const aiVisible = computed(() => visibleAiComments(aiRemaining.value, { filter: filter.value, ignored: new Set() }));
const filtering = computed(() => filter.value !== 'all' || ignored.value.size > 0);
const aiCountText = computed(() =>
  filtering.value ? `显示 ${aiVisible.value.length} / 共 ${aiRemaining.value.length} 条` : `${aiRemaining.value.length} 条`);
/** AI 意见默认折叠（OPT-01）：摘要条已给出条数与严重度分布，人工评审建议紧随其后 */
const aiExpanded = ref(false);
const aiSummary = computed(() => aiSeveritySummary(aiRemaining.value));
const aiSummaryText = computed(
  () => `严重 ${aiSummary.value.error} · 警告 ${aiSummary.value.warn} · 建议 ${aiSummary.value.info}`,
);

function toggleAi(): void {
  aiExpanded.value = !aiExpanded.value;
}

function setFilter(value: AiSeverityFilter): void {
  emit('ai-filter-change', value);
}

function ignore(c: ReviewComment): void {
  // 关闭针对该条 AI 意见打开的编辑框，避免留下指向已忽略条目的草稿
  if (adoptEditor.value?.id === c.id) adoptEditor.value = null;
  emit('ignore', c);
}

function adopted(c: ReviewComment): boolean {
  return isAiCommentAdopted(c, human.value, myId.value);
}

/**
 * 采纳编辑框（合并原「采纳」「评论」两个入口）：同一时间只开一条；上方只读引用 AI 原文，
 * 下方 `comment` 为可选的采纳评论输入，提交时由 `adoptedCommentBody` 拼接成最终人工评论正文。
 */
const adoptEditor = ref<{ id: number; comment: string } | null>(null);
const adopting = ref(false);

function openAdopt(c: ReviewComment): void {
  if (adopted(c) || props.readonly) return;
  adoptEditor.value = { id: c.id, comment: '' };
}

async function submitAdopt(c: ReviewComment): Promise<void> {
  const editor = adoptEditor.value;
  if (!editor || editor.id !== c.id || adopting.value) return;
  const body = adoptedCommentBody(c.engine, c.body, editor.comment);
  if (!body || !props.adoptComment) return;
  adopting.value = true;
  try {
    // 成功才收起编辑框；失败保留用户输入（详情页的 opError 展示服务端/网络原因）
    if (await props.adoptComment(c, body)) adoptEditor.value = null;
  } finally {
    adopting.value = false;
  }
}

/** 编辑态：同一时间只编辑一条；保存只改正文（锚点是评论的位置身份，不随编辑变化） */
const editingId = ref<number | null>(null);
const editingBody = ref('');
/** 正在编辑已采纳评论时为解析结果：AI 引用只读，编辑框只绑定采纳评论 */
const editingParsed = ref<ParsedAdoptedComment | null>(null);

function canEdit(c: ReviewComment): boolean {
  return canEditComment(c, props.reviewStatus ?? '', myId.value);
}

/** 定位只对带完整锚点的评论开放；整体意见没有可定位的位置 */
function locate(c: ReviewComment): void {
  if (c.path === null || c.line === null) return;
  emit('locate', { path: c.path, line: c.line });
}

function startEdit(c: ReviewComment): void {
  const parsed = parseAdoptedCommentBody(c.body, knownAiBodies.value);
  editingId.value = c.id;
  editingParsed.value = parsed;
  editingBody.value = parsed ? parsed.comment : c.body;
}

function saveEdit(c: ReviewComment): void {
  const parsed = editingParsed.value;
  const body = parsed
    ? buildAdoptedCommentBody(parsed.prefix, parsed.aiBody, editingBody.value)
    : editingBody.value.trim();
  if (!body.trim()) return;
  emit('update', { id: c.id, body });
  editingId.value = null;
  editingParsed.value = null;
}

/** 表单草稿：`{path, line}` 的成形规则只有 `parseAnchorInput` 一处（与既有锚点同一套口径） */
const draftPath = ref<string | null>(null);
const draftLine = ref<number | null>(null);
const draftBody = ref('');
const draftTarget = computed(() => parseAnchorInput({ path: draftPath.value, line: draftLine.value }));
const draftReady = computed(() => draftTarget.value !== null && draftBody.value.trim().length > 0);

/** 提交草稿：只发 path/line/body，作者与 source/engine 由服务端决定（与锚点按钮同一个出口） */
function submitDraft(): void {
  const target = draftTarget.value;
  const body = draftBody.value.trim();
  if (!target || !body) return;
  emit('comment', { path: target.path, line: target.line, body });
  draftPath.value = null;
  draftLine.value = null;
  draftBody.value = '';
}

/** 出现过的引擎名（多个引擎时用「、」连接，不假装只有一个） */
const engines = computed(() => {
  const names = [...new Set(aiAll.value.map((c) => c.engine).filter((e): e is string => !!e))];
  return names.length ? names.join('、') : '未知引擎';
});

function localTime(iso: string): string {
  return new Date(iso).toLocaleString();
}
</script>

<style scoped>
.comments { display: flex; flex-direction: column; gap: 12px; }
.group { border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); padding: 10px; }
.group-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.ai-head-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; }
.ai-summary { color: var(--kb-text-tertiary); font-size: 12px; }
.ai-collapsed-hint { padding: 4px 0 2px; }
.sev-filter { width: 130px; }
.hint { color: var(--kb-text-tertiary); font-size: 12px; margin-bottom: 6px; }
.form { border-top: 1px dashed var(--kb-border); padding: 6px 0 8px; }
.form-row { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
.none { color: var(--kb-text-tertiary); font-size: 12px; }
.item { border-top: 1px dashed var(--kb-border); padding: 6px 0; }
.item.ai { border-left: 3px solid var(--el-color-warning); padding-left: 8px; }
.meta { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.anchor { color: var(--kb-text-secondary); }
.time { color: var(--kb-text-tertiary); }
.body { margin: 4px 0 0; font-family: inherit; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
.adopted-prefix { color: var(--kb-text-secondary); font-size: 12px; margin-top: 4px; }
.adopted-note-label { margin-top: 6px; }
.ai-actions { margin-left: auto; display: flex; gap: 6px; }
.ai-editor { border-top: 1px dashed var(--kb-border); margin-top: 6px; padding-top: 6px; }
/* 采纳编辑框内的 AI 原文引用：只读内容框，与下方可输入的采纳评论明显区分 */
.ai-quote {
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
.edit-input { margin-top: 6px; }
.edit-actions { display: flex; gap: 6px; margin-top: 6px; }
/* 表单件定宽（原内联 width 定值迁移） */
.path-select { width: 100%; }
.line-input { width: 110px; }
</style>
