<template>
  <div class="impact">
    <!-- 空态：调用方直接传 null（组件接口允许；接口正常返回时后端已把 NULL 归一为 unavailable） -->
    <el-empty v-if="state === 'empty'" description="暂无影响面数据" :image-size="60" />

    <!-- 降级提示：整份影响面算不出来（含后端合成的「尚未计算」）。省略影响面段落，不报错。 -->
    <el-alert v-else-if="state === 'unavailable'" type="info" :closable="false"
      :title="`影响面不可用：${impact?.reason || '原因未知'}`" />

    <template v-else>
      <div class="head">
        <b>影响面</b>
        <span class="meta">
          {{ counts.files }} 个变更文件 · {{ counts.symbols }} 个符号 · {{ counts.callers }} 个调用方
        </span>
        <el-tag v-if="impact?.level === 'file'" size="small" type="warning">整份文件级</el-tag>
      </div>

      <div v-for="f in files" :key="f.path" class="file">
        <div class="file-head">
          <b>{{ f.path }}</b>
          <el-tag v-if="fileTag(f)" size="small" type="warning" :title="fileTag(f)?.reason">{{ fileTag(f)?.text }}</el-tag>
        </div>

        <div class="section">
          <div class="section-title">变更符号</div>
          <!-- 符号一并带上所在文件与行号，避免同名符号在不同文件间混淆 -->
          <div v-for="(s, i) in f.symbols ?? []" :key="i" class="item">
            <code>{{ s.name }}</code>
            <span class="kind">{{ s.kind }}</span>
            <router-link v-if="!readonly" :to="s.url">{{ s.path }}#L{{ s.line }}</router-link>
            <span v-else class="anchor-text">{{ s.path }}#L{{ s.line }}</span>
            <!-- 「标记不准」本期只落 console，见设计 §10 已知限制（错误反馈闭环属 T22 文档范围） -->
            <el-button v-if="!readonly" link size="small" @click="markInaccurate(f.path, s)">标记不准</el-button>
          </div>
          <div v-if="(f.symbols ?? []).length === 0" class="none">
            {{ f.level === 'file' ? (f.reason ?? '文件级降级，未取到符号') : '无变更符号' }}
          </div>
        </div>

        <div class="section">
          <div class="section-title">调用方</div>
          <div v-for="(c, i) in f.callers ?? []" :key="i" class="item">
            <code>{{ c.name }}</code>
            <span class="kind">{{ c.kind }}</span>
            <router-link v-if="!readonly" :to="c.url">{{ c.path }}#L{{ c.line }}</router-link>
            <span v-else class="anchor-text">{{ c.path }}#L{{ c.line }}</span>
          </div>
          <!-- 空 callers 有两种语义：文件级降级（没取）vs 确实没有。用 callersNote 区分，切勿都写成「无调用方」。 -->
          <div v-if="callersNote(f).empty" class="none">{{ callersNote(f).text }}</div>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { CommitImpact, ImpactFile, ImpactSymbol } from '../api';
import { callersNote, fileTag, panelState, symbolCount } from './impact-rows';

const props = defineProps<{
  impact: CommitImpact | null;
  /** 分享只读模式（review-share-token）：符号/调用方只显示文本，不提供浏览页跳转与反馈按钮 */
  readonly?: boolean;
}>();

const state = computed(() => panelState(props.impact));
const counts = computed(() => (props.impact ? symbolCount(props.impact) : { files: 0, symbols: 0, callers: 0 }));
/** 形状防御：`files` 非数组时不渲染列表（`panelState` 已把这种情况归为 unavailable，
 *  这里兜住 `files` 为真值但非数组（如字符串）时 `v-for` 的行为） */
const files = computed<ImpactFile[]>(() => (Array.isArray(props.impact?.files) ? props.impact.files : []));

/**
 * 「标记不准」：本期**只**打日志，不做任何网络写入与状态变更。
 * 影响面误报（宏/生成代码，设计 §10 已知限制）的反馈闭环属后续任务；
 * 真正落地时会作为审计行写入（见 T22 文档），故此处保留文件路径与符号上下文便于排查。
 */
function markInaccurate(path: string, s: ImpactSymbol): void {
  console.info('[impact] 标记不准（本期仅记录，未上报）', { path, symbol: s.name, line: s.line });
}
</script>

<style scoped>
.impact { border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); padding: 10px; }
.head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.meta { color: var(--kb-text-tertiary); font-size: 12px; }
.file { border-top: 1px dashed var(--kb-border); padding-top: 8px; margin-top: 8px; }
.file-head { display: flex; align-items: center; gap: 8px; }
.section { margin: 6px 0 0 12px; }
.section-title { color: var(--kb-text-secondary); font-size: 12px; margin: 4px 0; }
.item { display: flex; align-items: center; gap: 8px; padding: 2px 0; font-size: 13px; }
.kind { color: var(--kb-text-tertiary); font-size: 12px; }
.anchor-text { color: var(--kb-text-secondary); font-size: 12px; font-family: Menlo, Consolas, monospace; }
.none { color: var(--kb-text-tertiary); font-size: 12px; padding: 2px 0; }
</style>
