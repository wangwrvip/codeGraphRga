<template>
  <div v-if="p" class="detail kb-page">
    <PageHeader :title="p.name">
      <template #actions>
        <el-tag>{{ p.productSlug }} / {{ p.slug }}</el-tag>
        <StatusBadge :status="p.status" />
        <StatusBadge :status="p.indexStatus" />
      </template>
    </PageHeader>

    <!-- project-disable：所有可读者都该看到（**不依赖 canManage**）——数据仍可读，只是不再维护 -->
    <el-alert
      v-if="p.disabledAt"
      type="warning"
      class="gap"
      :closable="false"
      :title="`该项目已停用（${new Date(p.disabledAt).toLocaleDateString('zh-CN')}），已停止轮询与同步；历史、检索与问答仍可读`"
    />

    <div class="repo-layout">
      <!-- 左主列：最新提交行 + 面包屑 + 平铺目录列表（GitHub 仓库首页同款结构），整列一张卡（去内边距让拼块贴边成整卡） -->
      <div class="repo-main">
        <div class="kb-card repo-card">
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
          <!-- 面包屑：首段是项目名（点击回根目录），后续是当前目录的逐级前缀（目录导航，每段都可点） -->
          <div class="crumbs">
            <a class="crumb" @click="gotoCrumb('')">{{ p.name }}</a>
            <template v-for="c in crumbs" :key="c.path">
              <span class="crumb-sep">/</span>
              <a class="crumb" @click="gotoCrumb(c.path)">{{ c.name }}</a>
            </template>
          </div>
          <!-- 当前目录的平铺列表：目录行只改 ?path= 留在本页，文件行跳 /browse -->
          <div class="dir-box">
            <el-alert v-if="dirErr" :title="dirErr" type="warning" show-icon :closable="false" />
            <el-empty v-else-if="dirLoaded && !dirLoading && dirEntries.length === 0" description="目录为空" />
            <DirectoryTable
              v-else
              :entries="dirEntries"
              :loading="dirLoading"
              @open-dir="openDir"
              @open-file="openFile"
              @open-commit="openCommit"
            />
          </div>
        </div>
      </div>

      <!-- 右侧栏：文件树导航 / 项目资料 / 管理操作 / 同步历史 四张卡（卡间距走 .gap） -->
      <aside class="repo-side">
        <!-- 文件树导航：折叠卡，默认收起（收起时不挂载树，省掉一次请求）；展开后按需挂载 -->
        <div class="kb-card tree-nav">
          <el-collapse v-model="treeNavActive">
            <el-collapse-item title="文件树导航" name="tree">
              <ProjectFileTree
                v-if="treeNavOpen"
                :project-id="p.id"
                :product-slug="p.productSlug"
                :project-slug="p.slug"
              />
            </el-collapse-item>
          </el-collapse>
        </div>
        <div class="kb-card gap">
          <h3 class="side-title">项目资料</h3>
          <el-descriptions :column="1" border size="small">
            <el-descriptions-item label="SVN 地址">{{ p.svnUrl }}</el-descriptions-item>
            <el-descriptions-item label="工作目录">{{ p.workdir }}</el-descriptions-item>
            <el-descriptions-item label="revision">{{ p.lastSyncedRev ?? '—' }}</el-descriptions-item>
            <el-descriptions-item label="凭据">{{ p.hasCredentials ? `已配置 ${p.usernameMasked ?? ''}` : '匿名' }}{{ p.hasCert ? ' · CA证书' : '' }}{{ p.hasClientCert ? ' · mTLS客户端证书' : '' }}</el-descriptions-item>
          </el-descriptions>
          <el-alert v-if="p.errorMsg" type="error" :title="p.errorMsg" class="gap" :closable="false" />
        </div>
        <!-- 定制台账入口：所有能读到本项目的用户都可见（读不闸停用；写权限在台账页内收口） -->
        <div class="kb-card gap ledger-entry">
          <h3 class="side-title">定制台账</h3>
          <div class="ledger-entry-row">
            <span class="loc">定制条目 · 代码关联修订</span>
            <el-button size="small" @click="openLedger">打开台账</el-button>
          </div>
        </div>
        <!-- 管理卡（canManage 门控）：同步/重建索引 + AI 初审 + 可访问用户 + 评审人设置 -->
        <div v-if="canManage" class="kb-card gap">
          <!-- project-disable：维护状态（**仅 admin**）。项目管理员不得停用（后端 INFRA_FIELDS 403） -->
          <div v-if="isAdmin" class="ai-settings">
            <div class="ai-settings-title">维护状态</div>
            <div class="ai-settings-row">
              <span class="loc">{{ p.disabledAt ? '已停用' : '运行中' }}</span>
              <el-button v-if="!p.disabledAt" size="small" type="warning" :loading="disableSaving" @click="disableProject">停用</el-button>
              <el-button v-else size="small" type="primary" :loading="disableSaving" @click="restoreProject">恢复</el-button>
            </div>
            <div class="loc ai-settings-hint">停用 = 停止轮询、hook 唤醒、手动触发与评审超时提醒；数据与历史保留，恢复后一个对账周期内自动恢复</div>
          </div>
          <!-- SVN 凭据更换（**仅 admin**，后端 INFRA_FIELDS 对项目管理员 403）：年度轮换入口，
               PATCH credentials 合并语义（只换证书不掉用户名密码），下一轮同步自动生效 -->
          <div v-if="isAdmin" class="ai-settings">
            <div class="ai-settings-title">SVN 凭据</div>
            <div class="ai-settings-row">
              <span class="loc">{{ p.hasCredentials ? `已配置 ${p.usernameMasked ?? ''}` : '匿名' }}{{ p.hasCert ? ' · CA证书' : '' }}{{ p.hasClientCert ? ' · mTLS客户端证书' : '' }}</span>
              <el-button size="small" @click="credDialogVisible = true">更换凭据</el-button>
            </div>
            <div class="loc ai-settings-hint">合并更新：只填要换的字段，留空保持不变；凭据/证书每年轮换时从这里重交即可，无需重启</div>
          </div>
          <div>
            <el-button size="small" :disabled="!!p.disabledAt" @click="trigger('sync')">同步</el-button>
            <el-button size="small" :disabled="!!p.disabledAt" @click="trigger('reindex')">重建索引</el-button>
          </div>
          <!-- AI 初审设置（admin 与项目管理员）：项目级开关 + 默认引擎。PATCH /admin/projects/:id 后端早已
               支持（此前只能手打 curl），这里补上管理端入口；对既有评审换引擎重跑在评审页。 -->
          <div v-if="canManage" class="ai-settings">
            <div class="ai-settings-title">AI 初审</div>
            <div class="ai-settings-row">
              <span class="loc">启用</span>
              <el-switch v-model="aiCfg.enabled" size="small" />
              <span class="loc">默认引擎</span>
              <el-select v-model="aiCfg.engine" size="small" class="engine-select">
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
            <div class="chip-row">
              <el-tag v-for="u in accessDraft" :key="u.userId" closable size="small" @close="removeAccess(u.userId)">{{ u.username }}</el-tag>
              <span v-if="accessDraft.length === 0" class="loc">未配置（仅管理员可见）</span>
            </div>
            <div class="ai-settings-row row-gap-sm">
              <el-select v-model="accessPick" filterable remote :remote-method="onSearchAccessUsers" :loading="accessSearching"
                placeholder="搜索用户名添加" size="small" class="pick-select" clearable>
                <el-option v-for="u in accessOptions" :key="u.id" :label="u.username" :value="u.id" />
              </el-select>
              <el-button size="small" :disabled="!accessPick" @click="addAccess">添加</el-button>
              <el-button size="small" type="primary" :loading="accessSaving" :disabled="!accessDirty" @click="saveAccess">保存</el-button>
            </div>
            <div class="loc ai-settings-hint">保存按整体替换生效：提交的名单即该项目全部可访问用户；移除用户会同时清除其对该项目的订阅</div>
          </div>
          <!-- 自动评审（admin 与项目管理员，review-config-ui）：触发开关 + 评审/升级时限。
               PATCH /admin/projects/:id 后端早已支持（此前只能手打 curl），与 AI 初审同范式
               （draft + 保存），补上评审链路唯一缺的管理端入口。 -->
          <div v-if="canManage" class="ai-settings">
            <div class="ai-settings-title">自动评审</div>
            <div class="ai-settings-row">
              <span class="loc">启用</span>
              <el-switch v-model="rvCfg.autoReview" size="small" />
              <span class="loc">评审时限(小时)</span>
              <el-input-number v-model="rvCfg.reviewTimeoutHours" :min="1" size="small" controls-position="right" class="priority-input" />
              <span class="loc">升级时限(小时)</span>
              <el-input-number v-model="rvCfg.reviewEscalateHours" :min="1" size="small" controls-position="right" class="priority-input" />
              <el-button size="small" type="primary" :loading="rvSaving" @click="saveRvCfg">保存</el-button>
            </div>
            <div class="loc ai-settings-hint">开启后新提交自动建评审并按路由/默认名单指派；已有提交不追溯，可在历史页手动加入。时限留空用默认（升级时限留空时与评审时限相同）</div>
          </div>
          <!-- 评审人设置（admin 与项目管理员，multi-reviewer-consensus）：上半默认名单整体保存，
               下半路由规则整体替换；服务端中文校验错误直接展示 -->
          <div v-if="canManage" class="ai-settings">
            <div class="ai-settings-title">评审人设置</div>
            <div class="loc">默认评审人（新评审未命中路由时回落到这份名单）</div>
            <div class="chip-row">
              <el-tag v-for="u in reviewerDraft" :key="u.id" closable size="small" @close="removeReviewer(u.id)">{{ usernameOf(u.id) }}</el-tag>
              <span v-if="reviewerDraft.length === 0" class="loc">未配置</span>
            </div>
            <div class="ai-settings-row row-gap-sm">
              <el-select v-model="reviewerPick" filterable remote :remote-method="onSearchAccessUsers" :loading="accessSearching"
                placeholder="搜索用户名添加" size="small" class="pick-select" clearable>
                <el-option v-for="u in reviewerOptions" :key="u.id" :label="u.username" :value="u.id" />
              </el-select>
              <el-button size="small" :disabled="!reviewerPick" @click="addReviewer">添加</el-button>
              <el-button size="small" type="primary" :loading="reviewerSaving" :disabled="!reviewerDirty" @click="saveReviewers">保存名单</el-button>
            </div>
            <div class="loc row-gap-sm">路由规则（可选；priority 越小越优先，首条命中全员指派）</div>
            <div v-for="(r, i) in routeDraft" :key="i" class="ai-settings-row row-gap-xs">
              <el-input v-model="r.pattern" placeholder="app/video/**" size="small" class="pattern-input" />
              <el-select v-model="r.ids" multiple filterable placeholder="评审人" size="small" class="reviewer-select">
                <el-option v-for="u in reviewerOptions" :key="u.id" :label="u.username" :value="u.id" />
              </el-select>
              <el-input-number v-model="r.priority" :min="1" size="small" controls-position="right" class="priority-input" />
              <el-button size="small" text type="danger" @click="routeDraft.splice(i, 1)">删除</el-button>
            </div>
            <div class="ai-settings-row row-gap-xs">
              <el-button size="small" @click="routeDraft.push({ pattern: '', ids: [], priority: 100 })">加规则</el-button>
              <el-button size="small" type="primary" :loading="routesSaving" @click="saveRoutes">保存路由（整体替换）</el-button>
            </div>
            <div class="loc ai-settings-hint">保存后名单/路由里的评审人自动订阅本项目动态；用户自建的订阅不会被移除</div>
          </div>
        </div>
        <!-- 同步历史卡：折叠面板承载时间线 -->
        <div class="kb-card gap">
          <el-collapse>
            <el-collapse-item :title="`同步历史（${events.length}）`">
              <SyncEventTimeline :events="events" />
            </el-collapse-item>
          </el-collapse>
        </div>
      </aside>
    </div>
    <CredentialsUpdateDialog v-model="credDialogVisible" :project-id="p.id" :has-credentials="p.hasCredentials" @updated="refresh" />
  </div>
  <!-- 直连越权/不存在项目：统一「项目不存在」空态（替代此前的空白页） -->
  <div v-else-if="notFound" class="kb-page"><ProjectNotFound /></div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useRoute, useRouter } from 'vue-router';
import { api, getProjectAccess, getReviewRoutes, putProjectAccess, putReviewRoutes, searchAccessUsers, setProjectDisabled, updateProjectAiConfig, updateProjectDefaultReviewers, updateProjectReviewConfig, type AccessUserOption, type AiEngineName, type CommitItem, type CommitsPage, type ProjectAccessItem, type TreeResp } from '../api';
import type { ProjectViewDto, SyncEventViewDto } from '@kb/shared';
import CredentialsUpdateDialog from '../components/CredentialsUpdateDialog.vue';
import DirectoryTable, { type DirectoryEntry } from '../components/DirectoryTable.vue';
import PageHeader from '../components/PageHeader.vue';
import ProjectFileTree from '../components/ProjectFileTree.vue';
import { normalizeProjectPath } from '../components/ProjectFileTree.vue';
import ProjectNotFound from '../components/ProjectNotFound.vue';
import StatusBadge from '../components/StatusBadge.vue';
import SyncEventTimeline from '../components/SyncEventTimeline.vue';

const route = useRoute();
const router = useRouter();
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

// —— 平铺目录（GitHub 仓库首页同款）：当前目录由 ?path= 查询参数维护 ——
// 路径坐标系与浏览页的路由路径参数不同（那边是路由参数、这边是 query），但都归一到
// 「项目相对路径」这一唯一坐标系（normalizeProjectPath），/tree 的 path 参数同形。
/** 当前目录（项目相对路径，规范形）：缺省 = 根目录 */
const currentPath = computed(() => normalizeProjectPath(String(route.query.path ?? '')));
/** 面包屑分段：每段带累计前缀；根目录只有首段（项目名），不产生空目录链接 */
const crumbs = computed(() => {
  const parts = currentPath.value.split('/').filter(Boolean);
  return parts.map((name, i) => ({
    name,
    path: parts.slice(0, i + 1).join('/'),
  }));
});

const dirEntries = ref<DirectoryEntry[]>([]);
const dirLoading = ref(false);
/** 已成功加载过至少一次：区分「还没取到」与「确实是空目录」。
 *  首次渲染时 dirLoading 初值 false、dirEntries 为空，若只用 !dirLoading 判空，
 *  会在骨架屏出现前先闪一下「目录为空」（目录其实非空，只是还没取到）。 */
const dirLoaded = ref(false);
const dirErr = ref('');
/** 异步加载序号：切目录/同步前进时丢弃过期响应（与 BrowseView 的 loadSeq 同款竞态守卫） */
let dirSeq = 0;
/** 已加载的 (目录, 同步修订) 组合：两者都没变就不重复请求（5s 轮询期间 /tree 静默） */
let loadedPath: string | null = null;
let loadedRev: number | null = null;

/** 拉取当前目录条目：path 或 lastSyncedRev 变化才重拉，其余直接返回（不发请求） */
async function loadDir(): Promise<void> {
  const path = currentPath.value;
  const rev = p.value?.lastSyncedRev ?? null;
  if (path === loadedPath && rev === loadedRev) return;
  loadedPath = path;
  loadedRev = rev;

  const seq = ++dirSeq;
  dirLoading.value = true;
  dirErr.value = '';
  try {
    const r = await api.get<TreeResp>(`/projects/${id}/tree`, { params: { path } });
    if (seq !== dirSeq) return;
    dirEntries.value = [
      ...r.data.dirs.map((d): DirectoryEntry => ({
        name: d, kind: 'dir', lastCommit: r.data.dirLastCommits?.[d] ?? null,
      })),
      ...r.data.files.map((f): DirectoryEntry => ({
        name: f.name, kind: 'file', size: f.size, lastCommit: f.lastCommit ?? null,
      })),
    ];
    dirLoaded.value = true;   // 成功取回后才算「已加载」（失败分支走 el-alert，不进空态）
  } catch {
    if (seq !== dirSeq) return;
    dirEntries.value = [];
    dirErr.value = '目录加载失败';
  } finally {
    if (seq === dirSeq) dirLoading.value = false;
  }
}

// 目录的两个重拉触发源：切目录（?path= 变）与同步前进（lastSyncedRev 变）。
// 两者都进 loadDir()，其内部的 loadedPath/loadedRev 比对挡住重复请求。
watch(() => route.query.path, () => void loadDir());
watch(() => p.value?.lastSyncedRev, () => void loadDir());

/** 目录行：只改 ?path=（留在详情页），不跳走。query **展开**而非覆盖——
 *  将来详情页加了别的 query 参数（如 ?tab=review）不能被这一跳冲掉。 */
function openDir(name: string): void {
  const next = normalizeProjectPath(currentPath.value ? `${currentPath.value}/${name}` : name);
  void router.push({ path: route.path, query: { ...route.query, path: next } });
}

/** 面包屑跳转：首段（项目名）传空串回根目录（URL 更干净）。
 *  回根目录只清 path 这一个键（path 写 undefined，vue-router 的 stringifyQuery 会剔除它），
 *  其它 query 参数原样保留——不能整个 query 换掉。 */
function gotoCrumb(path: string): void {
  void router.push({ path: route.path, query: { ...route.query, path: path || undefined } });
}

/** 文件行：跳浏览页看全文（浏览页路径是路由参数，与本页的 ?path= 是两套语义） */
function openFile(name: string): void {
  const full = normalizeProjectPath(currentPath.value ? `${currentPath.value}/${name}` : name);
  void router.push({ path: `/browse/${p.value!.productSlug}/${p.value!.slug}/${full}` });
}

/** 点击提交信息跳整修订 diff，不附加 path 过滤（与浏览页 openCommit 同口径） */
function openCommit(revision: number): void {
  void router.push({ path: `/diff/${p.value!.productSlug}/${p.value!.slug}`, query: { rev: revision } });
}

/** 定制台账：项目维度的可写台账（条目 CRUD + CSV 导入 + 修订关联） */
function openLedger(): void {
  void router.push(`/projects/${p.value!.id}/customizations`);
}

/** 文件树导航卡：折叠项集合（element-plus 非 accordion 模式下 v-model 是数组） */
const treeNavActive = ref<string[]>([]);
/** 是否已展开过：展开后才挂载树组件（收起态不发树请求） */
const treeNavOpen = ref(false);
watch(treeNavActive, (v) => {
  if (v.includes('tree')) treeNavOpen.value = true;
});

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
  // 当前目录条目：随轮询一起刷新（loadDir 内部按 path + lastSyncedRev 比对，没变就不发请求）
  await loadDir();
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

// —— SVN 凭据更换（仅 admin，INFRA_FIELDS）：年度轮换入口，对话框在模板尾部挂载 ——
const credDialogVisible = ref(false);

// —— 维护状态（project-disable）：停用/恢复（**仅 admin**，后端 PATCH 对项目管理员 403）——
const disableSaving = ref(false);

/** 停用：原因可选（≤200 字符）；取消即放弃，不发请求 */
async function disableProject(): Promise<void> {
  let reason = '';
  try {
    const r = await ElMessageBox.prompt('停用原因（可选，仅记录进审计）', '停用项目', {
      inputPlaceholder: '停用原因（可选，仅记录进审计）',
      inputValidator: (v: string) => !v || v.length <= 200 || '最多 200 字符',
      confirmButtonText: '停用',
      cancelButtonText: '取消',
    });
    reason = (r.value ?? '').trim();
  } catch {
    return;   // 取消
  }
  disableSaving.value = true;
  try {
    await setProjectDisabled(Number(id), true, reason || undefined);
    ElMessage.success('已停用：不再轮询与同步');
    await refresh();
  } catch {
    ElMessage.error('停用失败（需要管理员权限）');
  } finally {
    disableSaving.value = false;
  }
}

/** 恢复：说明「一个对账周期内自动恢复轮询；停用期间积累的提交会作为一批处理」 */
async function restoreProject(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '恢复后一个对账周期内自动恢复轮询；停用期间积累的提交会作为一批处理（可能一次性产生较多通知与评审）。',
      '恢复项目',
      { confirmButtonText: '恢复', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  disableSaving.value = true;
  try {
    await setProjectDisabled(Number(id), false);
    ElMessage.success('已恢复：一个对账周期内自动恢复轮询');
    await refresh();
  } catch {
    ElMessage.error('恢复失败（需要管理员权限）');
  } finally {
    disableSaving.value = false;
  }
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

// —— 自动评审设置（admin 与项目管理员，review-config-ui）：触发开关 + 时限，同 aiCfg 防轮询覆盖口径 ——
const rvCfg = ref<{ autoReview: boolean; reviewTimeoutHours: number | null; reviewEscalateHours: number | null }>({
  autoReview: false,
  reviewTimeoutHours: null,
  reviewEscalateHours: null,
});
let rvCfgInit = false;
watch(p, (v) => {
  if (!v || rvCfgInit) return;
  rvCfg.value = {
    autoReview: v.autoReview,
    reviewTimeoutHours: v.reviewTimeoutHours,
    reviewEscalateHours: v.reviewEscalateHours,
  };
  rvCfgInit = true;
});
const rvSaving = ref(false);

async function saveRvCfg(): Promise<void> {
  rvSaving.value = true;
  try {
    // ?? null：el-input-number 清空时可能给出 undefined，显式转 null 才表达「清除项目级覆盖、回落全局默认」
    await updateProjectReviewConfig(Number(id), {
      autoReview: rvCfg.value.autoReview,
      reviewTimeoutHours: rvCfg.value.reviewTimeoutHours ?? null,
      reviewEscalateHours: rvCfg.value.reviewEscalateHours ?? null,
    });
    ElMessage.success('自动评审配置已保存');
  } catch {
    ElMessage.error('保存失败（需要管理员权限）');
  } finally {
    rvSaving.value = false;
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
      reviewerOptions.value = accessOptions.value;   // 评审人卡选人共用同一次受限搜索结果（brief 二选一：改动更小的落法）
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

// —— 默认评审人名单 ——
interface ReviewerDraftItem { id: number }
// username 可选（brief 原文为必有）：reviewerBase 的两条写入路径（initReviewerDraft/saveReviewers）都只落 {id}，
// usernameOf 对它本就走 ?.username 缺失即回落 accessItems——收紧成必有反而过不了 vue-tsc strict。
const reviewerBase = ref<Array<{ id: number; username?: string }>>([]);   // 现状（dirty 基准 + usernameOf 来源）
const reviewerDraft = ref<ReviewerDraftItem[]>([]);
const reviewerPick = ref<number | null>(null);
const reviewerOptions = ref<Array<{ id: number; username: string }>>([]);
const reviewerSaving = ref(false);
const reviewerDirty = computed(() =>
  reviewerDraft.value.map((u) => u.id).join(',') !== reviewerBase.value.map((u) => u.id).join(','));

function initReviewerDraft(): void {
  const ids: number[] = (p.value?.defaultReviewerIds as number[] | null | undefined) ?? [];
  if (reviewerDraft.value.length === 0 && reviewerBase.value.length === 0 && ids.length > 0) {
    reviewerDraft.value = ids.map((id) => ({ id }));
    reviewerBase.value = ids.map((id) => ({ id }));
  }
}
function addReviewer(): void {
  const u = reviewerOptions.value.find((x) => x.id === reviewerPick.value);
  if (u && !reviewerDraft.value.some((d) => d.id === u.id)) reviewerDraft.value = [...reviewerDraft.value, { id: u.id }];
  reviewerPick.value = null;
}
function removeReviewer(id: number): void {
  reviewerDraft.value = reviewerDraft.value.filter((u) => u.id !== id);
}
async function saveReviewers(): Promise<void> {
  reviewerSaving.value = true;
  try {
    await updateProjectDefaultReviewers(Number(id), reviewerDraft.value.map((u) => u.id));
    reviewerBase.value = reviewerDraft.value.map((u) => ({ ...u }));
    ElMessage.success('默认评审人名单已保存');
  } catch (e) {
    ElMessage.error(errMsg(e, '保存失败（需要项目管理员权限）'));
  } finally {
    reviewerSaving.value = false;
  }
}

// —— 路由规则 ——
interface RouteDraftRow { pattern: string; ids: number[]; priority: number }
const routeDraft = ref<RouteDraftRow[]>([]);
const routesSaving = ref(false);

async function loadRoutes(): Promise<void> {
  try {
    const routes = await getReviewRoutes(Number(id));
    routeDraft.value = routes.map((r) => ({ pattern: r.pattern, ids: [...r.reviewerIds], priority: r.priority }));
    // 已在规则里的成员并入选人池（受限选人只按搜索拉取，覆盖不了存量 id）；不并入名单 dirty 基准，避免路由含名单外成员时进页即假脏（task 4.2 审查 F1）
    for (const r of routes) {
      for (const uid of r.reviewerIds) {
        if (!reviewerOptions.value.some((u) => u.id === uid)) reviewerOptions.value = [...reviewerOptions.value, { id: uid, username: `#${uid}` }];
      }
    }
  } catch { /* 路由读不到（异常态）不影响名单段 */ }
}
async function saveRoutes(): Promise<void> {
  routesSaving.value = true;
  try {
    const saved = await putReviewRoutes(Number(id), routeDraft.value
      .filter((r) => r.pattern.trim() !== '' && r.ids.length > 0)
      .map((r) => ({ pattern: r.pattern.trim(), reviewerIds: [...new Set(r.ids)], priority: r.priority })));
    routeDraft.value = saved.map((r) => ({ pattern: r.pattern, ids: [...r.reviewerIds], priority: r.priority }));
    ElMessage.success('路由规则已保存（整体替换）');
  } catch (e) {
    ElMessage.error(errMsg(e, '保存失败（pattern 校验/评审人存在性未通过）'));
  } finally {
    routesSaving.value = false;
  }
}

const usernameOf = (uid: number): string =>
  reviewerOptions.value.find((u) => u.id === uid)?.username
  ?? reviewerBase.value.find((u) => u.id === uid)?.username
  ?? accessItems.value.find((u) => u.userId === uid)?.username
  ?? `#${uid}`;

/** 服务端中文错误统一取 response.data.message（仓内 saveAccess 同款） */
function errMsg(e: unknown, fallback: string): string {
  return (e as { response?: { data?: { message?: string } } }).response?.data?.message || fallback;
}

onMounted(async () => {
  isAdmin.value = (await api.get('/auth/me')).data.role === 'admin';
  await refresh();   // 先取项目行：canManage 的「项目可加载」半边依赖 p（404 态 → 无管理卡、不拉名单）
  if (canManage.value) await loadAccess();
  if (canManage.value) {
    initReviewerDraft();      // p 已就绪，从回显初始化名单
    reviewerOptions.value = accessDraft.value.map((u) => ({ id: u.userId, username: u.username }));
    await loadRoutes();
  }
  if (!notFound.value) timer = setInterval(refresh, 5000);   // 项目不存在时不再轮询
});
onUnmounted(() => clearInterval(timer));
</script>

<style scoped>
.detail { display: flex; flex-direction: column; }
.repo-layout { display: flex; gap: 16px; align-items: flex-start; }
.repo-main { flex: 1; min-width: 0; }
.repo-side { width: 340px; flex: none; }
.side-title { margin: 0 0 8px; font-size: 14px; }
.ledger-entry-row { display: flex; align-items: center; gap: 8px; }
.ledger-entry-row .loc { color: var(--kb-text-tertiary); font-size: 12px; flex: 1 1 0; }
.ledger-entry-row .el-button { flex: none; }
/* 左列仓库卡去内边距：latest 行与文件树拼块贴边成整卡（溢出裁出圆角） */
.kb-card.repo-card { padding: 0; overflow: hidden; }
/* 分区间距（原内联 margin-top:12px 迁移） */
.gap { margin-top: var(--kb-space-3); }
/* chip 行（原内联 display:flex、flex-wrap:wrap、gap:6px 迁移） */
.chip-row { display: flex; flex-wrap: wrap; gap: var(--kb-space-2); }
/* ai-settings 内行距（原内联 margin-top:6px/4px/8px 迁移） */
.row-gap-sm { margin-top: var(--kb-space-2); }
.row-gap-xs { margin-top: var(--kb-space-1); }
/* 表单件定宽（原内联 width 定值迁移） */
.engine-select { width: 170px; }
.pick-select { width: 170px; }
.pattern-input { width: 200px; }
.reviewer-select { width: 220px; }
.priority-input { width: 90px; }
/* GitHub 仓库首页 latest commit 行：一条浅底横条，左作者+消息、右提交总数入口 */
.latest-commit { display: flex; align-items: center; gap: 10px; padding: 8px 12px;
  border: 1px solid var(--kb-border); border-bottom: none; border-radius: var(--kb-radius-lg) var(--kb-radius-lg) 0 0; background: var(--kb-bg-subtle);
  font-size: 13px; min-width: 0; }
.latest-commit .author { flex-shrink: 0; }
.latest-commit .msg { color: var(--kb-text-secondary); text-decoration: none; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.latest-commit .msg:hover { color: var(--kb-link); }
.latest-commit .loc { flex-shrink: 0; }
.spacer { flex: 1; }
.commits-link { color: var(--kb-link); text-decoration: none; font-size: 13px; flex-shrink: 0; }
/* AI 初审设置块：管理卡内的浅底小块（与页面其它工具条同款视觉） */
.ai-settings { margin-top: 12px; border: 1px solid var(--kb-border); border-radius: var(--kb-radius-sm); padding: 8px 10px; background: var(--kb-bg-subtle); }
.ai-settings-title { font-size: 13px; color: var(--kb-text-secondary); margin-bottom: 6px; }
.ai-settings .loc { color: var(--kb-text-tertiary); font-size: 12px; }
.ai-settings-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ai-settings-hint { margin-top: 6px; }
/* 面包屑：横条拼块（与 latest 行、目录列表同宽），段间用 / 分隔 */
.crumbs { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px; padding: 6px 12px;
  border-left: 1px solid var(--kb-border); border-right: 1px solid var(--kb-border);
  border-bottom: 1px solid var(--kb-border); font-size: 13px; }
.crumb { color: var(--kb-link); text-decoration: none; cursor: pointer; }
.crumb:hover { text-decoration: underline; }
.crumb-sep { color: var(--kb-text-tertiary); }
/* 目录列表区：贴底圆角（与上方两块拼成整卡）；限高 80vh 并内滚——
   条目多时目录列表自己在框内滚动，不把整页撑出屏幕（与浏览页 .pane 的 80vh 同口径）。
   **顶部不留内边距**：滚动容器有顶部 padding 时，吸顶表头只能贴到 padding 内沿，
   上方那条 padding 会露出从下面滚过去的行（crumbs 与表头之间「缝隙透行」）。 */
.dir-box { border-left: 1px solid var(--kb-border); border-right: 1px solid var(--kb-border);
  border-bottom: 1px solid var(--kb-border); border-radius: 0 0 var(--kb-radius-lg) var(--kb-radius-lg);
  padding: 0 8px 8px;
  max-height: 80vh; overflow-y: auto; overscroll-behavior: contain; }
/* 右栏文件树导航卡：独立成卡（完整圆角），只负责边框/内边距/圆角；
   max-height/overflow 全交给组件内 .tree-scroll，避免嵌套滚动 */
.tree-nav { border: 1px solid var(--kb-border); border-radius: var(--kb-radius-lg); padding: 8px; }
/* 窄屏：右栏折到下面，避免横向滚动 */
@media (max-width: 1100px) {
  .repo-layout { flex-direction: column; }
  .repo-side { width: auto; }
}
</style>
