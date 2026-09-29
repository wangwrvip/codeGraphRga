<template>
  <!-- GitHub 文件列表同款 16px 图标（octicon 形状）：目录 = 蓝色实心文件夹，文件 = 灰色文档轮廓。
       用于三个文件树（ProjectFileTree / ReviewFilesPanel / CommitDiffView）的行首，
       让「文件夹 / 文件」一眼可分，而不是只靠目录名的尾斜杠。 -->
  <svg class="tree-icon" :class="kind" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path v-if="kind === 'dir'" d="M1.75 1A1.75 1.75 0 0 0 0 2.75v10.5C0 14.216.784 15 1.75 15h12.5A1.75 1.75 0 0 0 16 13.25v-8.5A1.75 1.75 0 0 0 14.25 3H7.5a.25.25 0 0 1-.2-.1l-.9-1.2C6.07 1.26 5.55 1 5 1H1.75Z" />
    <path v-else d="M2 1.75C2 .784 2.784 0 3.75 0h6.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16h-9.5A1.75 1.75 0 0 1 2 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h9.5a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 9 4.25V1.5Zm6.75.062V4.25c0 .138.112.25.25.25h2.688l-.011-.013-2.914-2.914-.013-.011Z" />
  </svg>
</template>

<script setup lang="ts">
defineProps<{ kind: 'dir' | 'file' }>();
</script>

<style scoped>
.tree-icon { flex-shrink: 0; }
/* GitHub 亮色主题配色：目录蓝、文件灰；取值收敛在 tokens.css（--kb-icon-dir/--kb-icon-file） */
.tree-icon.dir { fill: var(--kb-icon-dir); }
.tree-icon.file { fill: var(--kb-icon-file); }
</style>
