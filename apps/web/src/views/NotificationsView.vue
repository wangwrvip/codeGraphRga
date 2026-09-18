<template>
  <div>
    <div class="head">
      <h2 style="margin: 0">通知</h2>
      <span style="flex: 1"></span>
      <el-switch v-model="unreadOnly" active-text="只看未读" data-test="unread-only" @change="reload" />
      <el-button :disabled="!page?.unread" :loading="markingAll" @click="markAll">全部已读</el-button>
    </div>

    <el-alert v-if="error" type="error" :title="error" :closable="false" show-icon style="margin-top: 6px" />

    <el-empty v-if="!loading && !(page?.items ?? []).length" description="暂无通知" />

    <!-- 未读高亮：readAt === null 即未读；alert 级另加左侧红条 + 告警标签（见 alertClass/alertTag） -->
    <div v-for="n in page?.items ?? []" :key="n.id" class="item" :class="{ unread: !n.readAt, alert: n.level === 'alert' }"
      :data-test="`note-${n.id}`" @click="open(n)">
      <div class="line">
        <el-tag v-if="n.level === 'alert'" type="danger" size="small" effect="dark">告警</el-tag>
        <b>{{ n.title }}</b>
        <span style="flex: 1"></span>
        <span class="time">{{ new Date(n.createdAt).toLocaleString() }}</span>
        <el-button v-if="!n.readAt" link type="primary" @click.stop="markOne(n.id)">标记已读</el-button>
      </div>
      <div class="body">{{ n.body }}</div>
      <div v-if="n.link" class="link">{{ n.link }}</div>
    </div>

    <el-pagination v-model:current-page="pageNo" :page-size="PAGE_SIZE" :total="page?.total ?? 0"
      layout="prev, pager, next, total" style="margin-top: 10px" @current-change="load" />
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { fetchNotifications, markAllNotificationsRead, markNotificationRead, type NotificationPage, type NotificationView } from '../api';
import { applyRowRead, countUnread } from './notification-list';

/** 服务端 pageSize 钳位上限 100、默认 20；这里取默认值，避免与钳位规则各写一份 */
const PAGE_SIZE = 20;

const router = useRouter();
const pageNo = ref(1);
const unreadOnly = ref(false);
const page = ref<NotificationPage | null>(null);
/**
 * 导航角标的未读数（App.vue 的 el-badge 取值）。与列表同一份派生值：
 * 这里被 `syncRowRead` 同步刷新，用户点开一条后角标立刻跟上，不必等下一次跳转。
 */
const badgeUnread = ref(0);
const loading = ref(false);
const markingAll = ref(false);
const error = ref('');

onMounted(() => {
  void load();
});

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    page.value = await fetchNotifications({ page: pageNo.value, pageSize: PAGE_SIZE, unreadOnly: unreadOnly.value });
    badgeUnread.value = page.value.unread;
  } catch {
    error.value = '通知加载失败';
    page.value = null;
  } finally {
    loading.value = false;
  }
}

function reload(): void {
  pageNo.value = 1;
  void load();
}

/**
 * 点开一条通知：先跳转（link 是站内相对路径；为 null 时只标已读）。
 *
 * 标已读**不 await**：跳转是用户的主目的，把它卡在一次网络往返后面只会显得迟钝；
 * 失败也不弹错（已读是弱语义，用户下次进来角标仍会正确）。真正的失败面由「全部已读」承担。
 *
 * 本地同步走 `applyRowRead`：它**同时**写回该行 `readAt` 并让未读数少 1。
 * 这两件事必须一起做——旧写法只递减页面级 `unread`、不写回行状态，而模板的未读判据与
 * 本函数的守卫都是 `n.readAt`，于是守卫恒真、用户每点一次同一行就再减 1
 * （详见 `notification-list.ts` 的 `applyRowRead` 注释）。
 */
function open(n: NotificationView): void {
  if (n.link) void router.push(n.link);
  if (n.readAt) return;
  void markNotificationRead(n.id)
    .then(() => syncRowRead(n.id))
    .catch(() => undefined);
}

/**
 * 把「某行已读」落到本地列表：换 `items` 引用（触发重渲染）并据行状态重算未读数与角标。
 *
 * 未读数从 `items` **派生**（`countUnread`）而不是独立维护一个计数器：计数器与行状态一旦分头更新
 * 就会再次脱节，而角标来源 `badgeUnread` 也只依赖这份派生值。
 */
function syncRowRead(id: number): void {
  const current = page.value;
  if (!current) return;
  const items = applyRowRead(current.items, id, new Date().toISOString());
  page.value = { ...current, items, unread: countUnread(items) };
  badgeUnread.value = page.value.unread;
}

async function markOne(id: number): Promise<void> {
  try {
    await markNotificationRead(id);
    await load();
  } catch {
    error.value = '标记已读失败';
  }
}

async function markAll(): Promise<void> {
  markingAll.value = true;
  error.value = '';
  try {
    const { updated } = await markAllNotificationsRead();
    ElMessage.success(updated > 0 ? `已标记 ${updated} 条为已读` : '没有未读通知');
    await load();
  } catch {
    error.value = '全部已读失败';
  } finally {
    markingAll.value = false;
  }
}
</script>

<style scoped>
.head { display: flex; align-items: center; gap: 12px; }
.item { padding: 10px 12px; border-bottom: 1px solid #f0f0f0; cursor: pointer; }
.item:hover { background: #fafafa; }
/* 未读：左侧蓝条 + 浅底（与已读行一眼可分） */
.unread { background: #f5f9ff; border-left: 3px solid #409eff; }
/* alert 级：告警不受静默限制（design §3.5），故在收件箱里必须比普通未读更显眼——
   左侧改用红色粗条，与「未读蓝条」在色相上分开，两个维度（读/未读 × info/alert）互不遮蔽 */
.alert { border-left: 3px solid #f56c6c; }
.line { display: flex; align-items: center; gap: 8px; }
.body { color: #606266; font-size: 13px; margin-top: 4px; white-space: pre-wrap; }
.link { color: #409eff; font-size: 12px; margin-top: 4px; }
.time { color: #909399; font-size: 12px; }
</style>
