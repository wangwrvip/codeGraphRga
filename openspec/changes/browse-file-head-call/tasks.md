# Tasks: browse-file-head-call

- [x] 1. RED：project-browse-wiring.spec.ts 补 file-head 插值调用形态断言，先运行确认失败（当前源码是裸 `{{ routePath }}`）
- [x] 2. 修复 BrowseView.vue:31 `{{ routePath }}` → `{{ routePath() }}`，重跑断言转绿，并跑 web 全部单测确认无回归
- [ ] 3. 重打 ops-web 镜像（带代理 build-arg）并更新交付包待传服务器
