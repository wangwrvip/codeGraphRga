<template>
  <div class="kb-page">
    <PageHeader title="问答" />
    <div class="qa">
      <aside class="side kb-card">
        <el-select v-model="projectId" placeholder="选择项目" :disabled="streaming" data-test="qa-project" @change="onProjectChange">
          <el-option v-for="p in projects" :key="p.id" :label="p.name" :value="p.id" />
        </el-select>
        <el-button type="primary" class="new-session" :disabled="!projectId" data-test="qa-new-session" @click="newSession">
          新建会话
        </el-button>
        <el-empty v-if="projectId && !sessions.length" description="还没有会话" :image-size="60" />
        <div
          v-for="s in sessions" :key="s.id" class="session" :class="{ active: s.id === sessionId }"
          :data-test="`qa-session-${s.id}`" @click="openSession(s.id)"
        >
          <span class="s-title" :title="s.title">{{ displayTitle(s.title) }}</span>
          <el-button link type="danger" class="del" @click.stop="removeSession(s)">删除</el-button>
        </div>
      </aside>

      <div class="main kb-card">
        <div ref="flowEl" class="flow" data-test="qa-flow">
          <el-empty v-if="!turns.length" description="选一个会话继续追问，或新建会话开始提问" />
          <template v-for="(row, i) in turns" :key="i">
            <!-- 用户问句：右侧气泡（纯文本插值，无任何 HTML 注入面） -->
            <div v-if="row.role === 'user'" class="user-row">
              <div class="bubble">{{ row.text }}</div>
            </div>
            <!-- 助手回合：降级横幅 / 纯文本答案 + streaming 光标 / 引用链接 / cached 徽标 / 提示条 -->
            <div v-else class="assistant" :data-test="`qa-answer-${i}`">
              <el-alert
                v-if="row.state.status === 'degraded'" type="warning" :closable="false" show-icon class="note"
                title="模型暂不可用，本回合为纯检索降级结果（点击符号可跳转定位）"
              />
              <div v-if="row.state.status === 'degraded' && row.state.degradedHits.length" class="hits">
                <router-link v-for="h in row.state.degradedHits" :key="`${h.url}#${h.line}`" :to="h.url">
                  {{ h.name }}（{{ h.kind }} · {{ h.path }}:{{ h.line }}）
                </router-link>
              </div>
              <div class="answer">{{ row.state.answerText }}<span v-if="row.state.status === 'streaming'" class="cursor">▍</span></div>
              <div v-if="row.state.citations.length" class="citations">
                <span class="cap">引用：</span>
                <router-link v-for="c in row.state.citations" :key="`${c.url}#${c.line}`" :to="c.url">{{ c.symbol }}:{{ c.line }}</router-link>
              </div>
              <el-tag v-if="row.state.status === 'cached'" type="info" size="small" class="badge">缓存回放</el-tag>
              <el-alert v-for="(n, j) in row.state.notices" :key="j" type="info" :closable="false" class="note" :title="n" />
            </div>
          </template>
        </div>

        <div class="input-row">
          <el-input
            v-model="draft" type="textarea" :autosize="{ minRows: 1, maxRows: 4 }"
            placeholder="输入问题，Enter 发送（Shift+Enter 换行）" :disabled="streaming" data-test="qa-input" @keydown.enter="onEnter"
          />
          <el-button type="primary" :loading="streaming" :disabled="streaming || !draft.trim()" data-test="qa-send" @click="send">
            {{ streaming ? '回答中' : '发送' }}
          </el-button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  api, askQuestion, createQaSession, deleteQaSession, fetchQaSession, listQaSessions,
  type ProjectView, type QaSessionInfo,
} from '../api';
import PageHeader from '../components/PageHeader.vue';
import { applyEvent, createTurn, displayTitle, turnsFromMessages, type QaTurnRow } from './qa-view-model';

const projects = ref<ProjectView[]>([]);
const projectId = ref<number | null>(null);
const sessions = ref<QaSessionInfo[]>([]);
const sessionId = ref<number | null>(null);
const turns = ref<QaTurnRow[]>([]);
const draft = ref('');
const streaming = ref(false);
/** 当前问答流的 abort 句柄：离开页面即中断，不留悬挂连接 */
let abort: AbortController | null = null;

onMounted(async () => {
  try {
    projects.value = (await api.get<ProjectView[]>('/projects')).data;
  } catch {
    ElMessage.error('项目列表加载失败');
  }
});

onBeforeUnmount(() => {
  abort?.abort();
});

async function onProjectChange(): Promise<void> {
  // 切项目 = 换一批会话：未发送的输入保留，会话与对话流必须换掉
  sessionId.value = null;
  turns.value = [];
  sessions.value = [];
  if (!projectId.value) return;
  try {
    sessions.value = await listQaSessions(projectId.value);
  } catch {
    ElMessage.error('会话列表加载失败');
  }
}

async function newSession(): Promise<void> {
  if (!projectId.value) return;
  try {
    const { id } = await createQaSession(projectId.value);
    sessions.value = await listQaSessions(projectId.value);
    await openSession(id);
  } catch {
    ElMessage.error('新建会话失败');
  }
}

/** 切换会话：渲染态直接由落库消息映射（turnsFromMessages），与流式回合同形 */
async function openSession(id: number): Promise<void> {
  if (streaming.value) return; // 流式进行中切走会撕裂正在渲染的回合
  try {
    const { messages } = await fetchQaSession(id);
    sessionId.value = id;
    turns.value = turnsFromMessages(messages);
  } catch {
    ElMessage.error('会话加载失败');
  }
}

async function removeSession(s: QaSessionInfo): Promise<void> {
  if (streaming.value) return;
  try {
    await ElMessageBox.confirm(`确定删除会话「${displayTitle(s.title)}」？删除后对话记录不可恢复。`, '删除会话', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    });
  } catch {
    return; // 用户取消
  }
  try {
    await deleteQaSession(s.id);
    if (sessionId.value === s.id) {
      sessionId.value = null;
      turns.value = [];
    }
    if (projectId.value) sessions.value = await listQaSessions(projectId.value);
  } catch {
    ElMessage.error('删除会话失败');
  }
}

/** Enter 发送 / Shift+Enter 换行；中文输入法选词的回车（isComposing）不发送 */
function onEnter(e: KeyboardEvent): void {
  if (e.isComposing || e.shiftKey) return;
  e.preventDefault();
  void send();
}

async function send(): Promise<void> {
  const question = draft.value.trim();
  if (!question || streaming.value) return;
  if (!projectId.value) {
    ElMessage.warning('请先选择项目');
    return;
  }
  streaming.value = true;
  draft.value = '';
  try {
    // 首问且未选会话：自动建一个——用户不必先点「新建会话」
    if (!sessionId.value) {
      const { id } = await createQaSession(projectId.value);
      sessions.value = await listQaSessions(projectId.value);
      sessionId.value = id;
    }
    turns.value = [...turns.value, { role: 'user', text: question }];
    turns.value = [...turns.value, { role: 'assistant', state: createTurn() }];
    abort = new AbortController();
    await askQuestion(
      projectId.value,
      { sessionId: sessionId.value, question },
      (e) => {
        // 每个事件归约到最后一行（就是本回合）并换引用触发重渲染。
        // turns 可能已不剩对话行（异常路径下被清空）：无尾或尾不是助手回合就丢弃该事件，
        // 绝不在此抛 TypeError——回调抛错会中断 askQuestion 的读取循环，回答中途静默断流
        const i = turns.value.length - 1;
        const last = turns.value[i];
        if (!last || last.role !== 'assistant') return;
        turns.value[i] = { role: 'assistant', state: applyEvent(last.state, e) };
      },
      abort.signal,
    );
    // 首问会把会话标题改成问题截断——刷新列表让标题即时更新
    if (projectId.value) sessions.value = await listQaSessions(projectId.value);
  } catch (err) {
    // 只有流开始**之前**的失败（429 并发超限 / 404 会话不存在 / 网络错误）才走到这里；
    // 流中途的失败由服务端以 error 事件下发，走 onEvent 落进回合提示条，不抛异常
    const i = turns.value.length - 1;
    const last = turns.value[i];
    // turns 可能为空（首问建会话失败发生在任何对话行追加之前）：无回合可修就跳过修复，
    // 但失败提示必须照常弹出，不得被 TypeError 吞掉
    if (last && last.role === 'assistant') {
      if (last.state.answerText === '' && !last.state.notices.length) {
        turns.value = turns.value.slice(0, i); // 一个事件都没到：摘掉空占位回合
      } else {
        // 已收到部分内容：就地终止流式光标并注明中断（cached/degraded 标注保留）
        turns.value[i] = {
          role: 'assistant',
          state: {
            ...last.state,
            status: last.state.status === 'streaming' ? 'done' : last.state.status,
            notices: [...last.state.notices, '连接中断，回答可能不完整'],
          },
        };
      }
    }
    ElMessage.error(err instanceof Error ? err.message : '问答失败，请稍后重试');
  } finally {
    streaming.value = false;
    abort = null;
  }
}

/** 对话流跟随新内容滚到底部（逐 token 追加时用户始终看得到最新句子） */
const flowEl = ref<HTMLElement | null>(null);
watch(turns, () => {
  void nextTick(() => {
    flowEl.value?.scrollTo({ top: flowEl.value.scrollHeight });
  });
}, { deep: true });
</script>

<style scoped>
/* 主体占满视口剩余高度：100vh − 页面上下 padding（24×2）− 页头（标题 28 + 下距 16） */
.qa { display: flex; gap: 16px; height: calc(100vh - 92px); min-height: 420px; }
.side { width: 280px; flex-shrink: 0; display: flex; flex-direction: column; gap: 4px; overflow-y: auto; }
.side :deep(.el-select) { width: 100%; }
.new-session { width: 100%; margin-top: var(--kb-space-2); }
.session { display: flex; align-items: center; gap: 6px; padding: 8px 10px; border-radius: var(--kb-radius-sm); cursor: pointer; }
.session:hover { background: var(--kb-bg-subtle); }
.session.active { background: var(--kb-primary-light-9); }
.s-title { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.del { flex-shrink: 0; }
.main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.flow { flex: 1; overflow-y: auto; padding-right: 4px; }
.user-row { display: flex; justify-content: flex-end; margin: 10px 0; }
.bubble { max-width: 76%; background: var(--kb-primary-light-9); border-radius: var(--kb-radius-md) var(--kb-radius-md) var(--kb-radius-sm) var(--kb-radius-md); padding: 8px 12px; white-space: pre-wrap; word-break: break-word; }
.assistant { margin: 10px 0; }
.answer { white-space: pre-wrap; word-break: break-word; line-height: 1.7; font-size: 14px; }
/* 流式光标：跟随答案尾部闪烁，流结束（done/cached/degraded）即消失 */
.cursor { display: inline-block; margin-left: 2px; animation: blink 1s step-start infinite; color: var(--kb-primary); }
@keyframes blink { 50% { opacity: 0; } }
.citations { margin-top: 6px; display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 13px; }
.citations .cap { color: var(--kb-text-tertiary); }
.hits { margin-top: 6px; display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.badge { margin-top: 6px; }
.note { margin-top: 6px; }
.note.el-alert--info { --el-alert-bg-color: var(--kb-bg-subtle); }
.input-row { display: flex; gap: 8px; align-items: flex-end; padding-top: 10px; border-top: 1px solid var(--kb-border); }
.input-row .el-button { flex-shrink: 0; }
</style>
