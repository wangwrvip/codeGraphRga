<template>
  <div class="kb-page">
    <PageHeader title="用户管理">
      <template #actions>
        <el-button type="primary" @click="openCreate">添加用户</el-button>
      </template>
    </PageHeader>

    <div class="kb-filters">
      <el-input v-model="q" placeholder="按用户名搜索" clearable class="f-search" @input="debouncedLoad" />
    </div>

    <div class="kb-card">
      <el-table v-loading="loading" :data="rows" size="small">
        <el-table-column prop="username" label="用户名" min-width="140" />
        <el-table-column label="角色" width="90">
          <template #default="{ row }">
            <el-tag :type="row.role === 'admin' ? 'danger' : 'info'" size="small">{{ row.role === 'admin' ? '管理员' : '用户' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="email" label="邮箱（通知投递）" min-width="200" />
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag v-if="row.disabled" type="warning" size="small">已停用</el-tag>
            <el-tag v-else type="success" size="small">正常</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="240">
          <template #default="{ row }">
            <el-button size="small" @click="openReset(row)">重置密码</el-button>
            <el-button size="small" @click="openEmail(row)">改邮箱</el-button>
            <el-button v-if="!row.disabled" size="small" text type="warning" @click="toggle(row, true)">停用</el-button>
            <el-button v-else size="small" text type="success" @click="toggle(row, false)">启用</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 添加用户：前端校验与服务端同源（@kb/shared user-rules），服务端仍是唯一闸口 -->
    <el-dialog v-model="createVisible" title="添加用户" width="480px">
      <el-form label-width="90px">
        <el-form-item label="用户名">
          <el-input v-model="form.username" placeholder="3–64 位，字母或数字开头" />
        </el-form-item>
        <el-form-item label="初始密码">
          <el-input v-model="form.password" type="password" show-password placeholder="8–72 位" />
        </el-form-item>
        <el-form-item label="邮箱">
          <el-input v-model="form.email" placeholder="name@example.com" />
        </el-form-item>
        <el-form-item label="角色">
          <el-select v-model="form.role" class="f-role">
            <el-option label="用户" value="user" />
            <el-option label="管理员" value="admin" />
            <el-option label="定制录入员" value="customizer" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitCreate">创建</el-button>
      </template>
    </el-dialog>

    <!-- 重置密码：不踢既有会话（已知限制，见管理指南） -->
    <el-dialog v-model="resetVisible" :title="`重置密码：${active?.username ?? ''}`" width="420px">
      <el-input v-model="newPassword" type="password" show-password placeholder="新密码（8–72 位）" />
      <template #footer>
        <el-button @click="resetVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitReset">确认重置</el-button>
      </template>
    </el-dialog>

    <!-- 改邮箱：与用户自填互为覆盖（后写胜出），对话框内明示该语义 -->
    <el-dialog v-model="emailVisible" :title="`修改邮箱：${active?.username ?? ''}`" width="440px">
      <el-alert type="info" :closable="false" show-icon class="alert-gap"
        title="将写入该用户的邮箱投递地址；若用户随后在「个人设置」自填，会覆盖这里的值（后写胜出）。" />
      <el-input v-model="newEmail" placeholder="name@example.com" />
      <template #footer>
        <el-button @click="emailVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitEmail">确认修改</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { isValidEmail, isValidPassword, isValidUsername } from '@kb/shared';
import { createUser, searchUsers, updateUser, type UserAdminItem } from '../api';
import PageHeader from '../components/PageHeader.vue';

/** 用户管理页（design §6，范式参照 ProductManageView）：列表 + 搜索 + 添加 + 行内三操作。 */
const rows = ref<UserAdminItem[]>([]);
const loading = ref(false);
const saving = ref(false);
const q = ref('');

const createVisible = ref(false);
const resetVisible = ref(false);
const emailVisible = ref(false);
const active = ref<UserAdminItem | null>(null);
const newPassword = ref('');
const newEmail = ref('');
const form = ref({ username: '', password: '', email: '', role: 'user' as 'admin' | 'user' });

async function load(): Promise<void> {
  loading.value = true;
  try {
    rows.value = await searchUsers(q.value.trim());
  } catch (e) {
    ElMessage.error((e as { response?: { data?: { message?: string } } }).response?.data?.message || '加载用户列表失败');
  } finally {
    loading.value = false;
  }
}

/** 搜索防抖 300ms（即时过滤，不打爆接口） */
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
function debouncedLoad(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => void load(), 300);
}
onBeforeUnmount(() => { if (debounceTimer) clearTimeout(debounceTimer); });

function openCreate(): void {
  form.value = { username: '', password: '', email: '', role: 'user' };
  createVisible.value = true;
}

async function submitCreate(): Promise<void> {
  const f = form.value;
  if (!isValidUsername(f.username)) { ElMessage.warning('用户名须 3–64 位、字母或数字开头（可含 . _ -）'); return; }
  if (!isValidPassword(f.password)) { ElMessage.warning('密码须 8–72 位'); return; }
  if (!isValidEmail(f.email)) { ElMessage.warning('邮箱格式不正确'); return; }
  saving.value = true;
  try {
    await createUser(f);
    ElMessage.success(`已创建 ${f.username}`);
    createVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error((e as { response?: { data?: { message?: string } } }).response?.data?.message || '创建失败');
  } finally {
    saving.value = false;
  }
}

function openReset(row: UserAdminItem): void {
  active.value = row; newPassword.value = ''; resetVisible.value = true;
}

async function submitReset(): Promise<void> {
  if (!active.value) return;
  if (!isValidPassword(newPassword.value)) { ElMessage.warning('密码须 8–72 位'); return; }
  saving.value = true;
  try {
    await updateUser(active.value.id, { password: newPassword.value });
    ElMessage.success(`已重置 ${active.value.username} 的密码`);
    resetVisible.value = false;
  } catch (e) {
    ElMessage.error((e as { response?: { data?: { message?: string } } }).response?.data?.message || '重置失败');
  } finally {
    saving.value = false;
  }
}

function openEmail(row: UserAdminItem): void {
  active.value = row; newEmail.value = row.email ?? ''; emailVisible.value = true;
}

async function submitEmail(): Promise<void> {
  if (!active.value) return;
  if (!isValidEmail(newEmail.value)) { ElMessage.warning('邮箱格式不正确'); return; }
  saving.value = true;
  try {
    await updateUser(active.value.id, { email: newEmail.value });
    ElMessage.success(`已更新 ${active.value.username} 的邮箱`);
    emailVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error((e as { response?: { data?: { message?: string } } }).response?.data?.message || '修改失败');
  } finally {
    saving.value = false;
  }
}

/** 停用需二次确认（启用幂等、无需确认）；停用后该用户登录与既有会话立即 401 */
async function toggle(row: UserAdminItem, disabled: boolean): Promise<void> {
  if (disabled) {
    try {
      await ElMessageBox.confirm(
        `停用后「${row.username}」将立即无法登录，既有会话也随之失效（数据与订阅保留）。确认停用？`,
        '停用账号',
        { type: 'warning', confirmButtonText: '停用', cancelButtonText: '取消' },
      );
    } catch {
      return;   // 用户取消
    }
  }
  try {
    await updateUser(row.id, { disabled });
    ElMessage.success(disabled ? `已停用 ${row.username}` : `已启用 ${row.username}`);
    await load();
  } catch (e) {
    ElMessage.error((e as { response?: { data?: { message?: string } } }).response?.data?.message || '操作失败');
  }
}

onMounted(load);
</script>

<style scoped>
.f-search { width: 220px; }
.f-role { width: 160px; }
.alert-gap { margin-bottom: var(--kb-space-2); }
</style>
