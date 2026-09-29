<template>
  <header class="kb-page-header">
    <div class="kb-page-header__main">
      <h2 class="kb-page-header__title">{{ title }}</h2>
      <p v-if="description" class="kb-page-header__desc">{{ description }}</p>
    </div>
    <div v-if="$slots.actions" class="kb-page-header__actions">
      <slot name="actions" />
    </div>
  </header>
</template>

<script setup lang="ts">
/** 统一页头（web-visual-system）：标题 + 可选描述 + 右侧操作区，替换各视图手写的 .head。视觉类在 components.css。 */
defineProps<{ title: string; description?: string }>();
</script>
