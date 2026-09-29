# Brainstorm Summary

- Change: web-ui-refresh
- Date: 2026-09-29

## 确认的技术方案

用户已确认（2026-09-29，含三轮澄清：菜单结构 / 视觉基调 / 完整方案）：

- **布局壳**：`el-container` 横向 = `el-aside` 232px（品牌区 + `el-menu` 竖向 router 模式 + 底部用户区）+ `el-main`；登录页整个壳不渲染。
- **菜单结构**：扁平 + `el-menu-item-group` 分组标题，全部一级可达。分组：总览{项目} / 知识库{检索、问答} / 协作{评审、通知(角标)} / 设置{订阅设置、个人设置} / 管理*{产品管理、用户管理}(仅 admin)。
- **高亮归一**：`activeMenu` 纯函数提取到 `src/nav.ts`，最长前缀映射（/projects/*、/browse/*、/history/*、/diff/* → 项目；/reviews/* → 评审），配单测。
- **令牌体系**：`--kb-*` 命名空间 CSS 变量 → 映射 `--el-*`；主色 Indigo #4F46E5 族；背景 #F6F7FB/白卡；圆角 6/8/12；间距 4 倍数；阴影三档低饱和；字体层级 20/16/14/13/12。文件分层 tokens/element-overrides/base/components/index，main.ts 于 EP css 后引入。
- **页面规范**：新增 `PageHeader.vue`（title/description + actions slot）；规范类 `.kb-card`/`.kb-filters`；表头 #F9FAFB 去竖线；统一 el-empty；登录页品牌化。
- **侧栏形态**：浅色白底；主色靛蓝 Indigo；浅色精致、桌面优先 1280px+。

## 关键取舍与风险

- 15 页全量改造 → 分批（令牌+壳层 → 功能页 → 详情/复杂页 → 清扫回归）
- EP menu/表格变量覆盖不全 → 集中在 element-overrides.css，引 EP css 之后
- 装配测试绑定旧顶栏 DOM（若有）→ 只迁选择器不改意图；data-test 全保留（含 nav-unread）

## 测试策略

- 新增 `nav.spec.ts`（activeMenu 归一映射纯函数，TDD）
- 存量回归：pnpm test:unit 全绿、pnpm build（vue-tsc + vite）通过
- 手动走查 spec 17 个验收场景（含 keep-alive/滚动还原/1280px 无横滚）

## Spec Patch

无（需求级无变更，深度设计未发现 delta spec 缺口）。
