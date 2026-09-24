<template>
  <!-- 统一「项目不存在」空态：文案与 REST 守卫 404 同形——防枚举，不泄露存在性差异 -->
  <el-result icon="warning" title="项目不存在">
    <template #extra>
      <el-button type="primary" @click="router.push('/')">返回项目列表</el-button>
    </template>
  </el-result>
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router';

const router = useRouter();
</script>
