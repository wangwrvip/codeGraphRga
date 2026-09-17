# FGV100 验证报告（V1-V6）

> 本 change 无单元测试代码；测试即设计文档第 5 节验证协议。V1/V2 硬性，V4-V6 质量性。
> 每条验证记录：命令 + 输出摘录 + 结论 + 日期。

## V1 根索引边界

- [x] 2026-09-17 根目录 `codegraph files --format flat | grep 'products/'` → **0 条 products 路径（PASS）**；`--pattern 'products/**'` → "No files found matching the criteria."（0 文件）。重建命令：`codegraph index --force <仓库根>`（1,588 nodes / 6,253 edges / 345ms），`status -j`：fileCount=27，state=complete。
- [ ] checkout 后复验（见 Task 5）。
- [ ] products 已知符号根查询 0 命中（见 Task 8，需项目索引建成后取样）。
