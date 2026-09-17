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
      <el-form-item label="证书 PEM">
        <el-input v-model="form.certPem" type="textarea" :rows="4" placeholder="可选：自签 CA / 客户端证书（≤100KB）" />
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

const props = defineProps<{ productSlug: string }>();
const emit = defineEmits<{ created: [] }>();
const visible = defineModel<boolean>({ default: false });

const form = reactive({ slug: '', name: '', svnUrl: '', username: '', password: '', certPem: '' });
const saving = ref(false);
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const slugError = computed(() => (form.slug && !SLUG.test(form.slug) ? '仅允许小写字母/数字与单连字符' : ''));

async function save() {
  if (slugError.value || !form.slug || !form.svnUrl) {
    ElMessage.warning('请检查 slug 与 SVN 地址');
    return;
  }
  saving.value = true;
  try {
    await api.post('/admin/projects', {
      productSlug: props.productSlug, slug: form.slug, name: form.name || form.slug, svnUrl: form.svnUrl,
      credentials: form.password || form.username || form.certPem
        ? {
            ...(form.username ? { username: form.username } : {}),
            ...(form.password ? { password: form.password } : {}),
            ...(form.certPem ? { certPem: form.certPem } : {}),
          }
        : undefined,
    });
    ElMessage.success('项目已创建');
    visible.value = false;
    Object.assign(form, { slug: '', name: '', svnUrl: '', username: '', password: '', certPem: '' });
    emit('created');
  } catch (e) {
    ElMessage.error(`创建失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  } finally {
    saving.value = false;
  }
}
</script>
