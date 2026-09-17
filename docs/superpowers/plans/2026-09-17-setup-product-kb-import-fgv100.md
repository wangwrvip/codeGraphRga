---
change: setup-product-kb-import-fgv100
design-doc: docs/superpowers/specs/2026-09-17-setup-product-kb-import-fgv100-design.md
base-ref: none  # 本仓库当前非 git 仓库，无基线提交；若 build 阶段先 git init，以首次提交为基线
archived-with: 2026-09-17-setup-product-kb-import-fgv100
---

# 产品知识库底座与 FGV100 SVN 导入 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 在 codeGraphRga 仓库建立 `products/<产品>/<项目>/` 知识库底座，导入 FGV100 SVN 工作副本并建立项目级 codegraph 索引，完成 V1-V6 验证协议，沉淀知识库文档。

**架构：** 根索引通过根 `codegraph.json` 的 `exclude` 收窄为"知识库元结构索引"，整个 `products/` 数据区不入根图；每个导入的项目在自己的目录内持有独立 `.codegraph` 索引，查询时以 `-p/--path <项目目录>`（MCP 为 `projectPath`）定向。FGV100 通过 `svn checkout` 导入（保留 `.svn`，历史查询走 SVN 服务器），项目级 exclude/deprioritize 依据导入后的实测结构配置。

**技术栈：** colbymchenry/codegraph CLI v1.5.0（`init/index/status/query/explore/callers/impact/files`，node:sqlite WAL 后端）；svn 1.9.3（https 自签证书，匿名只读）。

**Spec：**
- 设计文档（本计划的技术事实源）：`docs/superpowers/specs/2026-09-17-setup-product-kb-import-fgv100-design.md`
- 上游 OpenSpec change：`openspec/changes/setup-product-kb-import-fgv100/`（proposal/design/tasks + delta specs）
- Delta specs：`openspec/changes/setup-product-kb-import-fgv100/specs/product-kb-structure/spec.md`、`openspec/changes/setup-product-kb-import-fgv100/specs/svn-project-import/spec.md`

## 全局约束

- **SVN 地址（用户已提供，勿猜测）**：`https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple`
- **所有 svn 命令统一携带** `--trust-server-cert-failures unknown-ca`（仅放行该类别证书失败，不加 `cn-mismatch` 等其他类别）。
- **匿名只读**：不传 `--username/--password`；若出现 401 凭据失败，任务阻塞并向用户报告，不得重试猜测凭据。
- **顺序硬约束（设计文档第 2 节，违反会导致产品代码被根索引吞入、需整棵重建）**：
  ① 新建根 `codegraph.json`（exclude `products/`）→ ② `codegraph index --force` 重建根索引并断言 `products/` 未入图 → ③ svn 探测（info/list）→ ④ svn checkout → ⑤ 实测结构、配项目级 `codegraph.json` → ⑥ 项目内 `codegraph init` + 验证协议。**④ 严禁早于 ② 的断言通过。**
- **本仓库不是 git 仓库**：所有任务无 commit 步骤；每个任务的收尾动作是勾选 `openspec/changes/setup-product-kb-import-fgv100/tasks.md` 对应复选框并记录证据。`git rev-parse HEAD` 会失败，属预期。
- **目录命名**：产品/项目目录名 MUST 匹配 `^[a-z0-9]+(-[a-z0-9]+)*$`（英文 kebab-case）。
- **products/ 数据区只读**：导入后除 `svn update` 等维护操作外不得手改产品代码；平台自身代码将来放 `apps/`，文档放 `docs/`。
- **验证分级**：V1/V2 为硬性达标项（不过必须修）；V4-V6 为质量性项（尽力达标，不达标以"已知限制"记录，不阻塞 change）。
- **索引预算**：项目索引 DB ≤2G 且建索引时长 ≤30 分钟；超限收紧 exclude 后重建。
- **根索引排除一律走根 `codegraph.json`**，不依赖 `.gitignore` 语义（本仓库非 git、无 `.gitignore`）。
- **环境变量不跨命令持久**：每个命令块内先定义 `REPO`/`FGV100`/`SVN_URL` 再使用；一律绝对路径。
- **产物语言**：全部知识库文档用中文撰写。
- codegraph CLI 已确认可用子命令与参数：`index -f/--force [path]`、`init [path]`、`status [-j] [path]`、`query -p <path> -l <n> <search>`、`explore -p <path> <query...>`、`callers -p <path> -l <n> <symbol>`、`impact -p <path> -d <depth> <symbol>`、`files -p <path> [--pattern <glob>] [--format flat|tree]`、`uninit [path]`。

## 执行顺序总览

```
Task 1 (1.1)  products/ 目录骨架 + 数据区说明
Task 2 (1.2)  根 codegraph.json exclude          ┐ ①
Task 3 (1.3)  重建根索引 + V1 路径断言             ┘ ② ── 断言通过前禁止 checkout
Task 4 (2.1)  svn 探测                              ③
Task 5 (2.2)  svn checkout + V2 + V1 复验           ④
Task 6 (2.3)  结构/规模实测 + 导入记录（V3 前半）    ⑤
Task 7 (3.1)  项目级 codegraph.json + codegraph init
Task 8 (3.2)  符号/调用链验证 V4 + 中文编码 V6 + V1 符号断言   ⑥
Task 9 (3.3)  影响面验证 V5
Task 10 (3.4) 质量闭环（不达标时调整→重建→复验）
Task 11 (4.1) 知识库 README
Task 12 (4.2) CLAUDE.md / AGENTS.md 增补
Task 13 (4.3) 验证证据汇总（验证报告定稿）
Task 14      终检：验证协议 V1-V6 全量对照 + tasks.md 全勾确认
```

（括号内为 tasks.md 条目编号，全文 14 个条目 1:1 对应。）

## 文件结构

| 动作 | 路径 | 职责 |
|---|---|---|
| Create | `codegraph.json`（仓库根） | 根索引排除配置：`{"exclude": ["products/"]}` |
| Create | `products/README.md` | 数据区说明：四个产品位、命名规范、只读约定（避免空目录占位） |
| Create（svn 产物） | `products/surveillance/fgv100/**`（含 `.svn/`） | FGV100 SVN 工作副本，不手写 |
| Create | `products/surveillance/fgv100/codegraph.json` | 项目级 exclude/deprioritize（实测后生成） |
| Create（CLI 产物） | `products/surveillance/fgv100/.codegraph/` | 项目独立索引（`codegraph init` 生成） |
| Create | `README.md`（仓库根） | 知识库说明文档（Task 11） |
| Create | `docs/knowledge-base/fgv100-import-record.md` | 导入记录：规模/结构/语言分布/SDK 决策（Task 6 建，Task 10 补） |
| Create | `docs/knowledge-base/fgv100-verification-report.md` | 验证报告：V1-V6 证据（Task 3 建，Task 8/9/10/13 补） |
| Modify | `CLAUDE.md`（根，62 行，末尾追加） | 知识库结构速览（Task 12） |
| Modify | `AGENTS.md`（根，16 行，comet 块之后追加） | 同上（Task 12） |
| Modify | `openspec/changes/setup-product-kb-import-fgv100/tasks.md` | 每任务收尾勾选对应复选框 |

## 验证协议 ↔ 任务对照（本 change 的"测试"即 V1-V6）

| # | 验证项 | 判定标准 | 落点 |
|---|---|---|---|
| V1 | 根索引边界 | `codegraph files` 0 条 products 路径；根查询 products 已知符号 0 命中 | Task 3（路径断言）、Task 5（checkout 后复验）、Task 8（符号断言） |
| V2 | 工作副本 | `svn info`、`svn log -l 10` 均成功；log 含作者/时间/说明 | Task 5 |
| V3 | 结构测量 | files/nodes/edges/DB size/语言分布记入导入记录 | Task 6 + Task 7 |
| V4 | 符号与调用链 | ≥5 个非 static 样例（含 ≥1 中文注释密集文件）中 **≥3/5** 返回有效源码+调用路径 | Task 8 |
| V5 | 影响面 | ≥1 样例 `impact` 返回多层调用者 | Task 9 |
| V6 | 中文编码 | 中文注释样例符号抽取正常；异常记为已知限制并评估 deprioritize | Task 8 |

## 执行前自检（一次性，只读，不占任务号）

```bash
which codegraph svn && codegraph --version && svn --version --quiet
df -h /home | tail -1          # 可用磁盘应 ≥ 400G（当前基线 450G）
codegraph status -j -p /home/wangwenrong/work/wangwrtest/codeGraphRga | head -5
ls /home/wangwenrong/work/wangwrtest/codeGraphRga/codegraph.json 2>/dev/null || echo "根 codegraph.json 不存在（预期，Task 2 新建）"
```

预期：codegraph 1.5.0、svn 1.9.3、根索引 initialized:true（基线 27 文件/1588 节点/6253 边）。任何一项不符先停下核对设计文档第 1 节。

---

### Task 1: products/ 目录骨架与数据区说明（tasks.md 1.1）

**Files:**
- Create: `products/README.md`
- Create（目录）: `products/surveillance/`

**Interfaces:**
- Consumes: 无（首个任务）。
- Produces: `products/surveillance/` 目录（Task 5 checkout 的目标父目录）；`products/README.md`（Task 11 根 README 链接它）。

- [x] **Step 1: 创建目录与数据区说明文件**

`products/` 下只实建 `surveillance/`，其余三个产品位以文档说明预留（不建空目录）。写入 `products/README.md`：

```markdown
# products/ 产品代码数据区

本目录是产品线代码知识库的数据区，只存放各项目的 SVN 工作副本，不存放手写代码或文档。

## 产品位（products/<产品>/<项目>/ 两级结构）

| 产品位 | 说明 | 状态 |
|---|---|---|
| surveillance/ | 安防监控 | 已启用（首个项目：fgv100） |
| router/ | 路由器 | 预留（尚未导入项目） |
| industrial-pc/ | 工控机 | 预留（尚未导入项目） |
| mcu/ | 单片机 | 预留（尚未导入项目） |

## 约定

- 目录名一律英文 kebab-case（`^[a-z0-9]+(-[a-z0-9]+)*$`），禁止中文与大写。
- 本数据区**只读**：只允许 `svn update` / `svn cleanup` 等工作副本维护操作，不手工修改产品代码。
- 整个 `products/` 被根 `codegraph.json` 排除在根索引之外；每个项目在自己的目录内建独立 `.codegraph` 索引，查询时指定项目路径（`codegraph <cmd> -p <项目目录>`，MCP 工具用 `projectPath`）。
- 导入与同步维护方式见仓库根 `README.md`（知识库说明文档）。
```

```bash
mkdir -p /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance
# 然后用编辑器写入 /home/wangwenrong/work/wangwrtest/codeGraphRga/products/README.md（内容如上）
```

- [x] **Step 2: 验证目录骨架**

```bash
ls -la /home/wangwenrong/work/wangwrtest/codeGraphRga/products/
```

预期：仅 `surveillance/` 一个子目录 + `README.md`，无 `router/`、`industrial-pc/`、`mcu/` 空目录。

- [x] **Step 3: 勾选 tasks.md 1.1**

将 `openspec/changes/setup-product-kb-import-fgv100/tasks.md` 中 1.1 的 `- [ ]` 改为 `- [x]`。

**判定标准：** Step 2 输出符合预期。
**回滚：** `rm -rf /home/wangwenrong/work/wangwrtest/codeGraphRga/products`。
**说明：** 此刻根 watcher 可能吞入 `products/README.md`，属预期——Task 3 重建根索引（含 exclude）后即清除，V1 断言在重建之后执行。

---

### Task 2: 根 codegraph.json 排除配置（tasks.md 1.2，顺序约束 ①）

**Files:**
- Create: `codegraph.json`（仓库根）

**Interfaces:**
- Consumes: 无。
- Produces: 根索引排除配置（Task 3 重建的输入）；根索引职责边界的物化（"根索引只覆盖知识库元结构与文档"）。

- [x] **Step 1: 新建根 codegraph.json**

写入 `/home/wangwenrong/work/wangwrtest/codeGraphRga/codegraph.json`（当前不存在，直接新建）：

```json
{
  "exclude": ["products/"]
}
```

- [x] **Step 2: 校验 JSON 合法性**

```bash
cat /home/wangwenrong/work/wangwrtest/codeGraphRga/codegraph.json | python3 -m json.tool
```

预期：原样打印（合法 JSON）。

- [x] **Step 3: 在导入记录文档中登记根索引职责边界**

创建 `/home/wangwenrong/work/wangwrtest/codeGraphRga/docs/knowledge-base/fgv100-import-record.md`，首节写入：

```markdown
# FGV100 导入记录

- SVN URL：https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple（匿名只读，自签证书，统一 --trust-server-cert-failures unknown-ca）
- 导入方式：svn checkout 全量（设计文档方案 A），保留 .svn 工作副本

## 根索引职责边界（tasks.md 1.2）

- 仓库根新建 `codegraph.json`：`{"exclude": ["products/"]}`。
- 根索引只覆盖知识库元结构与文档（openspec/、docs/、.comet/ 等）；产品代码一律在项目目录内建独立索引。
- 根级排除一律走根 `codegraph.json`（本仓库非 git、无 .gitignore）；后续若出现 `mirror/` 等其他数据区，同步追加 exclude。
```

- [x] **Step 4: 勾选 tasks.md 1.2**

**判定标准：** Step 2 通过；`codegraph.json` 内容与设计文档 4.1 节一致。
**回滚：** `rm /home/wangwenrong/work/wangwrtest/codeGraphRga/codegraph.json`（本 change 新建，删除即还原）。

---

### Task 3: 重建根索引并验证排除生效（tasks.md 1.3，顺序约束 ② + V1 路径断言）

**Files:**
- Create: `docs/knowledge-base/fgv100-verification-report.md`（V1 首条证据）

**Interfaces:**
- Consumes: Task 2 的根 `codegraph.json`。
- Produces: 重建后的根索引（products/ 不入图）——这是允许执行 Task 5 checkout 的**前置闸门**；`fgv100-verification-report.md`（Task 8/9/10/13 追加）。

- [x] **Step 1: 重建根索引（watcher 常驻，exclude 变更必须整棵重建）**

```bash
codegraph index --force /home/wangwenrong/work/wangwrtest/codeGraphRga
```

（`--force` 按设计文档 3.1/第 2 节统一使用；仓库路径位于 /home 之下，该标志同时满足"路径形似 home 目录仍允许索引"的防护。）预期：命令成功结束、state complete。仓库仅 27 文件，秒级完成。

- [x] **Step 2: V1 路径断言 —— 根索引 0 条 products 路径**

```bash
codegraph files -p /home/wangwenrong/work/wangwrtest/codeGraphRga --format flat | grep 'products/' && echo "FAIL: products 路径入图" || echo "PASS: 0 条 products 路径"
codegraph files -p /home/wangwenrong/work/wangwrtest/codeGraphRga --pattern 'products/**' --format flat | wc -l   # 预期 0
codegraph status -j -p /home/wangwenrong/work/wangwrtest/codeGraphRga | python3 -c "import json,sys; d=json.load(sys.stdin); print('fileCount=', d['fileCount'], 'state=', d['index']['state'])"
```

预期：PASS；pattern 计数 0；fileCount 与基线同量级（≥27，新增的 docs/plans 文件可能让计数略增），state=complete。

- [x] **Step 3: 记录 V1 首条证据**

创建 `/home/wangwenrong/work/wangwrtest/codeGraphRga/docs/knowledge-base/fgv100-verification-report.md`：

```markdown
# FGV100 验证报告（V1-V6）

> 本 change 无单元测试代码；测试即设计文档第 5 节验证协议。V1/V2 硬性，V4-V6 质量性。
> 每条验证记录：命令 + 输出摘录 + 结论 + 日期。

## V1 根索引边界

- [x] <日期> 根目录 `codegraph files --format flat | grep 'products/'` → 0 条 products 路径（PASS）。
- [x] checkout 后复验（见 Task 5）。
- [x] products 已知符号根查询 0 命中（见 Task 8，需项目索引建成后取样）。
```

（后两行由 Task 5 / Task 8 勾选并补证据。）

- [x] **Step 4: 勾选 tasks.md 1.3**

**判定标准（硬性，V1）：** Step 2 三条命令全部符合预期。**不通过禁止进入 Task 5**（checkout），先排查 exclude 配置与重建是否生效。
**回滚：** `rm /home/wangwenrong/work/wangwrtest/codeGraphRga/codegraph.json && codegraph index --force /home/wangwenrong/work/wangwrtest/codeGraphRga`。

---

### Task 4: SVN 连通性探测（tasks.md 2.1，顺序约束 ③）

**Files:**
- 无新文件（证据追加到导入记录）。

**Interfaces:**
- Consumes: 用户提供的 SVN 地址（全局约束）。
- Produces: 连通性结论 + 仓库顶层结构初判（Task 5/6 的输入；若 >20G 或含巨型二进制树则触发设计文档方案 B 降级评估）。

- [x] **Step 1: svn info 探测（只读）**

```bash
SVN_URL=https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple
svn info --trust-server-cert-failures unknown-ca "$SVN_URL"
```

预期：返回 URL、Repository UUID、Last Changed Rev/Date 等字段。

- [x] **Step 2: svn list 顶层结构探测（只读）**

```bash
SVN_URL=https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple
svn list --trust-server-cert-failures unknown-ca --depth immediates "$SVN_URL"
```

预期：列出仓库顶层目录/文件（后续 Task 6/7 判断 SDK 大树的初判依据）。

- [x] **Step 3: 失败判别与阻塞处理（仅失败时执行）**

失败按三类判别并**阻塞报告**（spec"导入前置输入"场景：不猜测、不重试、不产生半成品）：
- 网络/服务器不可达（timeout、connection refused）→ 报告网络原因；
- 证书类别非 unknown-ca（如 cn-mismatch）→ 报告证书问题，**不得**放宽 `--trust-server-cert-failures` 类别；
- 401/凭据失败 → 按 open 阶段 design.md 凭据处理说明向用户索取凭据，不传猜测的 `--username/--password`。

- [x] **Step 4: 探测结论写入导入记录并勾选 tasks.md 2.1**

在 `docs/knowledge-base/fgv100-import-record.md` 追加：

```markdown
## SVN 探测（tasks.md 2.1）

- `svn info` 成功：Last Changed Rev = <rXXXX>，Date = <日期>。
- `svn list --depth immediates` 顶层条目：<逐项列出>。
- 结论：匿名只读可用；初判是否含厂商 SDK 大树（供 2.3/3.1 参考）。
```

**判定标准：** Step 1/2 均成功返回（spec Scenario"导入前置输入"反向达成）。失败则本任务即 change 阻塞点。
**回滚：** 无（只读操作）。

---

### Task 5: svn checkout 导入与工作副本验证（tasks.md 2.2，顺序约束 ④ + V2 + V1 复验）

**Files:**
- Create（svn 产物）: `products/surveillance/fgv100/**`

**Interfaces:**
- Consumes: Task 3 通过的 V1 断言（**硬前置**）；Task 4 的连通性结论；Task 1 的目录骨架。
- Produces: FGV100 工作副本（Task 6/7/8/9 的操作对象）。

- [x] **Step 0: 前置闸门确认**

确认 Task 3 的 V1 路径断言已 PASS（验证报告已勾选）。未通过则停止，回到 Task 3 排查。**这是设计文档第 2 节顺序约束的落点。**

- [x] **Step 1: 执行 svn checkout**

```bash
SVN_URL=https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple
svn checkout --trust-server-cert-failures unknown-ca "$SVN_URL" /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
```

执行方式：先以 timeout 600000 前台运行；若 10 分钟超时，改为后台运行（`run_in_background`）并等待完成通知。**中断恢复**：checkout 天然断点续传——对同一目录重跑同命令即继续，无需额外断点管理；若目录处于锁定/中间态先跑 `svn cleanup /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100` 再重跑。

- [x] **Step 2: V2 之 svn info（本地工作副本）**

```bash
svn info --trust-server-cert-failures unknown-ca /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
```

预期：成功返回 URL（与 `$SVN_URL` 一致）、Revision、Working Copy Root 等（spec Scenario"导入后工作副本可用"）。

- [x] **Step 3: V2 之 svn log（历史经由服务器）**

```bash
svn log -l 10 --trust-server-cert-failures unknown-ca /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
```

预期：返回最近 10 条提交，每条含作者/日期/说明（spec Scenario"查询提交历史"）。

- [x] **Step 4: V1 复验 —— checkout 完成瞬间根 watcher 未吞入产品代码**

```bash
codegraph files -p /home/wangwenrong/work/wangwrtest/codeGraphRga --format flat | grep 'products/' && echo "FAIL: products 路径入根图" || echo "PASS: 根索引仍无 products 路径"
```

预期：PASS。若 FAIL：立即停止后续任务，检查根 `codegraph.json` 是否被改动，修复后重跑 Task 3 Step 1-2。

- [x] **Step 5: 证据落盘并勾选 tasks.md 2.2**

验证报告 V1 节勾选"checkout 后复验"并粘贴 Step 4 输出；新增 V2 节：

```markdown
## V2 工作副本

- [x] <日期> `svn info`（本地目录）成功：URL=<...>，Revision=rXXXX。
- [x] <日期> `svn log -l 10` 成功：最近提交作者/时间/说明正常（首条：rXXXX | <author> | <date> | <msg 摘录>）。
```

**判定标准（硬性，V2）：** Step 2/3 成功且含作者/时间/说明；Step 4 PASS。
**回滚：** `rm -rf /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100`（必要时先 `svn cleanup`）。

---

### Task 6: 结构/规模实测与导入记录（tasks.md 2.3，顺序约束 ⑤ 前半 + V3 前半）

**Files:**
- Modify: `docs/knowledge-base/fgv100-import-record.md`（实测数据章节）

**Interfaces:**
- Consumes: Task 5 的工作副本。
- Produces: 规模/语言分布/顶层结构与 SDK 大树清单——Task 7 配置项目 exclude/deprioritize 的**直接输入**；方案 A/B 决策复核点。

- [x] **Step 1: 体积与文件数**

```bash
FGV100=/home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
du -sh "$FGV100"
find "$FGV100" -type f -not -path '*/.svn/*' | wc -l
```

预期：记录总体积与文件数（排除 `.svn` 元数据）。

- [x] **Step 2: 语言/扩展名分布 Top20**

```bash
FGV100=/home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
find "$FGV100" -type f -not -path '*/.svn/*' | sed 's/.*\.//' | sort | uniq -c | sort -rn | head -20
```

- [x] **Step 3: 顶层与二级目录结构 + 各目录体积排名（SDK 大树识别）**

```bash
FGV100=/home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
find "$FGV100" -maxdepth 2 -not -path '*/.svn*' -type d | sort
du -sh "$FGV100"/*/ 2>/dev/null | sort -rh | head -15
```

- [x] **Step 4: 方案复核与 SDK 决策**

按设计文档第 3 节判定：
- 若工作副本 >20G 或存在巨型二进制树 → 停下评估降级方案 B（sparse checkout：`--depth emptiness` + 逐目录 `svn update --set-depth`），并把决策记入导入记录后再继续（方案 B 属设计文档预留的降级路径，需在记录中写明理由）；
- 否则维持方案 A。识别出的芯片厂商 SDK/交叉工具链/构建输出大目录（嵌入式常见候选：`mpp/`、`ko/`、`bin/`、`out/`、`obj/`、`lib/`、`output/`、`release/`——**以实测为准，不硬编码套用**）逐个登记为 Task 7 的 exclude 候选。

- [x] **Step 5: 写入导入记录并勾选 tasks.md 2.3**

在 `docs/knowledge-base/fgv100-import-record.md` 追加"## 实测记录（tasks.md 2.3）"，逐条登记 Step 1-3 输出与 Step 4 决策（含每个 exclude 候选目录的体积/文件数/判定理由）。

**判定标准：** 导入记录含体积、文件数、扩展名 Top20、目录结构、SDK 候选清单及方案 A/B 结论。
**回滚：** 无独立回滚（记录文档随整体回滚删除）。

---

### Task 7: 项目级 codegraph.json 与项目索引（tasks.md 3.1，顺序约束 ⑤ 后半 + ⑥ 前半 + V3 后半）

**Files:**
- Create: `products/surveillance/fgv100/codegraph.json`
- Create（CLI 产物）: `products/surveillance/fgv100/.codegraph/`

**Interfaces:**
- Consumes: Task 6 的 exclude/deprioritize 候选清单。
- Produces: 项目独立索引——Task 8/9 查询的对象（查询一律 `codegraph <cmd> -p /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100 ...`）。

- [x] **Step 1: 依据实测清单生成项目 codegraph.json**

对 Task 6 Step 3 列出的每个顶层目录按规则归类：
- **exclude**（完全不入图）：芯片厂商 SDK 大树、交叉工具链、二进制/构建产物目录（判定依据 = Task 6 登记的体积/文件类型/是否第三方 authored）；
- **deprioritize**（入图但不抢占排名）：通用名工具/脚本/测试目录（如 `tools/`、`scripts/`、`test/`）；
- codegraph 内建已跳过（无需配置）：>1MB 文件、点开头目录（`.svn` 天然不入图）、`node_modules/dist/build` 等常见构建目录。

写入 `/home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100/codegraph.json`（键名固定，数组条目**必须**来自 Task 6 实测登记，示例结构如下）：

```json
{
  "exclude": ["<实测判定为 SDK/工具链/产物的大目录，如 mpp/、ko/ 等>"],
  "deprioritize": ["<实测判定为通用名工具/脚本/测试目录，如 tools/、scripts/ 等>"]
}
```

若实测显示无任何目录需要排除/降级，则写入 `{"exclude": [], "deprioritize": []}` 并在导入记录注明"实测无需排除"。

- [x] **Step 2: JSON 校验**

```bash
cat /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100/codegraph.json | python3 -m json.tool
```

- [x] **Step 3: 项目内建立索引（CLI 一次性建立，不启动项目级 watch）**

```bash
codegraph init /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
```

执行方式：先以 timeout 600000 前台运行；超时则后台运行并等待完成（`codegraph init` 幂等，重跑安全）。**预算：≤30 分钟**；超预算进入 Task 10 收紧 exclude 重建。

- [x] **Step 4: 确认未启动项目级 daemon（设计文档第 6 节：不启动项目级 watch）**

```bash
codegraph daemon
```

若列出 fgv100 对应的后台 daemon：交互选择该条目停止（**不要停根项目的 daemon**）。交互不可用时记录为已知事项后继续——项目索引查询只读（WAL 不阻塞），不受影响。

- [x] **Step 5: V3 —— 索引统计落盘（spec Scenario"索引建成"）**

```bash
codegraph status -j -p /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100 | python3 -c "import json,sys; d=json.load(sys.stdin); print('files=',d['fileCount'],'nodes=',d['nodeCount'],'edges=',d['edgeCount'],'dbBytes=',d['dbSizeBytes'],'langs=',d.get('languages'),'state=',d['index']['state'])"
```

预期：`.codegraph/` 存在且 nodeCount **非零**、state=complete、DB ≤2G。将输出与 Task 6 的语言分布一起写入导入记录"## 项目索引（tasks.md 3.1）"（V3 完成）。

- [x] **Step 6: 勾选 tasks.md 3.1**

**判定标准：** status 报告非零符号数（spec 硬性 Scenario）；DB ≤2G、建索引 ≤30 分钟（预算）。
**回滚：** `codegraph uninit /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100`（删除项目 `.codegraph/`）+ `rm .../fgv100/codegraph.json`。

---

### Task 8: 符号/调用链/中文编码验证（tasks.md 3.2 + V4 + V6 + V1 符号断言）

**Files:**
- Modify: `docs/knowledge-base/fgv100-verification-report.md`

**Interfaces:**
- Consumes: Task 7 的项目索引（查询用 `-p "$FGV100"`）。
- Produces: V4/V6/V1(符号) 结论；样例符号清单（Task 9 复用其中的多处调用者样例）。

- [x] **Step 1: 选取 ≥5 个验证样例（含 ≥1 个中文注释密集文件）**

```bash
FGV100=/home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
# 中文/非 ASCII 注释文件候选（UTF-8 与 GBK 均命中高位字节）
grep -rlP '[\x80-\xff]' --include='*.c' --include='*.cpp' --include='*.h' "$FGV100" --exclude-dir=.svn 2>/dev/null | head -10
# 核心业务目录定位（按 Task 6 结构记录挑 1-2 个非 SDK 目录）
```

选样规则：核心目录（非 exclude/deprioritize 的业务目录）各选 1-2 个**非 static** 函数，共 ≥5 个；其中 ≥1 个来自上面命中的中文注释密集文件。对每个样例用 `grep -n "<函数名>" <文件>` 确认真实存在后登记符号名与文件路径。

- [x] **Step 2: 逐样例执行 explore + callers（V4）**

对每个样例符号（示例占位 `<Sym>` 为 Step 1 实选符号名）：

```bash
FGV100=/home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
codegraph explore -p "$FGV100" "<Sym>"
codegraph callers -p "$FGV100" "<Sym>" -l 10
```

判定：该样例"有效"= explore 返回符号源码（非空、非 not found）**且**能给出调用关系（callers 有结果，或 explore 输出含 call path）。汇总有效数 n/总数 N。

- [x] **Step 3: V1 符号断验 —— 根索引对 products 符号 0 命中（V1 收口）**

```bash
REPO=/home/wangwenrong/work/wangwrtest/codeGraphRga
codegraph query -p "$REPO" -l 5 "<Sym>"    # <Sym> 取 Step 2 的任一项目符号
```

预期：根查询 0 命中（返回空/无匹配）。在验证报告 V1 节勾选第三项并粘贴输出。

- [x] **Step 4: 项目索引独立性抽检（spec Scenario"项目索引可独立查询"）**

```bash
REPO=/home/wangwenrong/work/wangwrtest/codeGraphRga
FGV100=$REPO/products/surveillance/fgv100
codegraph query -p "$REPO" -l 5 "resume"    # 根索引 JS 符号稳定命中；从结果中任取一个符号名记为 ROOTSYM
codegraph query -p "$FGV100" -l 5 "<ROOTSYM>"
```

预期：第一条返回 ≥1 个根索引符号（已实测 "resume" 命中 5 个）；该符号在项目索引内 0 命中（两索引互不污染）。

- [x] **Step 5: V6 —— 中文注释样例符号抽取**

对 Step 1 选出的中文注释文件样例，检查 Step 2 的 explore 输出：源码片段中中文注释是否正常呈现、符号名是否正确抽取（乱码/丢符号即异常）。对异常文件用 `file "<文件路径>"` 记录编码（UTF-8/GB 区分）。

- [x] **Step 6: 结论落盘并勾选 tasks.md 3.2**

验证报告追加（spec Requirement"索引质量验证"的证据）：

```markdown
## V4 符号与调用链

| # | 符号 | 文件 | explore 源码 | 调用路径 | 有效 |
|---|---|---|---|---|---|
| 1 | <Sym1> | <path> | 是/否 | 是/否 | ✓/✗ |
（≥5 行）
- 结论：n/5 有效（判定线 ≥3/5）→ 达标/未达标（未达标进入 Task 10 闭环）。

## V6 中文编码

- 样例 <文件>（编码 <UTF-8/GBK>）：符号抽取正常 / 异常现象描述。
- 结论：……（异常则记"已知限制"并评估对所在目录 deprioritize）
```

**判定标准：** V4 达标线 **≥3/5 样例有效**（质量性）；V1 符号断言 0 命中（硬性）；V6 有明确结论（质量性）。
**回滚：** 无（只读查询 + 文档）。

---

### Task 9: 影响面查询验证（tasks.md 3.3 + V5）

**Files:**
- Modify: `docs/knowledge-base/fgv100-verification-report.md`

**Interfaces:**
- Consumes: Task 8 的样例清单与项目索引。
- Produces: V5 结论（change 4"影响面通知"的数据可行性证明，写入知识库文档供其引用）。

- [x] **Step 1: 找出被多处调用的函数**

从 Task 8 样例（或再加测若干核心符号）中筛选：

```bash
FGV100=/home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
codegraph callers -p "$FGV100" -j -l 20 "<Sym>" | python3 -c "import json,sys; d=json.load(sys.stdin); print('callers=', len(d) if isinstance(d,list) else d)"
```

重复至找到 callers 计数 ≥2 的符号（≥1 个即满足 V5 样例要求，可多测 2-3 个增强说服力）。

- [x] **Step 2: 执行 impact（V5）**

```bash
FGV100=/home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
codegraph impact -p "$FGV100" -d 2 "<Sym>"
```

预期：返回直接调用者及第二层受影响代码（多层影响半径），非空。

- [x] **Step 3: 结论落盘并勾选 tasks.md 3.3**

验证报告追加：

```markdown
## V5 影响面

- [x] <日期> `<Sym>`：callers=<n>（≥2），`impact -d 2` 返回 <直接调用者数> 个直接 + <第二层数> 个间接受影响符号（输出摘录粘贴）。
- 结论：影响半径可用 / 不可用（不可用进入 Task 10；仍不可用记"已知限制"，供 change 4 风险评估）。
```

**判定标准（质量性）：** ≥1 样例返回多层调用者。
**回滚：** 无。

---

### Task 10: 质量问题闭环（tasks.md 3.4，条件执行）

**Files:**
- Modify: `products/surveillance/fgv100/codegraph.json`
- Modify: `docs/knowledge-base/fgv100-import-record.md`、`docs/knowledge-base/fgv100-verification-report.md`

**Interfaces:**
- Consumes: Task 7 配置 + Task 8/9 的不达标项清单。
- Produces: 复验后的最终结论（或"已知限制"记录）。

**触发条件（任一即执行本任务，否则直接勾选 3.4 并注明"无需闭环"）：** V4 有效数 <3/5；V5 无多层结果；索引 DB >2G 或建索引 >30 分钟；V6 异常。

- [x] **Step 1: 定位并调整配置**

按不达标现象调整 `products/surveillance/fgv100/codegraph.json`：
- 解析质量问题集中在某 SDK/生成代码目录 → 该目录从 deprioritize 升级为 exclude（或新增 exclude）；
- V6 中文乱码且仅限个别目录 → 对该目录评估 deprioritize；
- 体积/时长超预算 → 按导入记录的目录体积排名追加 exclude 最大的非核心目录。

每次只改一类配置并记录改动理由（便于归因）。

- [x] **Step 2: 重建项目索引并复验**

```bash
codegraph index --force /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100
codegraph status -j -p /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100 | python3 -c "import json,sys; d=json.load(sys.stdin); print('files=',d['fileCount'],'nodes=',d['nodeCount'],'dbBytes=',d['dbSizeBytes'])"
```

然后**仅重跑**失败项对应的验证步骤（Task 8 Step 2/5 或 Task 9 Step 2 的命令，逐条照原命令执行）。

- [x] **Step 3: 终态判定**

- 复验达标 → 更新验证报告对应行为最新结果；
- 仍不达标 → 该项定性为"已知限制"写入验证报告（含现象、已尝试的调整、对使用的影响），**不阻塞 change 收尾**（V1/V2 硬性项不适用本豁免；若 V1/V2 在复验中劣化则必须继续修复）。

- [x] **Step 4: 沉淀最终结论并勾选 tasks.md 3.4**

导入记录追加"## SDK/排除策略最终决策"（含 Task 10 的每轮调整与理由）；验证报告对应条目更新为最终结论。

**判定标准：** 每个原不达标项均有"复验达标"或"已知限制+理由"的明确终态。
**回滚：** 配置调整本身可逆（还原 `codegraph.json` 后 `codegraph index --force` 重建）。

---

### Task 11: 知识库 README（tasks.md 4.1）

**Files:**
- Create: `README.md`（仓库根，当前不存在）

**Interfaces:**
- Consumes: Task 1-10 的最终事实（目录规范、索引策略、导入记录、验证结论、平台蓝图文件）。
- Produces: 知识库入口文档（spec Requirement"知识库说明文档"；新成员理解布局的唯一入口）。

- [x] **Step 1: 编写根 README.md**

写入 `/home/wangwenrong/work/wangwrtest/codeGraphRga/README.md`，章节与必含内容如下（数据处引用导入记录/验证报告，不复制数值）：

```markdown
# codeGraphRga 产品线代码知识库

（一句话：四条产品线 SVN 代码的统一知识库底座，codegraph 索引 + 后续 Web 平台。）

## 目录结构

- `products/<产品>/<项目>/`：代码数据区（**只读**，只放 SVN 工作副本）。产品位与命名规范见 `products/README.md`：surveillance（已启用，首个项目 fgv100）、router / industrial-pc / mcu（预留）。目录名英文 kebab-case（`^[a-z0-9]+(-[a-z0-9]+)*$`）。
- `docs/`：知识库文档（导入记录 `docs/knowledge-base/fgv100-import-record.md`、验证报告 `docs/knowledge-base/fgv100-verification-report.md`）。
- `openspec/`：变更规格。
- 平台自身代码将放 `apps/`（后续 change 建立），不得混入 `products/`。

## 索引策略

- 根索引：仓库根 `codegraph.json` 以 `exclude: ["products/"]` 排除整个数据区，只覆盖知识库元结构与文档。根级排除一律改根 `codegraph.json`（本仓库非 git，不依赖 .gitignore），改后需 `codegraph index --force <仓库根>` 整棵重建。
- 项目索引：每个项目在自己目录内独立建 `.codegraph`（项目内 `codegraph.json` 控制 exclude/deprioritize，厂商 SDK 不入图）。
- 查询方式：CLI `codegraph <cmd> -p <项目目录>`（如 `codegraph explore -p products/surveillance/fgv100 "<符号>"`）；MCP 工具传 `projectPath`。根查询永远查不到产品代码，属预期。

## SVN 导入与同步维护

- 导入：`svn checkout --trust-server-cert-failures unknown-ca <SVN_URL> products/<产品>/<项目>`（服务器 https 自签证书、匿名只读；本机 svn 1.9.3）。
- 同步：项目目录内 `svn update --trust-server-cert-failures unknown-ca`；中断后重跑 checkout 同目录续传，锁定先 `svn cleanup`。
- 同步/重建项目索引：结构或 exclude 变更后 `codegraph index --force <项目目录>`；仅代码变更 `codegraph sync <项目目录>`。
- FGV100 实际数据（规模/语言分布/SDK 排除决策）见导入记录。

## 平台蓝图

后续 Web 平台（轮询监听、影响面通知、AI 初审等，共 5 个 change）的总体规划见 `.comet/batches/product-code-kb-platform.json`；本仓库当前为其第 1 个 change（底座）的产物。
```

- [x] **Step 2: 校验文档内链有效**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga 2>/dev/null; ls products/README.md docs/knowledge-base/fgv100-import-record.md docs/knowledge-base/fgv100-verification-report.md .comet/batches/product-code-kb-platform.json
```

预期：README 中引用的四个路径全部存在。

- [x] **Step 3: 勾选 tasks.md 4.1**

**判定标准（spec Scenario"新成员理解知识库布局"）：** README 覆盖目录规范、如何定位产品项目代码、如何重建索引、SVN 导入/同步方式、平台蓝图入口，且引用路径真实存在。
**回滚：** `rm /home/wangwenrong/work/wangwrtest/codeGraphRga/README.md`。

---

### Task 12: CLAUDE.md / AGENTS.md 增补（tasks.md 4.2）

**Files:**
- Modify: `CLAUDE.md`（根，当前 62 行，文件末尾追加）
- Modify: `AGENTS.md`（根，当前 16 行，comet-ambient-resume 块之后追加；**不得改动 comet 托管块内部**）

**Interfaces:**
- Consumes: Task 11 确定的知识库结构口径。
- Produces: AI 协作代理的知识库速览（数据区只读、查询带 projectPath）。

- [x] **Step 1: 两个文件追加同一段速览**

在 `CLAUDE.md` 末尾与 `AGENTS.md` 的 comet 块之后，追加：

```markdown

## 产品知识库速览

- `products/<产品>/<项目>/` 是代码数据区，**只读**：只允许 `svn update`/`svn cleanup` 等工作副本维护操作，禁止手工修改其中代码（查询/分析/重构建议一律以只读方式给出）。
- 根索引排除整个 `products/`：在仓库根查询**查不到**产品代码符号，属预期。查产品代码必须显式指定项目目录——CLI 加 `-p <项目目录>`（例：`codegraph explore -p products/surveillance/fgv100 "<符号>"`），MCP `codegraph_explore` 传 `projectPath`。
- 现有项目：`products/surveillance/fgv100`。目录/命名规范、导入与索引维护方式见根 `README.md` 与 `docs/knowledge-base/`。
```

- [x] **Step 2: 验证追加位置正确**

```bash
tail -15 /home/wangwenrong/work/wangwrtest/codeGraphRga/CLAUDE.md
head -20 /home/wangwenrong/work/wangwrtest/codeGraphRga/AGENTS.md
```

预期：CLAUDE.md 末尾出现速览节；AGENTS.md 的 comet 托管块原样保留、速览位于其后。

- [x] **Step 3: 勾选 tasks.md 4.2**

**判定标准：** 两文件均含速览节；AGENTS.md 的 comet 托管块未被改动。
**回滚：** 删除追加段落（git 不可用，按行还原；两文件原内容短，可参照本计划记录的原行数 CLAUDE.md 62 行 / AGENTS.md 16 行核对）。

---

### Task 13: 验证证据汇总定稿（tasks.md 4.3）

**Files:**
- Modify: `docs/knowledge-base/fgv100-verification-report.md`

**Interfaces:**
- Consumes: Task 3/5/8/9/10 写入的全部验证条目。
- Produces: 供 verify 阶段使用的完整证据汇总（设计文档第 8 节要求）。

- [x] **Step 1: 补齐报告头部总表**

在 `docs/knowledge-base/fgv100-verification-report.md` 顶部（标题后）插入/更新总表：

```markdown
| # | 验证项 | 结果 | 分级 | 证据位置 |
|---|---|---|---|---|
| V1 | 根索引边界（路径 0 + 符号 0 命中 + checkout 后复验） | PASS | 硬性 | 本文件 V1 节 |
| V2 | 工作副本 info/log | PASS | 硬性 | 本文件 V2 节 |
| V3 | 结构测量（status + 语言分布入导入记录） | 已记录 | 记录型 | 导入记录 |
| V4 | 符号/调用链 n/5 | <达标/已知限制> | 质量性 | 本文件 V4 节 |
| V5 | 影响面多层 | <达标/已知限制> | 质量性 | 本文件 V5 节 |
| V6 | 中文编码 | <正常/已知限制> | 质量性 | 本文件 V6 节 |
```

（结果列按实际填写；V1/V2 若非 PASS 则 change 不得收尾。）

- [x] **Step 2: 核对每条验证含"命令 + 输出摘录 + 结论 + 日期"四要素**

逐节检查 V1-V6：缺输出摘录的条目回到对应 Task 补采（命令清单见 Task 3/5/8/9 各 Step）。

- [x] **Step 3: 索引统计快照附入（verify 阶段素材）**

```bash
codegraph status -j -p /home/wangwenrong/work/wangwrtest/codeGraphRga | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['fileCount'], d['nodeCount'], d['edgeCount'], d['dbSizeBytes'])"
codegraph status -j -p /home/wangwenrong/work/wangwrtest/codeGraphRga/products/surveillance/fgv100 | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['fileCount'], d['nodeCount'], d['edgeCount'], d['dbSizeBytes'])"
```

两个索引（根 + 项目）的统计各一行附入报告末尾"## 索引统计快照"。

- [x] **Step 4: 勾选 tasks.md 4.3**

**判定标准：** 总表六行齐备且 V1/V2=PASS；每条验证四要素完整。
**回滚：** 无。

---

### Task 14: 终检与收尾确认（对应 tasks.md 全部 14 项的完成核对）

**Files:**
- Modify: `openspec/changes/setup-product-kb-import-fgv100/tasks.md`（查漏补勾）

**Interfaces:**
- Consumes: Task 1-13 全部产物。
- Produces: 可交付 verify 阶段的完成状态。

- [x] **Step 1: tasks.md 14 项全勾核对**

```bash
grep -c '\- \[x\]' /home/wangwenrong/work/wangwrtest/codeGraphRga/openspec/changes/setup-product-kb-import-fgv100/tasks.md
grep -n '\- \[ \]' /home/wangwenrong/work/wangwrtest/codeGraphRga/openspec/changes/setup-product-kb-import-fgv100/tasks.md || echo "无未勾选项"
```

预期：14；无未勾选项（有则回到对应 Task 补齐）。

- [x] **Step 2: spec Scenario 终对照（delta specs 逐条）**

按两个 delta spec 的 8 个 Scenario 逐条核对物证：
- 目录结构/命名（product-kb-structure）：`ls products/` 见 `surveillance/fgv100`；
- 根索引不吞产品代码：验证报告 V1 = PASS；
- 项目索引独立查询：验证报告 Task 8 Step 4 抽检记录；
- 知识库说明文档：根 README 存在且引用路径有效（Task 11 Step 2）；
- 工作副本可用 / 提交历史（svn-project-import）：验证报告 V2 = PASS；
- 索引建成：项目 status nodeCount 非零（Task 7 Step 5 记录）；
- SDK 不拖累索引：导入记录"SDK/排除策略最终决策"节存在且 DB ≤2G；
- 符号/调用链与影响面可查：验证报告 V4/V5 终态结论存在；
- 缺少 SVN 地址场景：由全局约束的"用户已提供地址 + 阻塞不猜测"设计覆盖（无需运行时触发）。

- [x] **Step 3: 完成报告**

向调用方报告：14/14 任务完成、V1-V6 终态、产物清单（根 `codegraph.json`、`products/`、项目 `.codegraph` 与 `codegraph.json`、根 `README.md`、`docs/knowledge-base/` 两份文档、CLAUDE.md/AGENTS.md 增补），并提示进入 verify 阶段。

**判定标准：** Step 1 计数 = 14 且 Step 2 各项物证齐备。
**回滚（change 级整体回滚，设计文档第 6 节）：**

```bash
REPO=/home/wangwenrong/work/wangwrtest/codeGraphRga
codegraph uninit "$REPO/products/surveillance/fgv100"   # 或 rm -rf 其 .codegraph
rm -rf "$REPO/products/surveillance/fgv100"
rm "$REPO/codegraph.json" "$REPO/README.md"
rm -rf "$REPO/docs/knowledge-base"
# 还原 CLAUDE.md / AGENTS.md 增补段落（删速览节）
codegraph index --force "$REPO"                          # 重建根索引（还原为无 products 状态）
```
