# customization-doc-batch-import Specification

## Purpose

让定制台账管理员用「选择一个本地文件夹」替代逐个条目点上传：文件夹根目录的 backlog.csv 先批量建档，文件夹内按 定制号/型号/定制日期 组织的文件递归挂到对应条目，一次提交返还逐行与逐文件两份结果报告。

## Requirements

### Requirement: 文件夹提交形态

台账面 MUST 提供 `POST /admin/projects/:id/customizations/docs/import-folder` 端点接收 multipart 多文件提交，其中每个文件 MUST 携带其在用户所选文件夹内的相对路径。前端 MUST 使用浏览器原生文件夹选择（`webkitdirectory`）构造提交，MUST NOT 要求用户先自行打包为压缩包，后端 MUST NOT 执行任何解压。**每次请求**（前端自动分批后仍是同一端点）的根目录 MUST 存在 `backlog.csv`；缺失时 MUST 以中文错误拒绝整批提交，台账与磁盘零变化，MUST NOT 尝试挂载任何文件。

浏览器 `webkitdirectory` 的相对路径恒带首段文件夹名（`文件夹名/定制号/型号/日期/文件`），后端 MUST 在归属判定前统一剥掉首段，与前端 `parseEntry` 同口径；`backlog.csv` 与包根配置文件 MUST 以「≤2 段且末段名匹配」识别（兼容裸 `backlog.csv` 与 `文件夹名/backlog.csv` 两种形态）。

#### Scenario: 完整成功

- **WHEN** 管理员选择一个文件夹，根目录有 backlog.csv（2 行新条目），另有 `FF001/M1/20260703/需求.docx` 与 `FF002/M2/2026-07-04/附件/方案.pdf`
- **THEN** 接口返回建档 2 条成功、文件 2 个成功；台账两条目各挂 1 个上传件；下载两文件内容与本地字节一致、中文文件名不乱码

#### Scenario: 缺少 backlog.csv

- **WHEN** 提交的文件夹没有根目录 backlog.csv，但含多级目录与文件
- **THEN** 整批拒绝，中文提示未找到根目录 backlog.csv，台账与磁盘零变化

#### Scenario: 真实浏览器路径形态

- **WHEN** 浏览器提交的路径为 `2026-10-28定制包/FF001/M1/20260703/需求.docx`（首段是所选文件夹名）
- **THEN** 后端剥首段后按 `FF001/M1/20260703/需求.docx` 归属与挂载；`2026-10-28定制包/backlog.csv` 同样被识别为根 CSV

### Requirement: 批量建档

包根 backlog.csv MUST 按既有 CSV 导入同一套语义处理：按「定制号 + 型号 + 定制日期」三元组识别已存在条目并整行跳过（不追认任何字段），逐行独立事务（单行失败只回滚该行），并 MUST 复用既有的归一与校验规则。建档 MUST 先于文件挂载执行，使同一提交内新建的条目可被后续目录匹配到。MUST NOT 为目录中存在但 backlog.csv 未定义的定制号自动创建条目。

CSV 文本 MUST 先按 UTF-8 严格解码；失败时 MUST 回退 GBK（中文 Windows 记事本/Excel 默认 ANSI）；两者都失败 MUST 以中文错误提示另存为 ANSI 或「CSV UTF-8」。定制日期列 MUST 接受 `YYYY-MM-DD`、`YYYY/M/D` 与 `YYYYMMDD`，归一为 `YYYY-MM-DD` 后参与三元组比较；格式正确但日期不存在（如 `20260231`）MUST 记为该行失败。

#### Scenario: 部分行失败

- **WHEN** backlog.csv 有 3 行，其中 1 行缺定制号
- **THEN** 新建 2 条、失败 1 条（报告含行号与缺失列名），失败行不影响其余行

#### Scenario: 条目已存在

- **WHEN** backlog.csv 中的三元组在台账中已存在
- **THEN** 该行记为 skipped（reason=exists），不修改该条目任何字段

#### Scenario: GBK 与紧凑日期

- **WHEN** backlog.csv 由中文 Excel 导出为 GBK，日期列写 `20201202`
- **THEN** 解码成功建档，条目定制日期落库为 `2020-12-02`

### Requirement: 文件归属匹配

文件归属 MUST 由文件夹内的三级目录 `定制号/型号/定制日期/` 决定：`定制号` 与 `型号` MUST 精确匹配（前后空白忽略），`定制日期` MUST 接受 `YYYYMMDD` 与 `YYYY-MM-DD` 两种写法归一后比对，型号 MUST 命中该条目 models 之一。三级目录下的文件 MUST 递归收集（含更深层子目录）。目录层级不满足三级、或三元组在台账与本次提交中都匹配不到条目时，该目录下文件 MUST 各记为失败（中文原因说明条目未找到），MUST NOT 猜测归属。

三级目录下的**相对子路径 MUST 保留**：`FF001/M1/20260703/水文版本/说明.txt` 的上传件展示名 MUST 为 `水文版本/说明.txt`（列表可见、天然分组），下载保存名 MUST 只取末段 `说明.txt`。同一条目下的重名判定 MUST 按完整展示名（含子路径）比对：同目录同名记为 skipped（中文原因：同名文件已存在），不同子目录的同名文件 MUST 允许共存。MUST NOT 覆盖旧文件或自动改名。包根配置文件 `filetypes.txt`（≤2 段且末段名匹配）MUST NOT 作为文档挂载、MUST NOT 计入文件总数。

#### Scenario: 条目未找到

- **WHEN** 目录 `FF999/M1/20260703/` 中的定制号在台账与本次 backlog.csv 中都不存在
- **THEN** 该目录下每个文件各记失败（原因：条目未找到，附相对路径），其余目录文件正常挂载

#### Scenario: 重复提交幂等

- **WHEN** 同一文件夹被连续提交两次
- **THEN** 第二次建档全部 skipped(exists)、文件全部 skipped(同名已存在)，上传件数不增加，无重复库行与重复物理文件

#### Scenario: 子目录保留与同名共存

- **WHEN** 同一条目下分别提交 `FF001/M1/20260703/水文版本/说明.txt` 与 `FF001/M1/20260703/电气版本/说明.txt`
- **THEN** 两者都成功挂载，展示名分别为 `水文版本/说明.txt` 与 `电气版本/说明.txt`；再次提交其中任一同路径文件则 skipped

### Requirement: 单文件校验复用

每个文件 MUST 走与单文件上传完全相同的校验与落库序列：后缀白名单、头部魔数、sha256 流式计算、每条目 ≤20 个上传件、单文件 ≤50MB、事务内配额判定、staging 到最终键的原子重命名，以及写 `doc-upload` 审计。批量入口 MUST NOT 绕过其中任何一道。存储键 MUST 仍由服务端生成（`customizations/<project_id>/<customization_id>/<uuid>.<ext>`），文件夹内相对路径与文件名 MUST NOT 进入存储路径；展示名 MUST 取「日期目录之后的相对子路径」并按既有分段清洗规则处理（见「文件归属匹配」）。

批量导入的有效后缀白名单 MUST = 环境变量 `KB_DOC_EXT_WHITELIST` 解析结果（空/全无效时回退内置 30 后缀）∪ 本次提交包根 `filetypes.txt` 声明的追加后缀。`filetypes.txt` MUST 满足：只认包根（与 `backlog.csv` 同层）；逗号或换行分隔；`#` 开头的行视为注释；后缀大小写不敏感、前导 `.` 忽略、去重；编码 MUST 兼容 UTF-8 与带 BOM 的 UTF-16LE/BE。追加后缀 MUST 只对本次导入生效，MUST NOT 写入数据库或影响单文件上传端点。白名单外后缀 MUST 在前端清单阶段剔除并标红，后端 fileFilter MUST NOT 因单个未知后缀中止整批请求。

#### Scenario: 单项失败不阻塞

- **WHEN** 某条目已达 20 个上传件又被放入 1 个文件，另一文件为 .exe，另一文件为 60MB
- **THEN** 三者各记失败（配额/类型/大小，沿用既有中文文案），其余文件全部正常挂载

#### Scenario: filetypes.txt 追加后缀

- **WHEN** 包根放 `filetypes.txt`，内容为 `# 追加\ncrt,key\nPEM`，同批含 `FF001/M1/20260703/私钥.key`
- **THEN** `key`/`pem` 被追加到本次白名单，`.key` 文件成功挂载；`filetypes.txt` 本身不挂载、不计入文件数

#### Scenario: UTF-16 的 filetypes.txt

- **WHEN** `filetypes.txt` 由 Windows 记事本保存为带 BOM 的 UTF-16LE，内容 `crt`
- **THEN** 后端正确解码为 `crt` 而非 `c\0r\0t`，`.crt` 文件可用

### Requirement: 前端分批与进度

前端 MUST 在提交前把选中文件按累计字节 ≤40MB 贪心装箱为若干批（`BATCH_MAX_BYTES`），逐批串行调用导入端点；单个文件超过 40MB 时 MUST 独占一批（不预先拒绝，50MB 上限交后端判定并给中文错）。**每一批** MUST 携带根 `backlog.csv`；若存在根 `filetypes.txt`，每批也 MUST 携带（后端对每批独立校验 CSV，重复提交幂等）。白名单外后缀 MUST NOT 进入任何批次（避免 multer 整批拒绝），系统垃圾文件（`desktop.ini`、`Thumbs.db`、`.DS_Store`、`~$` 开头的 Office 锁文件）MUST 静默忽略。

提交前 MUST 展示待传清单：逐文件列出相对路径、归属条目、大小与批次，结构性问题（层级不足、日期非法、白名单外后缀）标红并给中文原因，顶部显示「共 N 个文件 / 共 X MB，将分 K 批提交」。提交中 MUST 显示整体进度（已传字节/总字节）与当前批序号；上传期间 MUST 禁用「选择文件夹」「下载模板」。完成后 MUST 在同一张清单表就地填充每个文件的成功/跳过/失败与中文原因；`create` 结果 MUST 只取第一批（后续批的 CSV 全部 skipped），`files` 三段 MUST 跨批拼接。某批失败时 MUST 展示已完成批次的结果并提示「已完成 k/K 批」。

#### Scenario: 大文件夹自动分批

- **WHEN** 管理员选择合计 174MB 的文件夹
- **THEN** 界面显示将分约 5 批提交并逐批上传，不会出现 413；用户无需手动切分

#### Scenario: 批次边界

- **WHEN** 文件为 20MB + 20MB
- **THEN** 合并为同一批（恰好等于 40MB 上限仍合并）；38MB + 5MB 则拆为两批

#### Scenario: 混入白名单外文件

- **WHEN** 文件夹中混入 `tool.exe`
- **THEN** 清单中该文件标红且不进入任何批次；其余白名单内文件正常上传，不会整批 400

#### Scenario: 结果合并

- **WHEN** 共提交 3 批，其中第 1 批建档 2 条、后续批 CSV 全部 skipped
- **THEN** 最终汇总显示建档 2 条（只取首批），文件结果按三批拼接展示

### Requirement: 总量上限

单次提交的文件总数（含 backlog.csv）MUST NOT 超过 500。超过时 MUST 整批拒绝并返回中文提示要求分批提交，MUST NOT 只处理前 500 个，且台账与磁盘 MUST 零变化。

#### Scenario: 超出总量上限

- **WHEN** 提交的文件夹含 501 个文件
- **THEN** 整批拒绝，中文提示应分批提交；台账零变化、磁盘零残留

### Requirement: 路径安全

文件夹内的相对路径 MUST 视为不可信输入：含 `..` 路径段、绝对路径或无法安全归一的条目 MUST 被拒绝，MUST NOT 用于任何文件系统读写。该类拒绝 MUST 在写入任何文件之前完成判定。

#### Scenario: 路径穿越被拒

- **WHEN** 提交中某文件的相对路径含 `../` 或为绝对路径
- **THEN** 整批拒绝并返回中文错误，台账与磁盘零变化

### Requirement: 结果报告与模板

接口 MUST 返回合并报告：建档部分复用既有导入响应结构（total/inserted/skipped/failed/warnings），文件部分为 total/succeeded/skipped/failed，每项至少含文件夹内相对路径、文件名与（非成功时）中文原因。前端 MUST 展示两份结果（逐行与逐文件），并 MUST 提供模板下载：一个含 backlog.csv（BOM + 12 列表头、无示例数据行）、filetypes.txt（注释示例，默认全部注释掉）与示例目录 `示例定制号/示例型号/20260703/`（内含明确标注「仅格式示意，上传前替换或删除」的说明文件）的压缩包。

#### Scenario: 模板可用

- **WHEN** 管理员下载模板并解压
- **THEN** 得到 backlog.csv（12 列表头无数据行）、filetypes.txt（注释示例）与一个标注为示意的三级示例目录
