# Brainstorm Summary

- Change: setup-product-kb-import-fgv100
- Date: 2026-09-17

## 确认的技术方案

- 导入策略方案 A：探测（svn info/list，自签证书带 `--trust-server-cert-failures unknown-ca`，匿名可读无需账号）→ 全量 `svn checkout` 至 `products/surveillance/fgv100/` → 实测结构 → 配项目级 codegraph.json（exclude SDK 大目录 / deprioritize 通用名目录）→ 项目内 `codegraph init` → 验证。
- 关键顺序约束：必须先建根 `codegraph.json`（exclude products/）并重建根索引验证排除生效，再执行 checkout——防止根 watcher 在 checkout 写入瞬间吞入产品代码。
- 验证协议：结构测量（status + 语言分布）＋ ≥5 符号样例（含中文注释文件）的 explore/callers/impact 抽验（判定：≥3/5 有效调用路径）＋ 根索引边界断言（0 命中）＋ 工作副本断言（svn info/log）。
- 回滚：删项目目录 + 还原根 codegraph.json + 重建根索引，无持久副作用。

## 关键取舍与风险

- 全量 checkout vs sparse：选全量（磁盘充足、update 语义完整、平台 change 直接复用）；>20G 或巨型二进制树时才降级 sparse。
- GBK 中文注释可能影响解析：验证协议专测，异常记录为已知限制。
- 索引规模超预算（DB>2G 或 >30min）：加 exclude 重建。
- 项目索引不留常驻 watch（留给平台 change 评估），CLI 一次性建立 + 只读查询。

## 测试策略

本 change 的测试即验证协议：根索引排除断言、工作副本可用断言、符号/调用链/impact 抽样判定标准（≥3/5、impact 多层调用者）、不达标时 exclude 调整重建复验闭环。

## Spec Patch

无。
