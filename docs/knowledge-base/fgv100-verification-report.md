# FGV100 验证报告（V1-V6）

> 本 change 无单元测试代码；测试即设计文档第 5 节验证协议。V1/V2 硬性，V4-V6 质量性。
> 每条验证记录：命令 + 输出摘录 + 结论 + 日期。

## V1 根索引边界

- [x] 2026-09-17 根目录 `codegraph files --format flat | grep 'products/'` → **0 条 products 路径（PASS）**；`--pattern 'products/**'` → "No files found matching the criteria."（0 文件）。重建命令：`codegraph index --force <仓库根>`（1,588 nodes / 6,253 edges / 345ms），`status -j`：fileCount=27，state=complete。
- [x] 2026-09-17 checkout 后复验：`codegraph files --format flat | grep 'products/'` → 0 条（PASS），checkout 写入瞬间根 watcher 未吞入产品代码。
- [ ] products 已知符号根查询 0 命中（见 Task 8，需项目索引建成后取样）。

## V2 工作副本

- [x] 2026-09-17 `svn checkout --trust-server-cert-failures unknown-ca --non-interactive <SVN_URL> products/surveillance/fgv100` → **Checked out revision 4160**。
- [x] 2026-09-17 `svn info`（本地目录）成功：URL=https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple，Working Copy Root=products/surveillance/fgv100，Revision=r4160。
- [x] 2026-09-17 `svn log -l 10` 成功，含作者/时间/说明（首条：r4156 | wangwenrong260601 | 2026-08-31 | "gb28281 use sip_sharemeory"；r4155 "resolve FGV100 gb28281 bug"——确证 FGV100 产品代码）。
