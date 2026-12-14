---
name: doc-kit-init
description: 用于刚装好文档套件、在一个项目里第一次使用的时候：初始化文档套件、填写项目约定。
---

# doc-kit-init

套件装好后的第一次使用：**先看仓库、再问少量确认、最后才写**。写进约定区的只限用户确认过的内容和从仓库核实过的事实；规则与清单的唯一来源是项目文档，这个 skill 只管访谈与落地的顺序。

文档路径相对文档根；项目根文件（`AGENTS.md`、`CLAUDE.md`、`tools/doc_kit/…`）按项目根写全。

## 什么时候用 / 什么时候不用

用：安装器跑完之后的第一次使用；用户要填写或修改项目约定。

不用：

- 日常收尾同步进度 → `doc-kit-sync`。
- 升级套件 → 重跑套件目录里的 `install.py`，不用访谈。

## 流程

0. **依赖自检与引导安装（动手前先做）。** 看当前会话的可用 skills，或跑 `claude plugin list` 查 `superpowers`：装了记下版本，没装就问用户要不要现在安装——会话内用 `/plugin install superpowers@claude-plugins-official`（命令行等价 `claude plugin install superpowers@claude-plugins-official`）。**得到用户同意后才执行**；装完提醒「重启 `claude` 后新插件才生效」。用户拒绝或装不上时，记下「本项目不使用 superpowers」，后面所有相关步骤按「没有」处理。`openspec` 不是本套件的依赖，不主动安装；用户明确要用来管变更时，再把安装方法告诉他。
1. **先看仓库，形成建议。** 读安装清单 `tools/doc_kit/kit_manifest.json` 与 `tools/doc_kit/config.json`；再按证据浏览：
   - **平台**：CI 配置、`Makefile`、脚本后缀（`.sh` / `.ps1` / `.bat`）、README 里的运行命令、是否 Windows 专用路径与 PowerShell 语法。用证据判断这个项目实际跑在 Linux/bash 还是 Windows/PowerShell，不要沿用安装时的预设。
   - **构建、测试、格式化**：构建文件、测试入口、格式化配置（`.clang-format`、`.prettierrc`、`ruff.toml`、`pyproject.toml` 等）。
   - **设计文档现状**：`概要设计.md` 与 `详细设计/` 是否只有骨架、`<!-- TODO(doc-init) -->待填写` 或空小节。
   - **历史工作记录**：`docs/superpowers/specs/`、`openspec/`、`.comet/`、`docs/plans/`、`docs/tasks/`、`CHANGELOG*`、issue 导出等，凡是像「需求 / 方案 / 任务」的既有记录都算候选。
   - **提交与版本**：提交历史格式、版本号所在文件、更新说明文件。
2. **访谈，每次最多 4 问，可分两轮；能从仓库推断的不问，只请确认。**
   - 第一轮（固定四项）：(a) **平台与预设**——按第 1 步证据说明「该项目实际是 Linux/bash（或 Windows/PowerShell）」，问预设是否合适；预设有与项目不符的章节（例如项目是 Linux 却带着 Windows/PowerShell 平台规范）时，说明这些章节将被替换成项目实际的命令与语法，请用户确认。(b) 构建 / 测试 / 格式化命令。(c) 提交格式与版本号规则（位置、何时升）。(d) 钩子开或关。
   - 第二轮（只在对应证据存在时问）：(e) **设计文档**——`概要设计` / `详细设计` 为空或只有骨架时，问是否现在就生成，以及先写哪一份。(f) **历史任务导入**——发现第 1 步的候选记录时，列出「来源 / 条目数 / 建议落点」，问是否导入任务列表。(g) **新任务的工作方式**——先确认当前会话有没有 `superpowers:brainstorming`（看可用 skills；拿不准时用 `claude plugin list` 查 `superpowers` 是否安装）。**有**就问：「新建任务、做需求解析或任务分解时，是否先启用 superpowers 的 brainstorming 澄清目标、边界与取舍？」——问的是**今后所有新任务**的工作方式，不要窄化成「只有生成设计文档时才问」。**没有**就告诉用户安装方式（会话内 `/plugin install superpowers@claude-plugins-official`，或命令行 `claude plugin install superpowers@claude-plugins-official`），并让用户二选一：装好后继续，或本轮不用它、改用普通提问。用户不在时把问题写进汇报，等回答。
3. **写约定区。** 用户确认后，写 `AGENTS.md` 的项目约定区与 `CLAUDE.md` 的项目补充区：把确认过的内容填进去，去掉对应的 `<!-- TODO(doc-init) -->待填写`；通用核心块不动。**新任务的工作方式（是否先走 `superpowers:brainstorming`）要写成约定区内的一条**，`doc-kit-task` 建任务文档、`doc-kit-check` 分析需求时都按这条执行。**平台执行规范按项目实际系统写**（Linux/bash 就写 bash 的命令与路径规则；只有仓库确实在 Windows 上开发时才保留 PowerShell）——与项目不符的预设章节要换掉，不能原样留着。「架构速览」「最容易违反的硬约束」只写已核实的事实，没有就留空标题。
4. **补齐工具文件。** `tools/doc_kit/doc_symbols.json`、`tools/doc_kit/config.json` 缺失就重跑安装器：用套件目录里的 `python3 <套件目录>/install.py --target .`（目标项目里没有 `install.py`，不要写 `python3 install.py`；它只补缺失的文件）。
5. **对已有文档跑一次 lint。** `python3 tools/doc_kit/doc_lint.py`；有 error 且属于存量（不是这次引入的）→ `python3 tools/doc_kit/doc_lint.py --write-baseline` 并告知用户。全新项目跳过这一步。
6. **补齐骨架再跑一次 lint。** 缺文档骨架时同样用套件目录里的 `python3 <套件目录>/install.py --target .`，然后按第 5 步再跑一次 `python3 tools/doc_kit/doc_lint.py`。
7. **生成设计文档（用户在第 2 轮选了「是」时）。** 按第 2 轮确认的新任务工作方式澄清：启用了 `superpowers:brainstorming` 就先按它一次一问地过目标、边界与取舍；选了普通提问就用普通提问完成同样的事；两者都不要硬调没装的 skill。界定清楚后写 `概要设计.md` / `详细设计/<模块>/README.md`；只写用户确认过的内容，写完登记 `index.md` 并跑 lint。
8. **导入历史任务（用户在第 2 轮选了「是」时）。** 把确认过的记录逐条落成 `任务列表/tasks/<序号>.<名称>任务.md`（序号接现有最大值），原始证据**复制**到 `任务列表/res/<序号>.<名称>/`，并在 `任务列表/index.md` 登记来源与对应关系；无法判断归属的条目列出来让用户决定，不擅自合并或改写原文。
9. **汇报。** 说明写了什么、平台规范换成了什么、设计文档与历史任务的处置结果、10 个 skills 怎么用、钩子当前状态。

## 常见错误

- 问得太多：一轮超过 4 问，或把能从仓库看出来的事拿来问。
- **沿用安装预设的平台章节**：项目实际是 Linux/bash，却把 Windows/PowerShell 的规范留在约定区。
- **设计文档为空却不问**：用户可能正需要现在就生成概要设计或模块详细设计。
- **发现历史工作记录却只字不提**：不提示导入任务列表，用户只能自己搬。
- **把「新任务工作方式」问窄了**：只问「生成设计文档时用哪种澄清方式」，而用户要定的是今后新建任务、需求解析、任务分解是否统一先走 `superpowers:brainstorming`；这个问题问完要写进约定区。
- **把没装的 skill 写进约定区**：用户没有 superpowers 时仍写「先走 superpowers:brainstorming」，或硬调它导致失败；应先问「装好再用 / 改用普通提问」。
- 用户还没回答就先写约定区。
- 动了通用核心块，或改了 `CLAUDE.md` 的受管块。
- 把没核实的架构细节写进「架构速览」「最容易违反的硬约束」。
- 目标项目里跑 `python3 install.py`：补文件要用套件目录里的安装器。

## 不做的事

- **不替项目写**业务文档的内容；设计文档必须经用户确认，并先澄清目标与边界（有 `superpowers:brainstorming` 就用它，没有就用普通提问）。
- 不擅自导入或改写历史记录——只在本轮确认后复制与登记。
- 不改通用核心块。
- 不提交 git。
