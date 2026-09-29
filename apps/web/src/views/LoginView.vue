<template>
  <div class="kb-login">
    <el-card class="kb-login__card" shadow="never">
      <div class="kb-login__brand"><span class="kb-login__mark">◆</span>产品代码知识库</div>
      <div class="kb-login__sub">内网代码知识库门户</div>
      <el-form :model="form" @submit.prevent>
        <el-form-item>
          <el-input v-model="form.username" placeholder="用户名" autocomplete="username" />
        </el-form-item>
        <el-form-item>
          <el-input v-model="form.password" type="password" placeholder="密码" show-password
            autocomplete="current-password" @keyup.enter="submit" />
        </el-form-item>
        <el-button class="kb-login__submit" type="primary" :loading="loading" @click="submit">登录</el-button>
      </el-form>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useRouter } from 'vue-router';
import { api } from '../api';

const router = useRouter();
const form = reactive({ username: '', password: '' });
const loading = ref(false);

async function submit() {
  if (!form.username || !form.password) return;
  loading.value = true;
  try {
    await api.post('/auth/login', form);
    router.push('/');
  } catch {
    ElMessage.error('用户名或密码错误');
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
.kb-login {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(180deg, var(--kb-primary-light-9), var(--kb-bg-app));
}
.kb-login__card {
  width: 380px;
  border: 1px solid var(--kb-border);
  border-radius: var(--kb-radius-lg);
  box-shadow: var(--kb-shadow-lg);
}
.kb-login__brand {
  display: flex;
  align-items: center;
  gap: var(--kb-space-2);
  font-size: var(--kb-font-size-section);
  font-weight: var(--kb-font-weight-section);
}
.kb-login__mark { color: var(--kb-primary); }
.kb-login__sub {
  margin-top: var(--kb-space-1);
  margin-bottom: var(--kb-space-4);
  font-size: var(--kb-font-size-assist);
  color: var(--kb-text-tertiary);
}
.kb-login__submit { width: 100%; margin-top: var(--kb-space-1); }
</style>
