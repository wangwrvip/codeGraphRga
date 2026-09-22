<template>
  <div v-if="p" class="detail">
    <div class="head">
      <h2 style="margin: 0">{{ p.name }}</h2>
      <el-tag>{{ p.productSlug }} / {{ p.slug }}</el-tag>
      <StatusBadge :status="p.status" />
      <StatusBadge :status="p.indexStatus" />
    </div>

    <div class="repo-layout">
      <!-- 左主列：最新提交行 + 文件树（GitHub 仓库首页同款结构） -->
      <div class="repo-main">
        <div class="latest-commit">
          <template v-if="latest">
            <b class="author">{{ latest.author }}</b>
            <router-link v-if="latest.message" class="msg" :to="historyUrl" :title="latest.message">{{ firstLine(latest.message) }}</router-link>
            <span class="loc">r{{ latest.revision }} · {{ fmtDate(latest.date) }}</span>
          </template>
          <span v-else class="loc">暂无提交记录（等首次 svn 同步完成）</span>
          <span class="spacer"></span>
          <router-link :to="historyUrl" class="commits-link">{{ commitTotal }} 个提交 →</router-link>
        </div>
        <div class="tree-box">
          <ProjectFileTree :project-id="p.id" :product-slug="p.productSlug" :project-slug="p.slug" />
        </div>
      </div>

      <!-- 右侧栏：项目资料（About 卡）+ 管理操作 + 同步历史 -->
      <aside class="repo-side">
        <h3 class="side-title">项目资料</h3>
        <el-descriptions :column="1" border size="small">
          <el-descriptions-item label="SVN 地址">{{ p.svnUrl }}</el-descriptions-item>
          <el-descriptions-item label="工作目录">{{ p.workdir }}</el-descriptions-item>
          <el-descriptions-item label="revision">{{ p.lastSyncedRev ?? '—' }}</el-descriptions-item>
          <el-descriptions-item label="凭据">{{ p.hasCredentials ? `已配置 ${p.usernameMasked ?? ''}` : '匿名' }}{{ p.hasCert ? ' · CA证书' : '' }}{{ p.hasClientCert ? ' · mTLS客户端证书' : '' }}</el-descriptions-item>
        </el-descriptions>
        <el-alert v-if="p.errorMsg" type="error" :title="p.errorMsg" style="margin-top: 12px" :closable="false" />
        <div v-if="isAdmin" style="margin-top: 12px">
          <el-button size="small" @click="trigger('sync')">同步</el-button>
          <el-button size="small" @click="trigger('reindex')">重建索引</el-button>
        </div>
        <el-collapse style="margin-top: 12px">
          <el-collapse-item :title="`同步历史（${events.length}）`">
            <SyncEventTimeline :events="events" />
          </el-collapse-item>
        </el-collapse>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useRoute } from 'vue-router';
import { api, type CommitItem, type CommitsPage } from '../api';
import type { ProjectViewDto, SyncEventViewDto } from '@kb/shared';
import ProjectFileTree from '../components/ProjectFileTree.vue';
import StatusBadge from '../components/StatusBadge.vue';
import SyncEventTimeline from '../components/SyncEventTimeline.vue';

const route = useRoute();
const id = route.params.id as string;
const p = ref<ProjectViewDto>();
const events = ref<SyncEventViewDto[]>([]);
const isAdmin = ref(false);
/** 最新一条提交（commits 第一页第一条）与全量计数——latest commit 行的数据源 */
const latest = ref<CommitItem | null>(null);
const commitTotal = ref(0);
let timer: ReturnType<typeof setInterval> | undefined;

/** 历史页按 slugs 寻址（与 /browse 同坐标系）；slugs 来自 ProjectViewDto，不另行推导 */
const historyUrl = computed(() => `/history/${p.value?.productSlug ?? ''}/${p.value?.slug ?? ''}`);

async function refresh() {
  p.value = (await api.get(`/projects/${id}`)).data;
  if (isAdmin.value) events.value = (await api.get(`/admin/projects/${id}/events`)).data;
  // 同步后最新提交可能前进：随 5s 轮询一起刷新（一页一条，开销可忽略）
  const page = (await api.get<CommitsPage>(`/projects/${id}/commits`, { params: { page: 1, pageSize: 1 } })).data;
  commitTotal.value = page.total;
  latest.value = page.items[0] ?? null;
}

/** 消息只显示首行（svn log 多行消息在 latest 行里占不下，完整内容在历史页/详情里看） */
function firstLine(msg: string): string {
  return msg.split('\n')[0] ?? '';
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { hour12: false });
}

async function trigger(action: 'sync' | 'reindex') {
  const r = await api.post(`/admin/projects/${id}/${action}`);
  ElMessage.success(`已入队：${r.data.jobId}`);
}
onMounted(async () => {
  isAdmin.value = (await api.get('/auth/me')).data.role === 'admin';
  await refresh();
  timer = setInterval(refresh, 5000);
});
onUnmounted(() => clearInterval(timer));
</script>

<style scoped>
.detail { display: flex; flex-direction: column; gap: 10px; }
.head { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.repo-layout { display: flex; gap: 16px; align-items: flex-start; }
.repo-main { flex: 1; min-width: 0; }
.repo-side { width: 340px; flex: none; }
.side-title { margin: 0 0 8px; font-size: 14px; }
/* GitHub 仓库首页 latest commit 行：一条浅底横条，左作者+消息、右提交总数入口 */
.latest-commit { display: flex; align-items: center; gap: 10px; padding: 8px 12px;
  border: 1px solid #eee; border-bottom: none; border-radius: 4px 4px 0 0; background: #f7f8fa;
  font-size: 13px; min-width: 0; }
.latest-commit .author { flex-shrink: 0; }
.latest-commit .msg { color: #57606a; text-decoration: none; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.latest-commit .msg:hover { color: #0969da; }
.latest-commit .loc { flex-shrink: 0; }
.spacer { flex: 1; }
.commits-link { color: #0969da; text-decoration: none; font-size: 13px; flex-shrink: 0; }
/* 文件树接在 latest 行下面，圆角与横条拼成一块（GitHub 文件列表区同款视觉） */
.tree-box { border: 1px solid #eee; border-radius: 0 0 4px 4px; padding: 8px; max-height: 72vh; overflow: auto; }
/* 窄屏：右栏折到下面，避免横向滚动 */
@media (max-width: 1100px) {
  .repo-layout { flex-direction: column; }
  .repo-side { width: auto; }
}
</style>
