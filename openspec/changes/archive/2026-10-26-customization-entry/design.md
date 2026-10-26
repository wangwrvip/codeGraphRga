# 设计（高层框架）

> 深度技术设计由 design 阶段 Design Doc 细化；本文件记录关键架构决策。

## 决策 1：第三档角色而非白名单或轻权限

录入员"无项目权限"是硬约束。三个候选：加入项目白名单（违背约束，且会看到管理卡/凭据等敏感面）；在 ProjectAccessGuard 上开"台账写"特例（守卫语义被挖洞，权限模型出现第二条路径）；**第三档角色 customizer（采纳）**——既有 `@Roles('admin','user')` 全部端点对其自动收紧，隔离零成本成立；新端点族 `@Roles('admin','customizer')` 与项目面正交。

## 决策 2：型号登记在项目（projects.models），不从台账聚合

下拉的终点必须解析出 project_id；从既有条目聚合有鸡生蛋问题（新型号无条目则永不出现在下拉）；products 表太粗。管理员在项目详情登记设备型号（TEXT[]，归一同台账 models 规则），下拉=跨项目聚合、排除停用、同名带项目名。顺带消灭型号拼写变体（10-14 方案实测的 V200/F9164-v200 四种写法问题）。

## 决策 3：created_by 是录入员的唯一边界

他进不了任何项目台账页，所以「编辑自己创建的」只能由 `created_by = 自己` 圈定：mine 列表、PUT 编辑都按此过滤，他人/NULL 条目 404 同形。存量条目 NULL=项目侧维护，两套写面正交：全局面只碰自己的，项目面碰全部。admin 用全局面时同样只看自己创建的（全量视图走项目侧）。

## 决策 4：复用 customizations.service 的归一与创建逻辑

顶层 controller 只做「型号→项目解析 + 归属注入」，条目创建/校验/审计全部委托既有 service 方法（新增带 actor 的创建路径重载，避免复制归一代码）；编辑复用 update 的字段 diff 与文档词法校验。停用闸沿用 assertWritable 语义。

## 决策 5：修订关联留在项目侧

录入员不接触代码（只知号/型号/日期），修订关联需要提交历史知识；全局面不提供 revision 端点，避免权限面与认知面双输。

## 数据流

```
项目详情（admin）──登记──▶ projects.models
                              │
录入页（customizer）          ▼
  型号下拉 ◀── GET /customizations/models（聚合·排停用·同名消歧）
  提交 {customId, model, customDate, ...}
     │
     ▼ POST /customizations
  解析 model→project（未登记 400 / 多命中须带 projectId / 停用 409）
     │ 复用 + created_by
     ▼
  customizations（项目台账同表同约束同审计）
     │
  GET mine / PUT :cid（created_by=自己，他人 404 同形）
```
