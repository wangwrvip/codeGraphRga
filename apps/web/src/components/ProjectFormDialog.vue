<template>
  <el-dialog v-model="visible" title="新建项目" width="560px">
    <el-form :model="form" label-width="110px">
      <el-form-item label="项目 slug" :error="slugError">
        <el-input v-model="form.slug" placeholder="例：fgv100（小写 kebab-case）" />
      </el-form-item>
      <el-form-item label="项目名称"><el-input v-model="form.name" /></el-form-item>
      <el-form-item label="SVN 地址"><el-input v-model="form.svnUrl" placeholder="https://..." /></el-form-item>
      <el-divider content-position="left">凭据（留空 = 匿名只读）</el-divider>
      <el-form-item label="用户名"><el-input v-model="form.username" autocomplete="off" /></el-form-item>
      <el-form-item label="密码"><el-input v-model="form.password" type="password" show-password autocomplete="new-password" /></el-form-item>
      <el-form-item label="CA 证书 PEM">
        <el-input v-model="form.caPem" type="textarea" :rows="4"
          placeholder="可选：自签/私有 CA 的证书链 PEM（≤100KB），直接粘贴。服务器证书不受公开 CA 信任时必填" />
      </el-form-item>
      <el-divider content-position="left">客户端证书（mTLS：服务器要求客户端证书时才需要）</el-divider>
      <el-form-item label="证书 .p12">
        <div class="p12-row">
          <input class="p12-file" type="file" accept=".p12,.pfx" @change="onP12Picked" />
          <span v-if="p12Name" class="p12-name">已读入 {{ p12Name }}（仅存服务端，不回显）</span>
        </div>
      </el-form-item>
      <el-form-item label="证书密码">
        <el-input v-model="form.clientCertPassword" type="password" show-password autocomplete="new-password" placeholder="无密码的 p12 可留空" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="save">创建</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api';
import { CERT_MAX_KB, buildCredentialsPayload, emptyCredentialForm } from './project-credentials';

const props = defineProps<{ productSlug: string }>();
const emit = defineEmits<{ created: [] }>();
const visible = defineModel<boolean>({ default: false });

const form = reactive({ slug: '', name: '', svnUrl: '', ...emptyCredentialForm() });
const p12Name = ref('');
const saving = ref(false);
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const slugError = computed(() => (form.slug && !SLUG.test(form.slug) ? '仅允许小写字母/数字与单连字符' : ''));

/** FileReader 读 p12 为 base64（data URL 前缀剥掉）。p12 是二进制容器，绝不能当文本读 */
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

async function save() {
  if (slugError.value || !form.slug || !form.svnUrl) {
    ElMessage.warning('请检查 slug 与 SVN 地址');
    return;
  }
  saving.value = true;
  try {
    await api.post('/admin/projects', {
      productSlug: props.productSlug, slug: form.slug, name: form.name || form.slug, svnUrl: form.svnUrl,
      credentials: buildCredentialsPayload(form),
    });
    ElMessage.success('项目已创建');
    visible.value = false;
    Object.assign(form, { slug: '', name: '', svnUrl: '', ...emptyCredentialForm() });
    p12Name.value = '';
    emit('created');
  } catch (e) {
    ElMessage.error(`创建失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
/* 原生 file input 保持朴素样式（与 Element 表单视觉不冲突即可，不引新依赖） */
.p12-row { display: flex; align-items: center; gap: 10px; width: 100%; }
.p12-file { max-width: 220px; font-size: 12px; }
.p12-name { color: var(--kb-text-tertiary); font-size: 12px; word-break: break-all; }
</style>
