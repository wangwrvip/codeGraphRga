<template>
  <el-container style="min-height: 100vh">
    <el-header v-if="showNav" style="display: flex; align-items: center; gap: 24px; border-bottom: 1px solid #eee">
      <b>产品代码知识库</b>
      <router-link to="/">项目</router-link>
      <router-link to="/search">检索</router-link>
      <router-link to="/qa">问答</router-link>
      <router-link to="/reviews">评审</router-link>
      <router-link to="/settings/subscriptions">订阅设置</router-link>
      <router-link to="/settings">个人设置</router-link>
      <router-link to="/notifications">
        <!-- 未读角标：与通知中心列表同源（服务端 unread 是全量未读数，不随 unreadOnly 筛选变） -->
        <el-badge :value="unread" :hidden="!unread" :max="99" data-test="nav-unread">通知</el-badge>
      </router-link>
      <router-link v-if="isAdmin" to="/products">产品管理</router-link>
      <router-link v-if="isAdmin" to="/users">用户管理</router-link>
      <span style="flex: 1"></span>
      <el-button link @click="logout">退出</el-button>
    </el-header>
    <el-main>
      <!-- 只缓存评审列表：从评审详情返回时保留页码/过滤条件（滚动还原由 router 的
           scrollBehavior savedPosition 负责）。其余视图（Browse/Search 等重状态页）不缓存。
           include 按组件名匹配，ReviewListView 用 defineOptions 显式命名。 -->
      <router-view v-slot="{ Component }">
        <keep-alive :include="['ReviewListView']">
          <component :is="Component" />
        </keep-alive>
      </router-view>
    </el-main>
  </el-container>
</template>

<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, fetchNotifications } from './api';
import { authState, ensureAuthState } from './auth-state';

const route = useRoute();
const router = useRouter();
const showNav = computed(() => route.path !== '/login');
const isAdmin = ref(false);
const unread = ref(0);

watchEffect(() => {
  if (route.path !== '/login') void ensureAuthState().then(() => { isAdmin.value = authState.role === 'admin'; });
});

/**
 * 未读角标取数：**每次路由变化拉一次**，不做轮询（简报口径）。
 *
 * 只发 `pageSize=1` 的最小请求——角标只需要 `unread` 字段，拉默认 20 条纯属浪费。
 * 失败静默（角标是弱语义，取不到就不显示，不能因为通知服务抖动而在导航上弹错）。
 */
watchEffect(() => {
  if (route.path === '/login') return;
  void fetchNotifications({ page: 1, pageSize: 1, unreadOnly: true })
    .then((r) => { unread.value = r.unread; })
    .catch(() => { unread.value = 0; });
});

async function logout() {
  await api.post('/auth/logout');
  router.push('/login');
}
</script>
