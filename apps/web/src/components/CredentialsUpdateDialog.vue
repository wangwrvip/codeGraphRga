<template>
  <el-dialog v-model="visible" title="更换 SVN 凭据" width="560px" @closed="resetForm">
    <el-alert type="info" :closable="false" class="cred-tip"
      title="合并更新：只填要更换的字段，留空保持不变（只换证书不掉用户名密码）；下一轮同步自动生效，无需重启" />
    <el-form :model="form" label-width="110px">
      <el-form-item label="用户名"><el-input v-model="form.username" autocomplete="off" placeholder="留空 = 保持现用户名" /></el-form-item>
      <el-form-item label="密码"><el-input v-model="form.password" type="password" show-password autocomplete="new-password" placeholder="留空 = 保持现密码" /></el-form-item>
      <el-form-item label="CA 证书 PEM">
        <el-input v-model="form.caPem" type="textarea" :rows="4"
          placeholder="留空 = 保持现 CA 证书；更换直接粘贴新 PEM（≤100KB）" />
      </el-form-item>
      <el-divider content-position="left">客户端证书（mTLS：服务器要求客户端证书时才需要）</el-divider>
      <el-form-item label="证书 .p12">
        <div class="p12-row">
          <input class="p12-file" type="file" accept=".p12,.pfx" @change="onP12Picked" />
          <span v-if="p12Name" class="p12-name">已读入 {{ p12Name }}（仅存服务端，不回显）</span>
        </div>
      </el-form-item>
      <el-form-item label="证书密码">
        <el-input v-model="form.clientCertPassword" type="password" show-password autocomplete="new-password"
          placeholder="留空 = 保持现密码；不选新 p12 只换密码亦可" />
      </el-form-item>
    </el-form>
    <template #footer>
      <div class="footer-row">
        <!-- 清除是独立显式动作（credentials: null ≠ 没填）：与「保存更换」的合并语义严格分开 -->
        <el-button v-if="hasCredentials" text type="danger" :loading="clearing" @click="clear">清除全部凭据…</el-button>
        <div>
          <el-button @click="visible = false">取消</el-button>
          <el-button type="primary" :loading="saving" :disabled="!payload" @click="save">保存更换</el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { updateProjectCredentials } from '../api';
import { CERT_MAX_KB, buildCredentialsUpdatePayload, emptyCredentialForm } from './project-credentials';

/** 年度轮换入口：既有项目的凭据编辑对话框（创建路径在 ProjectFormDialog，二者表单同形、payload 语义不同） */
const props = defineProps<{ projectId: number; hasCredentials: boolean }>();
const emit = defineEmits<{ updated: [] }>();
const visible = defineModel<boolean>({ default: false });

const form = reactive(emptyCredentialForm());
const p12Name = ref('');
const saving = ref(false);
const clearing = ref(false);
/** 全空 = null（保存按钮禁用）：PATCH 不带 credentials 是空操作，不能让「没填」伪装成「换过了」 */
const payload = computed(() => buildCredentialsUpdatePayload(form));

/** FileReader 读 p12 为 base64（data URL 前缀剥掉）。p12 是二进制容器，绝不能当文本读（同 ProjectFormDialog） */
function onP12Picked(e: Event): void {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  if (file.size > CERT_MAX_KB * 1024) {
    ElMessage.warning(`客户端证书超过 ${CERT_MAX_KB}KB 上限`);
    (e.target as HTMLInputElement).value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const s = String(reader.result ?? '');
    const comma = s.indexOf(',');
    form.clientCertP12Base64 = comma >= 0 ? s.slice(comma + 1) : s;
    p12Name.value = file.name;
  };
  reader.onerror = () => ElMessage.error('证书文件读取失败');
  reader.readAsDataURL(file);
}

function resetForm(): void {
  Object.assign(form, emptyCredentialForm());
  p12Name.value = '';
}

const errText = (e: unknown): string =>
  (e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误';

async function save() {
  if (!payload.value) return; // 按钮已禁用，双保险
  saving.value = true;
  try {
    await updateProjectCredentials(props.projectId, payload.value);
    ElMessage.success('凭据已更新：下一轮同步自动生效');
    visible.value = false;
    emit('updated');
  } catch (e) {
    ElMessage.error(`保存失败：${errText(e)}`);
  } finally {
    saving.value = false;
  }
}

async function clear() {
  try {
    await ElMessageBox.confirm(
      '清除后项目回到匿名只读访问；SVN 服务器需要认证时后续同步将失败。此操作不可撤销（旧凭据不保留）。',
      '清除全部凭据',
      { type: 'warning', confirmButtonText: '清除', cancelButtonText: '取消' },
    );
  } catch {
    return; // 用户取消，不发请求
  }
  clearing.value = true;
  try {
    await updateProjectCredentials(props.projectId, null);
    ElMessage.success('凭据已清除，回到匿名只读');
    visible.value = false;
    emit('updated');
  } catch (e) {
    ElMessage.error(`清除失败：${errText(e)}`);
  } finally {
    clearing.value = false;
  }
}
</script>

<style scoped>
.cred-tip { margin-bottom: 12px; }
/* 原生 file input 保持朴素样式（与 Element 表单视觉不冲突即可，不引新依赖） */
.p12-row { display: flex; align-items: center; gap: 10px; width: 100%; }
.p12-file { max-width: 220px; font-size: 12px; }
.p12-name { color: var(--kb-text-tertiary); font-size: 12px; word-break: break-all; }
.footer-row { display: flex; justify-content: space-between; align-items: center; }
</style>
