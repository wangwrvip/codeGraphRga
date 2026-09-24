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
        <div v-if="canManage" style="margin-top: 12px">
          <el-button size="small" @click="trigger('sync')">同步</el-button>
          <el-button size="small" @click="trigger('reindex')">重建索引</el-button>
        </div>
        <!-- AI 初审设置（admin 与项目管理员）：项目级开关 + 默认引擎。PATCH /admin/projects/:id 后端早已
             支持（此前只能手打 curl），这里补上管理端入口；对既有评审换引擎重跑在评审页。 -->
        <div v-if="canManage" class="ai-settings">
          <div class="ai-settings-title">AI 初审</div>
          <div class="ai-settings-row">
            <span class="loc">启用</span>
            <el-switch v-model="aiCfg.enabled" size="small" />
            <span class="loc">默认引擎</span>
            <el-select v-model="aiCfg.engine" size="small" style="width: 170px">
              <el-option label="llm-rag（平台 LLM + 检索）" value="llm-rag" />
              <el-option label="Claude（claude CLI + codegraph）" value="claude-headless" />
            </el-select>
            <el-button size="small" type="primary" :loading="aiSaving" @click="saveAiCfg">保存</el-button>
          </div>
          <div class="loc ai-settings-hint">默认引擎只对之后的初审生效；已有评审可在评审页换引擎重新初审对比</div>
        </div>
        <!-- 可访问用户白名单（admin 与项目管理员）：范式同 AI 初审设置段；保存按整体替换生效（design §6） -->
        <div v-if="canManage" class="ai-settings">
          <div class="ai-settings-title">可访问用户</div>
          <div style="display: flex; flex-wrap: wrap; gap: 6px">
            <el-tag v-for="u in accessDraft" :key="u.userId" closable size="small" @close="removeAccess(u.userId)">{{ u.username }}</el-tag>
            <span v-if="accessDraft.length === 0" class="loc">未配置（仅管理员可见）</span>
          </div>
          <div class="ai-settings-row" style="margin-top: 6px">
            <el-select v-model="accessPick" filterable remote :remote-method="onSearchAccessUsers" :loading="accessSearching"
              placeholder="搜索用户名添加" size="small" style="width: 170px" clearable>
              <el-option v-for="u in accessOptions" :key="u.id" :label="u.username" :value="u.id" />
            </el-select>
            <el-button size="small" :disabled="!accessPick" @click="addAccess">添加</el-button>
            <el-button size="small" type="primary" :loading="accessSaving" :disabled="!accessDirty" @click="saveAccess">保存</el-button>
          </div>
          <div class="loc ai-settings-hint">保存按整体替换生效：提交的名单即该项目全部可访问用户；移除用户会同时清除其对该项目的订阅</div>
        </div>
        <el-collapse style="margin-top: 12px">
          <el-collapse-item :title="`同步历史（${events.length}）`">
            <SyncEventTimeline :events="events" />
          </el-collapse-item>
        </el-collapse>
      </aside>
    </div>
  </div>
  <!-- 直连越权/不存在项目：统一「项目不存在」空态（替代此前的空白页） -->
  <ProjectNotFound v-else-if="notFound" />
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { useRoute } from 'vue-router';
import { api, getProjectAccess, putProjectAccess, searchAccessUsers, updateProjectAiConfig, type AccessUserOption, type AiEngineName, type CommitItem, type CommitsPage, type ProjectAccessItem } from '../api';
import type { ProjectViewDto, SyncEventViewDto } from '@kb/shared';
import ProjectFileTree from '../components/ProjectFileTree.vue';
import ProjectNotFound from '../components/ProjectNotFound.vue';
import StatusBadge from '../components/StatusBadge.vue';
import SyncEventTimeline from '../components/SyncEventTimeline.vue';

const route = useRoute();
const id = route.params.id as string;
const p = ref<ProjectViewDto>();
/** 项目不存在/无权访问（服务端 404 同形）：置态渲染统一空态并停 5s 轮询 */
const notFound = ref(false);
const events = ref<SyncEventViewDto[]>([]);
const isAdmin = ref(false);
/** 项目管理员判定（project-admin-delegation design §6）：admin ∨ 项目可加载。
 *  p 加载成功 ⇔ GET /projects/:id 过守卫 ⇔ admin ∨ 名单内；404 态 p=undefined 自然无卡。 */
const canManage = computed(() => isAdmin.value || !!p.value);
/** 最新一条提交（commits 第一页第一条）与全量计数——latest commit 行的数据源 */
const latest = ref<CommitItem | null>(null);
const commitTotal = ref(0);
let timer: ReturnType<typeof setInterval> | undefined;

/** 历史页按 slugs 寻址（与 /browse 同坐标系）；slugs 来自 ProjectViewDto，不另行推导 */
const historyUrl = computed(() => `/history/${p.value?.productSlug ?? ''}/${p.value?.slug ?? ''}`);

async function refresh() {
  try {
    p.value = (await api.get(`/projects/${id}`)).data;
  } catch (e) {
    // 404 = 不存在或无权访问（服务端同形）：置 notFound 态并停轮询；其它错误维持既有抛出
    if ((e as { response?: { status?: number } }).response?.status === 404) {
      notFound.value = true;
      p.value = undefined;
      clearInterval(timer);
      timer = undefined;
      return;
    }
    throw e;
  }
  notFound.value = false;
  if (canManage.value) events.value = (await api.get(`/admin/projects/${id}/events`)).data;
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

// —— AI 初审设置（admin 与项目管理员）：项目级开关 + 默认引擎，保存走 PATCH /admin/projects/:id ——
/** 可编辑副本只在**首次**拿到项目行时初始化：refresh() 每 5s 重取 p，直接绑定 p 会在
 *  用户编辑中途被轮询覆盖（服务端值只在保存成功后才应该回来）。 */
const aiCfg = ref({ enabled: false, engine: 'llm-rag' as AiEngineName });
let aiCfgInit = false;
watch(p, (v) => {
  if (!v || aiCfgInit) return;
  aiCfg.value = {
    enabled: v.aiReviewEnabled,
    engine: v.aiEngine === 'claude-headless' ? 'claude-headless' : 'llm-rag',
  };
  aiCfgInit = true;
});
const aiSaving = ref(false);

async function saveAiCfg(): Promise<void> {
  aiSaving.value = true;
  try {
    await updateProjectAiConfig(Number(id), { aiReviewEnabled: aiCfg.value.enabled, aiEngine: aiCfg.value.engine });
    ElMessage.success('AI 初审配置已保存');
  } catch {
    ElMessage.error('保存失败（需要管理员权限）');
  } finally {
    aiSaving.value = false;
  }
}

// —— 可访问用户白名单（admin 与项目管理员，group-project-access）：编辑副本独立拉取一次，
//    独立于 5s 项目轮询（同 aiCfg 防覆盖口径——服务端值只在保存成功后才回来）——
const accessItems = ref<ProjectAccessItem[]>([]);   // 服务端现状（dirty 判定基准）
const accessDraft = ref<ProjectAccessItem[]>([]);   // 本地编辑副本（tag 增删作用于此）
let accessInit = false;
const accessPick = ref<number | null>(null);
const accessOptions = ref<AccessUserOption[]>([]);
const accessSearching = ref(false);
const accessSaving = ref(false);
let accessSearchTimer: ReturnType<typeof setTimeout> | null = null;

const accessDirty = computed(() =>
  accessDraft.value.map((u) => u.userId).join(',') !== accessItems.value.map((u) => u.userId).join(','));

async function loadAccess(): Promise<void> {
  try {
    const r = await getProjectAccess(Number(id));
    accessItems.value = r.users;
    if (!accessInit) {
      accessDraft.value = r.users.map((u) => ({ ...u }));
      accessInit = true;
    }
  } catch {
    // 项目已删（404）等异常：名单段本就 v-if="canManage"，空态即可，不打扰页面
  }
}

/** 选人远程搜索（300ms 防抖，走受限选人端点 GET /admin/projects/:id/access/users——
 *  字段收敛形态，项目管理员可用；UserManageView 的 /admin/users 是另一回事） */
function onSearchAccessUsers(q: string): void {
  if (accessSearchTimer) clearTimeout(accessSearchTimer);
  accessSearchTimer = setTimeout(async () => {
    accessSearching.value = true;
    try {
      accessOptions.value = await searchAccessUsers(Number(id), q.trim());
    } finally {
      accessSearching.value = false;
    }
  }, 300);
}

function addAccess(): void {
  const u = accessOptions.value.find((x) => x.id === accessPick.value);
  if (u && !accessDraft.value.some((d) => d.userId === u.id)) {
    accessDraft.value = [...accessDraft.value, { userId: u.id, username: u.username, addedAt: '' }];
  }
  accessPick.value = null;
}

function removeAccess(userId: number): void {
  accessDraft.value = accessDraft.value.filter((u) => u.userId !== userId);
}

/** 保存 = PUT 全量替换（服务端事务：精确增删 + 级联删订阅 + 审计）；成功后以服务端回显覆盖两份本地态 */
async function saveAccess(): Promise<void> {
  accessSaving.value = true;
  try {
    const r = await putProjectAccess(Number(id), accessDraft.value.map((u) => u.userId));
    accessItems.value = r.users;
    accessDraft.value = r.users.map((u) => ({ ...u }));
    ElMessage.success('可访问用户名单已保存');
  } catch (e) {
    const msg = (e as { response?: { data?: { message?: string } } }).response?.data?.message;
    ElMessage.error(msg || '保存失败（需要管理员权限）');
  } finally {
    accessSaving.value = false;
  }
}

onMounted(async () => {
  isAdmin.value = (await api.get('/auth/me')).data.role === 'admin';
  await refresh();   // 先取项目行：canManage 的「项目可加载」半边依赖 p（404 态 → 无管理卡、不拉名单）
  if (canManage.value) await loadAccess();
  if (!notFound.value) timer = setInterval(refresh, 5000);   // 项目不存在时不再轮询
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
/* AI 初审设置卡：右栏的独立小块（浅底横条与页面其它工具条同款视觉） */
.ai-settings { margin-top: 12px; border: 1px solid #eee; border-radius: 4px; padding: 8px 10px; background: #f7f8fa; }
.ai-settings-title { font-size: 13px; color: #57606a; margin-bottom: 6px; }
.ai-settings .loc { color: #999; font-size: 12px; }
.ai-settings-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ai-settings-hint { margin-top: 6px; }
/* 文件树接在 latest 行下面，圆角与横条拼成一块（GitHub 文件列表区同款视觉） */
.tree-box { border: 1px solid #eee; border-radius: 0 0 4px 4px; padding: 8px; max-height: 72vh; overflow: auto; }
/* 窄屏：右栏折到下面，避免横向滚动 */
@media (max-width: 1100px) {
  .repo-layout { flex-direction: column; }
  .repo-side { width: auto; }
}
</style>
