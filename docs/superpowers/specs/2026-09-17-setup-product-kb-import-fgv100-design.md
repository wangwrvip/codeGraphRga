---
comet_change: setup-product-kb-import-fgv100
role: technical-design
canonical_spec: openspec
archived-with: 2026-09-17-setup-product-kb-import-fgv100
status: final
---

# Design Doc：产品知识库底座与 FGV100 导入（setup-product-kb-import-fgv100）

> 上游事实源：`openspec/changes/setup-product-kb-import-fgv100/`（proposal/design/specs/tasks）。
> 本文档是其深度技术细化，不重复需求内容。平台级蓝图见 `.comet/batches/product-code-kb-platform.json`。

## 1. 背景与现状

- 仓库 `codeGraphRga` 已装 colbymchenry/codegraph **v1.5.0**：根级 `.codegraph`（27 文件 / 1,588 节点 / 6,253 边，node:sqlite WAL），常驻 daemon 带 watcher。
- 根 `codegraph.json` **尚不存在**（本 change 新建）。
- 本机 `svn 1.9.3`；SVN 服务器 `https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple`，**匿名可读**，https 为自签证书。磁盘可用 450G。
- 非 git 仓库；codegraph 在非 git 项目直接读取 `.gitignore`（若存在）——本仓库无该文件，根级排除一律走 `codegraph.json`。

## 2. 关键顺序约束

根索引 watcher 常驻。若先 checkout 再配排除，checkout 写入 `products/` 的瞬间产品代码即被根索引吞入，事后排除需整棵重建。因此执行顺序固定：

```
① 新建根 codegraph.json（exclude products/）
② codegraph index --force 重建根索引 → 断言 products/ 未入图
③ svn 探测（info/list）
④ svn checkout → products/surveillance/fgv100/
⑤ 实测结构 → 配项目级 codegraph.json
⑥ 项目内 codegraph init → 验证协议
```

## 3. 导入策略（已选定方案 A：探测后全量 + 后调 exclude）

| 备选 | 结论 |
|---|---|
| A. 探测后全量 checkout，实测后调项目 exclude/deprioritize | **采用**：最简单；`svn update` 语义完整（平台 change 直接复用）；exclude 调整后仅重建项目索引，成本低 |
| B. sparse checkout（`--depth emptiness` + 逐目录 set-depth） | 备用：仅当探测显示仓库 >20G 或含巨型二进制树时降级采用 |
| C. svn export | 否决：无 `.svn` 工作副本，无法 `svn log/diff`，违背需求 |

### 3.1 命令细节

```bash
# 探测（只读；自签证书仅放行 unknown-ca 这一类失败）
svn info --trust-server-cert-failures unknown-ca "$SVN_URL"
svn list --trust-server-cert-failures unknown-ca --depth immediates "$SVN_URL"

# 导入
svn checkout --trust-server-cert-failures unknown-ca "$SVN_URL" products/surveillance/fgv100
```

- 凭据：匿名可读，不传 `--username/--password`；若后续服务器策略变化（401），任务阻塞报告并按 open 阶段 design.md 的凭据处理说明向用户索取，不重试猜测。
- 中断恢复：svn checkout 自身可断点续传（重跑同目录继续）；不引入额外断点管理。

## 4. 配置设计

### 4.1 根 `codegraph.json`（新建）

```json
{
  "exclude": ["products/"]
}
```

根索引职责收窄为知识库元结构（openspec 文档、平台代码 apps/packages——后者 change 2 建立）。后续如出现 `mirror/` 等其他数据区，同步追加。

### 4.2 项目级 `products/surveillance/fgv100/codegraph.json`（实测后生成）

- **exclude**（完全不入图）：芯片厂商 SDK 大树、交叉工具链、二进制产物目录。嵌入式常见候选：`mpp/`、`ko/`、`bin/`、`out/`、`obj/`、`lib/`、`output/`、`release/`——以实测目录结构为准，不预置硬编码清单。
- **deprioritize**（入图但不抢占排名）：通用名工具/脚本目录（`tools/`、`scripts/`、`test/` 等）。
- codegraph 内建跳过已覆盖：>1MB 文件、点开头目录（`.svn` 天然不入图）、常见构建目录（`node_modules/dist/build` 等）。
- 判定口径：索引 DB ≤2G 且建索引时长 ≤30 分钟为预算内；超限则收紧 exclude 重建。

## 5. 验证协议（本 change 的测试）

| # | 验证项 | 方法 | 判定标准 |
|---|---|---|---|
| V1 | 根索引边界 | 根目录 `codegraph files`；用 products 下已知符号名在根查询 | 0 条 products 路径；符号 0 命中 |
| V2 | 工作副本 | `svn info`；`svn log -l 10` | 均成功返回；log 含作者/时间/说明 |
| V3 | 结构测量 | `codegraph status`（项目目录内）+ 扩展名统计 | 记录 files/nodes/edges/DB size/语言分布入导入记录 |
| V4 | 符号与调用链 | 核心目录各选 1-2 个非 static 函数（共 ≥5，含 ≥1 个中文注释密集文件）→ `explore`/`callers` | **≥3/5 样例**返回有效源码+调用路径 |
| V5 | 影响面 | 对已知被多处调用的函数 → `impact` | ≥1 样例返回多层调用者（供 change 4 数据可行性证明） |
| V6 | 中文编码 | V4 的中文注释样例 | 符号抽取正常；异常记录为已知限制并评估 deprioritize |

不达标处理（任务 3.4 闭环）：调整 exclude/deprioritize → `codegraph index --force` 重建 → 复验；仍不达标的项以"已知限制"写入知识库文档，不阻塞 change 整体（V1/V2 为硬性，V4-V6 为质量性）。

## 6. 边界与错误处理

- **自签证书**：统一 `--trust-server-cert-failures unknown-ca`（仅该类别，不放宽 cn-mismatch 等）。
- **服务器不可达**：探测阶段失败即阻塞（spec 的"导入前置输入"场景），报告网络/证书/权限三类原因判别。
- **索引 writer 冲突**：项目索引 CLI 一次性建立；不启动项目级 watch（平台 change 评估）；查询只读（WAL 不阻塞）。
- **重复执行/幂等**：重跑 `codegraph init` 幂等；checkout 重跑续传；验证命令只读。
- **回滚**：`rm -rf products/surveillance/fgv100` + 删根 `codegraph.json`（本 change 新建，直接删除即还原）+ `codegraph index --force` 重建根索引。

## 7. 产物与文档

- 知识库 README（根）：目录规范、命名规则、索引策略、导入/同步维护方式、平台蓝图入口；导入记录（规模/结构/SDK 决策）与验证报告（V1-V6 结果）作为其附录或独立文档。
- CLAUDE.md/AGENTS.md 增补：知识库结构速览（数据区只读、查询带 projectPath）。

## 8. 测试策略汇总

本 change 无单元测试代码（纯配置+导入+验证），测试即第 5 节验证协议；所有断言命令写入验证记录，证据（命令输出摘录）汇总供 verify 阶段使用。
