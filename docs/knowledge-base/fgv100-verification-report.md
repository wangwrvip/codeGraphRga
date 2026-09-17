# FGV100 验证报告（V1-V6）

> 本 change 无单元测试代码；测试即设计文档第 5 节验证协议。V1/V2 硬性，V4-V6 质量性。
> 每条验证记录：命令 + 输出摘录 + 结论 + 日期。

## 总表（2026-09-17 定稿）

| # | 验证项 | 结果 | 分级 | 证据位置 |
|---|---|---|---|---|
| V1 | 根索引边界（路径 0 + 符号 0 命中 + checkout 后复验 + 独立性抽检） | **PASS** | 硬性 | 本文件 V1 节 |
| V2 | 工作副本 info/log | **PASS** | 硬性 | 本文件 V2 节 |
| V3 | 结构测量（files/nodes/edges/DB/语言分布） | 已记录 | 记录型 | 导入记录 |
| V4 | 符号/调用链 **6/6**（线 ≥3/5） | **达标** | 质量性 | 本文件 V4 节 |
| V5 | 影响面多层（picStore_DISK 3 层 21 符号跨 3 模块） | **达标** | 质量性 | 本文件 V5 节 |
| V6 | 中文编码（UTF-8 样例符号抽取正常） | **正常** | 质量性 | 本文件 V6 节 |

## V1 根索引边界

- [x] 2026-09-17 根目录 `codegraph files --format flat | grep 'products/'` → **0 条 products 路径（PASS）**；`--pattern 'products/**'` → "No files found matching the criteria."（0 文件）。重建命令：`codegraph index --force <仓库根>`（1,588 nodes / 6,253 edges / 345ms），`status -j`：fileCount=27，state=complete。
- [x] 2026-09-17 checkout 后复验：`codegraph files --format flat | grep 'products/'` → 0 条（PASS），checkout 写入瞬间根 watcher 未吞入产品代码。
- [x] 2026-09-17 products 已知符号根查询 0 命中：`codegraph query -p <根> "picStore_DISK"` 与 `"VI_start_ipc"` 均 "No results found"（PASS，V1 收口）。
- [x] 2026-09-17 索引独立性抽检：根查 `resume` 命中 RESUME_WORDS（.claude/skills/comet/scripts/comet-runtime.mjs:13175）；项目索引查 `resume` 0 命中——两索引互不污染（spec Scenario"项目索引可独立查询"PASS）。

## V4 符号与调用链

| # | 符号 | 文件 | explore 源码 | 调用路径 | 有效 |
|---|---|---|---|---|---|
| 1 | RtspServerProc | hi_dvr_bs_svn/src/main.c:123 | 是 | 是（calls→PidLog；同域 rtsp_server 相关符号爆炸半径） | ✓ |
| 2 | picStore_DISK | libStore/StorePicMgr.c:513 | 是 | 是（callers: picStoreFromFile StorePicMgr.c:583） | ✓ |
| 3 | UpdatePicContainerInfo | libStore/StorePicMgr.c:211 | 是 | 是（callers: GetPicAvailableContainer:300，count=2） | ✓ |
| 4 | VI_start_ipc | liveStream/liveStream.c:30 | 是 | 是（callers: VIO_Start dvr_live.c:189；跨文件同名定义 dvr_live.c:41 亦被识别） | ✓ |
| 5 | checkIpcOnlineStatus | liveStream/liveStream.c:223 | 是 | 是（callers: main liveStream.c:449） | ✓ |
| 6 | stopAIDetect | liveStream/liveStream.c:290 | 是 | 是（callers: main liveStream.c:449） | ✓ |

- 结论（2026-09-17）：**6/6 有效**（判定线 ≥3/5）→ **达标**。C/C++ 跨文件调用边与爆炸半径工作正常。

## V6 中文编码

- 样例 `hi_dvr_bs_svn/src/main.c`、`libStore/StorePicMgr.c`：`file` 判定 UTF-8；`codegraph node GetTickCount` 正确定位 NVR_UI/nvr100-200/qt_init/dvr/dvr_video.c:324（同名 36 定义中返回完整源码），`explore picStore_DISK` 源码片段正常（StorePicMgr.c:513），无乱码/丢符号。
- 结论：**正常**（本仓库中文注释文件为 UTF-8 编码，符号抽取不受影响）。GBK 编码文件未在抽样中出现，如后续遇到按 Task 10 协议处理。

## V5 影响面

- [x] 2026-09-17 `UpdatePicContainerInfo`：callers=2（GetPicAvailableContainer:300、picStore_DISK:513），`impact -d 2` 返回 3 个受影响符号（含自身）。
- [x] 2026-09-17 `picStore_DISK`：`impact -d 3` 返回 **21 个受影响符号**，横跨 3 模块——libStore/StorePicMgr.c（picStoreFromFile:583）→ hi_dvr_bs_svn/src/dvr/dvr_pic.c（ff_pic_capture:34）→ dvr_md.c（ipc_alarm_capture:262、ipc_timing_capture:275、ipc_Manual_capture:289，抓图告警链路完整覆盖）。
- 结论：**影响半径可用**（判定线 ≥1 样例多层调用者，实际远超）——change 4"影响面通知"的数据可行性得到实证：一次提交若触及存图函数，可自动列出跨模块受影响调用链。

## V2 工作副本

- [x] 2026-09-17 `svn checkout --trust-server-cert-failures unknown-ca --non-interactive <SVN_URL> products/surveillance/fgv100` → **Checked out revision 4160**。
- [x] 2026-09-17 `svn info`（本地目录）成功：URL=https://192.168.7.208/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple，Working Copy Root=products/surveillance/fgv100，Revision=r4160。
- [x] 2026-09-17 `svn log -l 10` 成功，含作者/时间/说明（首条：r4156 | wangwenrong260601 | 2026-08-31 | "gb28281 use sip_sharemeory"；r4155 "resolve FGV100 gb28281 bug"——确证 FGV100 产品代码）。

## 索引统计快照（2026-09-17，verify 阶段素材）

- 根索引（仓库根，元结构）：27 files, 1588 nodes, 6253 edges, 7.4 MB, state=complete
- 项目索引（products/surveillance/fgv100）：3043 files, 62483 nodes, 137597 edges, 146.5 MB, state=complete
