# TASK-006 admin-user-management

> 本页是历史归档的登记页；完整原文见 `../res/TASK-006/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-006 |
| 日期 | 2026-09-23 |
| 状态 | 已完成（已归档） |
| 模块 | api/web |
| 来源 | `openspec/changes/archive/2026-09-23-admin-user-management` |
| 证据 | `任务列表/res/TASK-006/` |

## 概要

平台目前没有账号管理能力：`users` 表只能靠 seed 或手工插库造人，管理员无法自主添加评审人员、重置密码或停用离职账号。评审路由、订阅通知都依赖真实用户存在，账号管理是这些配置的前置（当前正需要为评审配置创建 3 个测试账号）。

## 范围

- 新增管理端用户管理 API（`@Roles('admin')`）：
- `POST /admin/users`：添加用户（用户名 + 初始密码 + 邮箱地址）；
- `PATCH /admin/users/:id`：重置密码 / 修改邮箱地址 / 停用与启用账号；
- `GET /admin/users` 扩展：回显邮箱地址与停用状态（现有 id/username/role 三列不变，仍不暴露 password_hash）。
- 邮箱地址与通知投递单一事实源对齐：管理员设置的邮箱落到现有用户投递地址存储（`user_notify_prefs` kind=email，UPSERT 语义），用户自助入口（`PUT /me/notify-prefs/email`）回显一致。
- 登录增加停用校验：被停用账号 SHALL 无法登录，已有会话随之失效；停用不删除任何历史数据（订阅、评审记录保留）。
- web 管理端新增「用户管理」页：列表 + 搜索 + 添加 + 重置密码/改邮箱/停用启用操作。
- 数据库 migration：`users` 表增加停用字段（邮箱不改 `users` 表结构，复用 `user_notify_prefs`）。

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
