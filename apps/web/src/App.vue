<template>
  <el-container class="kb-shell">
    <el-aside v-if="showShell" class="kb-aside" width="232px">
      <div class="kb-brand"><span class="kb-brand__mark">◆</span><span>产品代码知识库</span></div>
      <el-menu router :default-active="activeMenu" class="kb-menu">
        <el-menu-item-group title="总览">
          <el-menu-item index="/">项目</el-menu-item>
        </el-menu-item-group>
        <el-menu-item-group title="知识库">
          <!-- customization-entry：customizer 的项目数据面在服务端被过滤为空，菜单不再宣传这些入口 -->
          <el-menu-item v-if="!isCustomizer" index="/search">检索</el-menu-item>
          <el-menu-item v-if="!isCustomizer" index="/qa">问答</el-menu-item>
        </el-menu-item-group>
        <el-menu-item-group title="协作">
          <el-menu-item v-if="canEntry" index="/customization-entry">定制录入</el-menu-item>
          <el-menu-item v-if="!isCustomizer" index="/reviews">评审</el-menu-item>
          <el-menu-item index="/notifications">
            <span class="kb-menu__label">通知</span>
            <!-- 未读角标：与通知中心列表同源（服务端 unread 是全量未读数，不随 unreadOnly 筛选变） -->
            <el-badge :value="unread" :hidden="!unread" :max="99" data-test="nav-unread" />
          </el-menu-item>
        </el-menu-item-group>
        <el-menu-item-group title="设置">
          <el-menu-item index="/settings/subscriptions">订阅设置</el-menu-item>
          <el-menu-item index="/settings">个人设置</el-menu-item>
        </el-menu-item-group>
        <el-menu-item-group v-if="isAdmin" title="管理">
          <el-menu-item index="/products">产品管理</el-menu-item>
          <el-menu-item index="/users">用户管理</el-menu-item>
          <el-menu-item index="/customization-models">型号配置</el-menu-item>
        </el-menu-item-group>
      </el-menu>
      <div class="kb-aside-footer">
        <span class="kb-aside-footer__user">
          {{ username }}
          <el-tag size="small" :type="isAdmin ? 'danger' : 'info'">{{ roleLabel(role) }}</el-tag>
        </span>
        <el-button link @click="logout">退出</el-button>
      </div>
    </el-aside>
    <el-container>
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
  </el-container>
</template>

<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, fetchNotifications } from './api';
import { authState, ensureAuthState, resetAuthState } from './auth-state';
import { resolveActiveMenu } from './nav';
import { isShareView } from './share-token';
import { canUseEntry, roleLabel } from './views/entry-view-model';

const route = useRoute();
const router = useRouter();
/** 评审邮件分享页（review-share-token）：脱离登录壳层，不渲染侧边栏与用户区 */
const shareMode = computed(() => isShareView(route.path));
/** 登录页与分享页脱离壳层：整个侧栏不渲染（原 showNav 的语义扩展，web-nav-shell spec「登录页无导航」） */
const showShell = computed(() => route.path !== '/login' && !shareMode.value);
const isAdmin = ref(false);
const role = ref('');
const username = ref('');
const unread = ref(0);
/** 录入页菜单可见性（与路由守卫同一判定源，entry-view-model 单一来源） */
const canEntry = computed(() => canUseEntry(role.value));
/** 定制录入员：项目数据面（检索/问答/评审）在服务端被过滤为空，菜单隐藏 */
const isCustomizer = computed(() => role.value === 'customizer');
/** 菜单当前项：动态路由归一到入口菜单（nav.ts 纯函数，单测见 nav.spec.ts）；EP menu 对 default-active 响应式更新 */
const activeMenu = computed(() => resolveActiveMenu(route.path));

watchEffect(() => {
  if (route.path !== '/login' && !shareMode.value) void ensureAuthState().then(() => {
    isAdmin.value = authState.role === 'admin';
    role.value = authState.role;
    username.value = authState.username;
  });
});

/**
 * 未读角标取数：**每次路由变化拉一次**，不做轮询（简报口径）。
 *
 * 只发 `pageSize=1` 的最小请求——角标只需要 `unread` 字段，拉默认 20 条纯属浪费。
 * 失败静默（角标是弱语义，取不到就不显示，不能因为通知服务抖动而在导航上弹错）。
 */
watchEffect(() => {
  if (route.path === '/login' || shareMode.value) return;
  void fetchNotifications({ page: 1, pageSize: 1, unreadOnly: true })
    .then((r) => { unread.value = r.unread; })
    .catch(() => { unread.value = 0; });
});

async function logout() {
  await api.post('/auth/logout');
  // 重置登录态缓存：否则换账号登录后 ensureAuthState 短路（loaded=true），
  // 菜单/角色标签仍显示上一个账号的角色（customization-entry 走查暴露的既有缺口）
  resetAuthState();
  router.push('/login');
}
</script>
