<template>
  <div class="kb-page">
    <PageHeader title="代码检索" />
    <div class="kb-filters">
      <el-select v-model="projectId" placeholder="选择项目" class="f-project">
        <el-option v-for="p in projects" :key="p.id" :label="`${p.productSlug} / ${p.slug}`" :value="p.id" />
      </el-select>
      <el-input v-model="q" class="f-query" clearable placeholder="符号名或关键字" @keyup.enter="doSearch" />
      <el-button type="primary" :loading="loading" @click="doSearch">检索</el-button>
    </div>
    <el-tabs v-model="tab" class="tabs-gap">
      <el-tab-pane label="符号" name="symbol" />
      <el-tab-pane label="全文" name="full" />
    </el-tabs>

    <div v-if="!hits.length && !loading" class="kb-card">
      <el-empty description="无结果（先选项目再检索）" />
    </div>
    <div v-else-if="hits.length" class="kb-card">
      <ul class="hits">
        <li v-for="(h, i) in hits" :key="`${h.path}:${h.line}:${i}`">
          <el-tag size="small" type="info">{{ h.kind }}</el-tag>
          <a class="name" href="#" @click.prevent="go(h.url)">{{ h.name }}</a>
          <span class="loc">{{ h.path }}:{{ h.line }}</span>
          <template v-if="tab === 'symbol'">
            <el-button link size="small" @click="showRefs(i, 'callers')">调用者</el-button>
            <el-button link size="small" @click="showRefs(i, 'callees')">被调用</el-button>
          </template>
          <div v-if="expanded === i" class="refs">
            <div v-if="!refs.items.length" class="loc">（无{{ refs.kind === 'callers' ? '调用者' : '被调用' }}）</div>
            <div v-for="(r, j) in refs.items" :key="j">
              <el-tag size="small" type="info">{{ r.kind }}</el-tag>
              <a class="name" href="#" @click.prevent="go(r.url)">{{ r.name }}</a>
              <span class="loc">{{ r.path }}:{{ r.line }}</span>
            </div>
          </div>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, type HitItem, type ProjectView } from '../api';
import PageHeader from '../components/PageHeader.vue';

const router = useRouter();
const projects = ref<ProjectView[]>([]);
const projectId = ref<number>();
const tab = ref<'symbol' | 'full'>('symbol');
const q = ref('');
const loading = ref(false);
const hits = ref<HitItem[]>([]);
const expanded = ref<number | null>(null);
const refs = ref<{ kind: 'callers' | 'callees'; items: HitItem[] }>({ kind: 'callers', items: [] });

onMounted(async () => {
  projects.value = (await api.get('/projects')).data;
});

async function doSearch(): Promise<void> {
  if (!projectId.value || !q.value.trim()) return;
  loading.value = true;
  expanded.value = null;
  try {
    const r = await api.get(`/projects/${projectId.value}/search`, { params: { q: q.value, mode: tab.value, limit: 20 } });
    hits.value = r.data;
  } finally {
    loading.value = false;
  }
}

/** 调用链视图（code-search delta spec：点击"调用者"列出调用位置并可跳源码） */
async function showRefs(idx: number, kind: 'callers' | 'callees'): Promise<void> {
  if (expanded.value === idx && refs.value.kind === kind) { expanded.value = null; return; }
  const name = hits.value[idx].name;
  const r = await api.get(`/projects/${projectId.value}/symbols/${encodeURIComponent(name)}/${kind}`, { params: { limit: 50 } });
  refs.value = { kind, items: r.data };
  expanded.value = idx;
}

/** url 为站内定位链接（/browse/...#L n），直接交给路由 */
function go(url: string): void {
  void router.push(url);
}
</script>

<style scoped>
.f-project { width: 240px; }
.f-query { width: 320px; }
.tabs-gap { margin-top: var(--kb-space-2); }
.hits { list-style: none; margin: 0; padding: 0; }
.hits li { padding: 6px 0; border-bottom: 1px solid var(--kb-border); }
.hits li:last-child { border-bottom: none; }
.name { margin: 0 8px; font-weight: 600; color: var(--kb-link); }
.loc { color: var(--kb-text-tertiary); font-size: 12px; margin: 0 8px; }
.refs { margin: 6px 0 0 24px; }
</style>
