<template>
  <div class="comments">
    <!-- AI 意见区在前：设计 §6 要求显著标注，避免把机器判定读成人写的结论 -->
    <div class="group">
      <div class="group-head">
        <b>AI 意见</b>
        <el-tag v-if="ai.length" size="small" type="warning">{{ ai.length }} 条</el-tag>
      </div>
      <el-alert v-if="ai.length" type="warning" :closable="false" show-icon
        :title="`以下判定由 AI 生成（${engines}），仅供参考，不代表评审结论`" />
      <div v-if="ai.length === 0" class="none">{{ aiEmptyText }}</div>
      <div v-for="c in ai" :key="c.id" class="item ai">
        <div class="meta">
          <el-tag size="small" type="warning">AI 生成（{{ c.engine || '未知引擎' }}）</el-tag>
          <span v-if="c.path" class="anchor">{{ c.path }}#L{{ c.line }}</span>
          <span v-else class="anchor">整体判定</span>
          <span class="time">{{ localTime(c.createdAt) }}</span>
        </div>
        <pre class="body">{{ c.body }}</pre>
      </div>
    </div>

    <!-- 人工意见区在后 -->
    <div class="group">
      <div class="group-head">
        <b>人工意见</b>
        <el-tag v-if="human.length" size="small">{{ human.length }} 条</el-tag>
      </div>
      <div v-if="human.length === 0" class="none">还没有人工评论</div>
      <div v-for="c in human" :key="c.id" class="item">
        <div class="meta">
          <b>{{ c.authorName || '未知用户' }}</b>
          <span v-if="c.path" class="anchor">{{ c.path }}#L{{ c.line }}</span>
          <span v-else class="anchor">整体评论</span>
          <span class="time">{{ localTime(c.createdAt) }}</span>
        </div>
        <pre class="body">{{ c.body }}</pre>
      </div>
    </div>

    <!-- 逐行锚点面板。
         ⚠ **点击 diff 行本身仍然打不开评论框**（约束不得修改 DiffViewer.vue：它的行号是既无 DOM
         锚点、也无点击事件的 `<span class="ln">`，而文件头的 @click(toggle) 正好在冒泡路径上）。
         但「行级评论」这条路是**通的**：下面的小表单直接给出「文件 + 行号 + 正文」，提交即落成
         {path, line} 锚点，并出现在同一个列表里。
         N-6 之前这里只有一份**从已有人工行级评论派生**的清单 —— 首次使用前恒为空、页面上没有任何
         可点的东西，等于行级评论只能靠裸 REST 写入（tasks.md 4.3 的「前端」一半是死路）。
         要真正做到「点 diff 行打开评论框」，需另开任务允许改 DiffViewer（加行级 DOM 锚点）。 -->
    <div class="group">
      <div class="group-head"><b>逐行评论</b></div>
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
      <div v-if="targets.length === 0" class="none">还没有行级评论</div>
      <div v-for="t in targets" :key="`${t.path}#${t.line}`" class="anchor-row">
        <div class="meta">
          <code>{{ t.path }}</code>
          <span class="anchor">#L{{ t.line }}</span>
          <span class="time">{{ commentsAt(comments, t.path, t.line) }} 条评论</span>
          <el-button link size="small" type="primary" @click="emit('anchor', t)">在这一行写评论</el-button>
        </div>
        <div v-for="c in commentsAt_(t.path, t.line)" :key="c.id" class="item nested" :class="{ ai: c.source === 'ai' }">
          <div class="meta">
            <el-tag v-if="c.source === 'ai'" size="small" type="warning">AI 生成（{{ c.engine || '未知引擎' }}）</el-tag>
            <b v-else>{{ c.authorName || '未知用户' }}</b>
          </div>
          <pre class="body">{{ c.body }}</pre>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ReviewComment } from '../api';
import { anchorTargets, commentsAt, parseAnchorInput, splitComments } from '../views/review-view-model';

const props = defineProps<{
  comments: ReviewComment[];
  /** AI 意见区空态的文案：`ai_state='pending'|'unavailable'` 时是**正常业务状态**，不是接口错误 */
  aiEmptyText?: string;
  /** 变更文件（下拉候选项）。允许为空数组：表单仍可手输路径，见模板里的 allow-create */
  files?: string[];
}>();

const emit = defineEmits<{
  anchor: [{ path: string; line: number }];
  comment: [{ path: string; line: number; body: string }];
}>();

const files = computed(() => props.files ?? []);
const groups = computed(() => splitComments(props.comments));
const ai = computed(() => groups.value.ai);
const human = computed(() => groups.value.human);
const targets = computed(() => anchorTargets(props.comments));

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
  const names = [...new Set(ai.value.map((c) => c.engine).filter((e): e is string => !!e))];
  return names.length ? names.join('、') : '未知引擎';
});

function commentsAt_(path: string, line: number): ReviewComment[] {
  return props.comments.filter((c) => c.path === path && c.line === line);
}

function localTime(iso: string): string {
  return new Date(iso).toLocaleString();
}
</script>

<style scoped>
.comments { display: flex; flex-direction: column; gap: 12px; }
.group { border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); padding: 10px; }
.group-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.hint { color: var(--kb-text-tertiary); font-size: 12px; margin-bottom: 6px; }
.form { border-top: 1px dashed var(--kb-border); padding: 6px 0 8px; }
.form-row { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
.none { color: var(--kb-text-tertiary); font-size: 12px; }
.item { border-top: 1px dashed var(--kb-border); padding: 6px 0; }
.item.nested { margin-left: 16px; }
.item.ai { border-left: 3px solid var(--el-color-warning); padding-left: 8px; }
.meta { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.anchor { color: var(--kb-text-secondary); }
.time { color: var(--kb-text-tertiary); }
.body { margin: 4px 0 0; font-family: inherit; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
.anchor-row { border-top: 1px dashed var(--kb-border); padding: 6px 0; }
/* 表单件定宽（原 style="width: …" 内联迁移） */
.path-select { width: 100%; }
.line-input { width: 110px; }
</style>
