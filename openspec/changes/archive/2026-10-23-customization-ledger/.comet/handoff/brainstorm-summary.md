# Brainstorm Summary

- Change: customization-ledger
- Date: 2026-10-23

## 确认的技术方案

（本会话内经 Superpowers brainstorming 四轮 AskUserQuestion + 方案计划批准确认；随后实现与验证完成。）

- 数据落平台库两张新表：customizations（三元组唯一 (project_id, custom_id, models, custom_date)，models 服务端归一）+ customization_revisions（不 FK commits，写入时校验/读取时 LEFT JOIN）
- API 7 端点挂 /admin/projects/:id/customizations，授权/停用 409/审计照 review-routes 模板；service 原生 SQL（UPDATE 显式 updated_at=now()、DATE 出口 to_char）
- CSV 前端解析（utf-8 fatal→GBK 回退、RFC 4180 子集、中文表头映射、BOM 模板）成 rows JSON；服务端逐行归一校验、行级独立事务、四类逐行报告；「只新增跳过」整行跳过绝不 UPDATE
- 修订未同步分场景：单条添加 400 / 导入条目照建+警告；点已同步修订跳既有 /diff?rev=N（零新增后端）
- web：/projects/:id/customizations 台账页（磁贴/筛选/表格+三条线详情卡）+ 创建编辑/导入弹窗 + 项目详情入口卡；el-table 行对象引用保持（onSaved 原地 Object.assign）
- 实现补全：DDL 增补 doc_links jsonb（方案表单有文档关联但 DDL 漏列，实现时补上）

## 关键取舍与风险

- 号不再是项目内主键（三元组是）：对接发布系统时需按 customId 聚合——已向用户提示
- 导入对已存在条目连关联版本也不追认（维护「绝不改动现有数据」自洽性）
- 定制号宽松校验（不做 FF 正则）：史前目录名可录入，靠唯一约束防重
- 修订数上限 100/条目、导入 500 行/次、models 20 项：防误灌
- 并发导入同三元组靠 unique 兜底报 skipped/failed
- Element Plus 2.9 el-select 新版 input 初始 is-hidden（先点 wrapper）；el-dialog #footer 必须直接子节点

## 测试策略

- api：内存 fake ds 单测 23 用例（审计白名单键断言、导入绝不发 UPDATE、未同步 400 零写入、updated_at=now() 断言、停用 409）
- web：纯函数 spec 17 用例（CSV 解析/GBK 回退/表头映射/模板 BOM、筛选统计 diffUrl）
- 集成：curl API E2E 全链路；Playwright headless UI 走查 12 断言（登录→建→修订→跳 diff→导入→删）
- 回归：pnpm build + 1396 单测 + pnpm smoke

## Spec Patch

无（delta spec 覆盖完整，无需回写）
