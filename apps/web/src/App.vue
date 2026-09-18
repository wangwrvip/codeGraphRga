<template>
  <el-container style="min-height: 100vh">
    <el-header v-if="showNav" style="display: flex; align-items: center; gap: 24px; border-bottom: 1px solid #eee">
      <b>产品代码知识库</b>
      <router-link to="/">项目</router-link>
      <router-link to="/search">检索</router-link>
      <router-link to="/reviews">评审</router-link>
      <router-link v-if="isAdmin" to="/products">产品管理</router-link>
      <span style="flex: 1"></span>
      <el-button link @click="logout">退出</el-button>
    </el-header>
    <el-main><router-view /></el-main>
  </el-container>
</template>

<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from './api';
import { authState, ensureAuthState } from './auth-state';

const route = useRoute();
const router = useRouter();
const showNav = computed(() => route.path !== '/login');
const isAdmin = ref(false);

watchEffect(() => {
  if (route.path !== '/login') void ensureAuthState().then(() => { isAdmin.value = authState.role === 'admin'; });
});

async function logout() {
  await api.post('/auth/logout');
  router.push('/login');
}
</script>
