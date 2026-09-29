<template>
  <div class="kb-page">
    <PageHeader title="个人设置">
      <template #actions>
        <el-button type="primary" :loading="creating" data-test="create-token" @click="openCreate">生成令牌</el-button>
      </template>
    </PageHeader>

    <el-alert v-if="error" type="error" :title="error" :closable="false" show-icon class="alert-gap" />

    <div v-if="!loading && !tokens.length" class="kb-card">
      <el-empty description="还没有访问令牌" />
    </div>

    <!-- 吊销后的行灰显（.revoked），仍保留在列表里供追溯；在用令牌不动 -->
    <div v-if="tokens.length" class="kb-card">
      <div v-for="t in tokens" :key="t.id" class="item" :class="{ revoked: !!t.revokedAt }" :data-test="`token-${t.id}`">
        <div class="line">
          <b>{{ t.name }}</b>
          <el-tag v-if="t.revokedAt" type="info" size="small">已吊销</el-tag>
          <span class="spacer" />
          <span class="time">前缀 {{ t.prefix }}…</span>
          <span class="time">最近使用 {{ t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : '从未使用' }}</span>
          <span class="time">创建于 {{ new Date(t.createdAt).toLocaleString() }}</span>
          <el-button v-if="!t.revokedAt" link type="danger" :data-test="`revoke-${t.id}`" @click="revoke(t)">吊销</el-button>
        </div>
      </div>
    </div>

    <!-- 明文一次性展示：关闭（closed，动画结束用户已看不见）即置空 created，明文从此不存在于任何状态里 -->
    <el-dialog v-model="dialogVisible" title="令牌已生成" width="560px" data-test="token-dialog" @closed="discardPlain">
      <el-alert type="warning" :closable="false" show-icon class="dialog-alert"
        title="明文令牌仅此一次展示，关闭后不可再见——请立即复制并妥善保存" />
      <div class="token-line">
        <code class="token-plain" data-test="token-plain">{{ created?.token }}</code>
        <el-button type="primary" data-test="copy-token" @click="copyPlain">复制</el-button>
      </div>
      <template #footer>
        <el-button data-test="close-dialog" @click="dialogVisible = false">我已保存，关闭</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { createToken, listTokens, revokeToken, type TokenInfo } from '../api';
import PageHeader from '../components/PageHeader.vue';

const tokens = ref<TokenInfo[]>([]);
const loading = ref(false);
const creating = ref(false);
const error = ref('');
const dialogVisible = ref(false);
/** 明文的**唯一**持有点：只在「生成成功 → 对话框关闭」这段窗口内存活，其余时候恒为 null */
const created = ref<{ id: number; name: string; prefix: string; token: string; createdAt: string } | null>(null);

onMounted(() => {
  void load();
});

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    tokens.value = await listTokens();
  } catch {
    error.value = '令牌列表加载失败';
  } finally {
    loading.value = false;
  }
}

/** 生成入口：名称用 prompt 现场问（不为一个输入框单开一张表单页）；取消不算错误 */
function openCreate(): void {
  void ElMessageBox.prompt('给令牌起个名字，便于日后辨认（如「本机 CLI」）', '生成访问令牌', {
    confirmButtonText: '生成',
    cancelButtonText: '取消',
    inputPattern: /\S+/,
    inputErrorMessage: '名称不能为空',
  })
    .then(({ value }) => doCreate((value ?? '').trim()))
    .catch(() => undefined);
}

async function doCreate(name: string): Promise<void> {
  creating.value = true;
  error.value = '';
  try {
    created.value = await createToken(name);
    dialogVisible.value = true;
    // 列表立刻补上新令牌行（对话框还在展示明文，两件事互不干扰）
    await load();
  } catch {
    error.value = '生成令牌失败';
  } finally {
    creating.value = false;
  }
}

/** 关闭即弃：el-dialog 的 closed 在关闭动画结束后触发，此刻用户已看不到，置空不留残余。
 *  明文不进 pinia/localStorage/会话存储——离开这一次对话框就不存在于任何前端状态里。 */
function discardPlain(): void {
  created.value = null;
}

async function copyPlain(): Promise<void> {
  if (!created.value) return;
  try {
    await navigator.clipboard.writeText(created.value.token);
    ElMessage.success('已复制到剪贴板，请立即粘贴保存');
  } catch {
    ElMessage.error('复制失败，请手动选中复制');
  }
}

/** 吊销必须过确认框：吊销不可恢复、使用该令牌的客户端会立即失效 */
async function revoke(t: TokenInfo): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定吊销「${t.name}」？吊销后立即失效且不可恢复。`, '吊销令牌', {
      confirmButtonText: '吊销',
      cancelButtonText: '取消',
      type: 'warning',
    });
  } catch {
    return; // 用户取消
  }
  error.value = '';
  try {
    await revokeToken(t.id);
    ElMessage.success('已吊销');
    await load();
  } catch {
    error.value = '吊销失败';
  }
}
</script>

<style scoped>
.alert-gap { margin-top: var(--kb-space-2); }
.spacer { flex: 1; }
.item { padding: 10px 12px; border-bottom: 1px solid var(--kb-border); }
.line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.time { color: var(--kb-text-tertiary); font-size: 12px; }
/* 已吊销：整行降不透明度灰显，与在用令牌一眼可分 */
.revoked { opacity: 0.55; }
.token-line { display: flex; align-items: center; gap: 8px; }
.token-plain { flex: 1; word-break: break-all; background: var(--kb-bg-subtle); border-radius: var(--kb-radius-sm); padding: 8px 10px; font-size: 13px; }
.dialog-alert { margin-bottom: var(--kb-space-3); }
</style>
