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
         ⚠ **本实现没有做「点击 diff 行 → 打开输入框」**（简报字面要求的那一条）。原因：约束明令不得
         修改 DiffViewer.vue，而它渲染的行号是 `<span class="ln">`、**既无行级 DOM 锚点也无点击事件**，
         上层覆盖组件拿不到行号 DOM；且其文件头 @click(toggle) 在冒泡路径上，外层再挂行点击代理会与
         折叠开关抢事件。在「不改 DiffViewer」前提下无法干净实现，故退为这份「文件+行号 → 该行评论
         + 写评论输入框」的清单 + 锚点按钮。**已知限制，须写入 T21/T22 文档。** -->
    <div class="group">
      <div class="group-head"><b>逐行评论</b></div>
      <div class="hint">在下面按「文件 + 行号」写行级评论（与 diff 的行号列对应）</div>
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
import { computed } from 'vue';
import type { ReviewComment } from '../api';
import { anchorTargets, commentsAt, splitComments } from '../views/review-view-model';

const props = defineProps<{
  comments: ReviewComment[];
  /** AI 意见区空态的文案：`ai_state='pending'|'unavailable'` 时是**正常业务状态**，不是接口错误 */
  aiEmptyText?: string;
}>();

const emit = defineEmits<{ anchor: [{ path: string; line: number }] }>();

const groups = computed(() => splitComments(props.comments));
const ai = computed(() => groups.value.ai);
const human = computed(() => groups.value.human);
const targets = computed(() => anchorTargets(props.comments));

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
.group { border: 1px solid #eee; border-radius: 4px; padding: 10px; }
.group-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.hint { color: #999; font-size: 12px; margin-bottom: 6px; }
.none { color: #aaa; font-size: 12px; }
.item { border-top: 1px dashed #eee; padding: 6px 0; }
.item.nested { margin-left: 16px; }
.item.ai { border-left: 3px solid #e6a23c; padding-left: 8px; }
.meta { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.anchor { color: #57606a; }
.time { color: #999; }
.body { margin: 4px 0 0; font-family: inherit; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
.anchor-row { border-top: 1px dashed #eee; padding: 6px 0; }
</style>
