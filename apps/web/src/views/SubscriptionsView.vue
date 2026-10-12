<template>
  <div class="kb-page">
    <PageHeader title="订阅设置" />

    <section class="kb-card section">
      <h4 class="section-title">新增订阅</h4>
      <div class="row">
        <el-select v-model="form.projectId" placeholder="选择项目" class="f-project" data-test="sub-project">
          <el-option v-for="p in projects" :key="p.id" :label="p.name" :value="p.id" />
        </el-select>
        <el-input v-model="form.pathPattern" placeholder="路径 pattern，留空 = 订阅整个项目（例：app/video/**）"
          class="f-pattern" data-test="sub-pattern" />
        <el-button type="primary" :loading="adding" @click="add">添加</el-button>
      </div>
      <div class="hint">pattern 支持 <code>*</code>（不跨目录）与 <code>**</code>（跨目录）；不支持 <code>{ } [ ]</code> 与控制字符。</div>
    </section>

    <section class="kb-card section">
      <h4 class="section-title">投递地址（邮箱）</h4>
      <div v-for="k in VISIBLE_KINDS" :key="k" class="row">
        <span class="kind">{{ CHANNEL_LABELS[k] }}</span>
        <el-input v-model="prefDraft[k]" :placeholder="PREF_PLACEHOLDER[k]" class="f-pref"
          :data-test="`pref-${k}`" />
        <el-button :loading="savingPref === k" @click="savePref(k)">保存</el-button>
        <el-button v-if="prefOf(k)" link type="danger" @click="removePref(k)">清除</el-button>
        <!-- 只展示掩码：完整地址是用户自己填的投递标识，回显单独给出（见下方「当前」一行） -->
        <span v-if="prefOf(k)" class="hint" :data-test="`pref-masked-${k}`">当前：{{ prefOf(k)!.maskedAddress }}</span>
      </div>
      <div class="hint">未配地址的渠道不会收到投递；站内信（通知中心）无论如何都会写入。</div>
    </section>

    <section class="kb-card section">
      <h4 class="section-title">我的订阅</h4>
      <el-table v-loading="loading" :data="subs" data-test="subs">
        <el-table-column prop="projectName" label="项目" width="200" />
        <el-table-column label="产品/项目" width="220">
          <template #default="{ row }">{{ row.productSlug }} / {{ row.projectSlug }}</template>
        </el-table-column>
        <el-table-column label="路径 pattern" min-width="220">
          <template #default="{ row }">{{ row.pathPattern || '（整个项目）' }}</template>
        </el-table-column>
        <el-table-column label="操作" width="100">
          <template #default="{ row }">
            <el-button link type="danger" @click="remove(row.id)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </section>

    <el-alert v-if="error" type="error" :title="error" :closable="false" show-icon class="alert-gap" />
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api';
import {
  CHANNEL_LABELS, addSubscription, deleteNotifyPref, deleteSubscription,
  fetchNotifyPrefs, fetchSubscriptions, putNotifyPref,
  type ChannelKind, type NotifyPref, type ProjectView, type SubscriptionItem,
} from '../api';
import PageHeader from '../components/PageHeader.vue';

/** 服务端企微/钉钉渠道已屏蔽（项目渠道表无 enabled 行），输入框同步隐藏只留邮箱；
 *  后端渠道实现保留不动，恢复投递时把 'wecom'/'dingtalk' 加回本数组即可 */
const VISIBLE_KINDS: ChannelKind[] = ['email'];
const PREF_PLACEHOLDER: Record<ChannelKind, string> = {
  wecom: '企微 userid', dingtalk: '钉钉手机号', email: '邮箱地址',
};

const projects = ref<ProjectView[]>([]);
const subs = ref<SubscriptionItem[]>([]);
const prefs = ref<NotifyPref[]>([]);
const form = reactive<{ projectId: number | null; pathPattern: string }>({ projectId: null, pathPattern: '' });
const prefDraft = reactive<Record<string, string>>({ wecom: '', dingtalk: '', email: '' });
const loading = ref(false);
const adding = ref(false);
const savingPref = ref<string>('');
const error = ref('');

/** 只用于「已有该渠道」的判定与掩码展示；草稿框里始终是用户本次输入 */
function prefOf(k: ChannelKind): NotifyPref | undefined {
  return prefs.value.find((p) => p.kind === k);
}

onMounted(async () => {
  try {
    projects.value = (await api.get<ProjectView[]>('/projects')).data;
  } catch {
    error.value = '项目列表加载失败，无法新增订阅';
  }
  await reload();
});

async function reload(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    // 两个接口互不依赖，并发取；任一失败都会走 catch（订阅页缺一半内容没有意义）
    const [s, p] = await Promise.all([fetchSubscriptions(), fetchNotifyPrefs()]);
    subs.value = s;
    prefs.value = p;
  } catch {
    error.value = '订阅或投递地址加载失败';
    subs.value = [];
    prefs.value = [];
  } finally {
    loading.value = false;
  }
}

async function add(): Promise<void> {
  if (!form.projectId) {
    error.value = '请先选择项目';
    return;
  }
  adding.value = true;
  error.value = '';
  try {
    // pattern 交给服务端校验（非法 → 400 中文错误）；这里不做前端复刻，避免两套规则漂移
    await addSubscription({ projectId: form.projectId, pathPattern: form.pathPattern.trim() || undefined });
    form.pathPattern = '';
    ElMessage.success('已添加订阅');
    await reload();
  } catch (e) {
    error.value = errMsg(e) ?? '添加订阅失败';
  } finally {
    adding.value = false;
  }
}

async function remove(id: number): Promise<void> {
  try {
    await deleteSubscription(id);
    ElMessage.success('已删除订阅');
    await reload();
  } catch {
    error.value = '删除订阅失败';
  }
}

async function savePref(k: ChannelKind): Promise<void> {
  const addr = (prefDraft[k] ?? '').trim();
  if (!addr) {
    error.value = `请填写${CHANNEL_LABELS[k]}地址`;
    return;
  }
  savingPref.value = k;
  error.value = '';
  try {
    await putNotifyPref(k, addr);
    prefDraft[k] = '';
    ElMessage.success(`${CHANNEL_LABELS[k]}地址已保存`);
    await reload();
  } catch {
    error.value = `${CHANNEL_LABELS[k]}地址保存失败`;
  } finally {
    savingPref.value = '';
  }
}

async function removePref(k: ChannelKind): Promise<void> {
  try {
    await deleteNotifyPref(k);
    await reload();
  } catch {
    error.value = `${CHANNEL_LABELS[k]}地址清除失败`;
  }
}

/** 服务端的业务错误消息（400/409 都会带中文 message），取不到就回 undefined 交给调用方兜底 */
function errMsg(e: unknown): string | undefined {
  const m = (e as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
  return typeof m === 'string' ? m : undefined;
}
</script>

<style scoped>
.section { margin-bottom: var(--kb-space-4); }
.section-title { margin: 0 0 var(--kb-space-3); font-size: var(--kb-font-size-section); font-weight: var(--kb-font-weight-section); }
.f-project { width: 260px; }
.f-pattern { width: 420px; max-width: 100%; }
.f-pref { width: 320px; }
.alert-gap { margin-top: var(--kb-space-3); }
.row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.kind { width: 80px; color: var(--kb-text-secondary); }
.hint { color: var(--kb-text-tertiary); font-size: 12px; }
</style>
