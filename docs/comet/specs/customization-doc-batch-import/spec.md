# customization-doc-batch-import Specification

## Purpose

让定制台账管理员用「选择一个本地文件夹」替代逐个条目点上传：文件夹根目录的 backlog.csv 先批量建档，文件夹内按 定制号/型号/定制日期 组织的文件递归挂到对应条目，一次提交返还逐行与逐文件两份结果报告。

## Requirements

### Requirement: 文件夹提交形态

台账面 MUST 提供 `POST /admin/projects/:id/customizations/docs/import-folder` 端点接收 multipart 多文件提交，其中每个文件 MUST 携带其在用户所选文件夹内的相对路径。前端 MUST 使用浏览器原生文件夹选择（`webkitdirectory`）构造提交，MUST NOT 要求用户先自行打包为压缩包，后端 MUST NOT 执行任何解压。文件夹根目录 MUST 存在 `backlog.csv`；缺失时 MUST 以中文错误拒绝整批提交，台账与磁盘零变化，MUST NOT 尝试挂载任何文件。

#### Scenario: 完整成功

- **WHEN** 管理员选择一个文件夹，根目录有 backlog.csv（2 行新条目），另有 `FF001/M1/20260703/需求.docx` 与 `FF002/M2/2026-07-04/附件/方案.pdf`
- **THEN** 接口返回建档 2 条成功、文件 2 个成功；台账两条目各挂 1 个上传件；下载两文件内容与本地字节一致、中文文件名不乱码

#### Scenario: 缺少 backlog.csv

- **WHEN** 提交的文件夹没有根目录 backlog.csv，但含多级目录与文件
- **THEN** 整批拒绝，中文提示未找到根目录 backlog.csv，台账与磁盘零变化

### Requirement: 批量建档

包根 backlog.csv MUST 按既有 CSV 导入同一套语义处理：按「定制号 + 型号 + 定制日期」三元组识别已存在条目并整行跳过（不追认任何字段），逐行独立事务（单行失败只回滚该行），并 MUST 复用既有的归一与校验规则。建档 MUST 先于文件挂载执行，使同一提交内新建的条目可被后续目录匹配到。MUST NOT 为目录中存在但 backlog.csv 未定义的定制号自动创建条目。

#### Scenario: 部分行失败

- **WHEN** backlog.csv 有 3 行，其中 1 行缺定制号
- **THEN** 新建 2 条、失败 1 条（报告含行号与缺失列名），失败行不影响其余行

#### Scenario: 条目已存在

- **WHEN** backlog.csv 中的三元组在台账中已存在
- **THEN** 该行记为 skipped（reason=exists），不修改该条目任何字段

### Requirement: 文件归属匹配

文件归属 MUST 由文件夹内的三级目录 `定制号/型号/定制日期/` 决定：`定制号` 与 `型号` MUST 精确匹配（前后空白忽略），`定制日期` MUST 接受 `YYYYMMDD` 与 `YYYY-MM-DD` 两种写法归一后比对，型号 MUST 命中该条目 models 之一。三级目录下的文件 MUST 递归收集（含更深层子目录）。目录层级不满足三级、或三元组在台账与本次提交中都匹配不到条目时，该目录下文件 MUST 各记为失败（中文原因说明条目未找到），MUST NOT 猜测归属。同一条目下已存在同名 filename 时，该文件 MUST 记为 skipped（中文原因：同名文件已存在），MUST NOT 覆盖旧文件或自动改名。

#### Scenario: 条目未找到

- **WHEN** 目录 `FF999/M1/20260703/` 中的定制号在台账与本次 backlog.csv 中都不存在
- **THEN** 该目录下每个文件各记失败（原因：条目未找到，附相对路径），其余目录文件正常挂载

#### Scenario: 重复提交幂等

- **WHEN** 同一文件夹被连续提交两次
- **THEN** 第二次建档全部 skipped(exists)、文件全部 skipped(同名已存在)，上传件数不增加，无重复库行与重复物理文件

### Requirement: 单文件校验复用

每个文件 MUST 走与单文件上传完全相同的校验与落库序列：后缀白名单、头部魔数、sha256 流式计算、每条目 ≤20 个上传件、单文件 ≤50MB、事务内配额判定、staging 到最终键的原子重命名，以及写 `doc-upload` 审计。批量入口 MUST NOT 绕过其中任何一道。存储键 MUST 仍由服务端生成（`customizations/<project_id>/<customization_id>/<uuid>.<ext>`），文件夹内相对路径与文件名 MUST NOT 进入存储路径；展示名 MUST 只取文件 basename 并经既有清洗规则处理。单项校验失败 MUST 只跳过该项并记入报告，MUST NOT 阻塞其余文件。

#### Scenario: 单项失败不阻塞

- **WHEN** 某条目已达 20 个上传件又被放入 1 个文件，另一文件为 .exe，另一文件为 60MB
- **THEN** 三者各记失败（配额/类型/大小，沿用既有中文文案），其余文件全部正常挂载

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

接口 MUST 返回合并报告：建档部分复用既有导入响应结构（total/inserted/skipped/failed/warnings），文件部分为 total/succeeded/skipped/failed，每项至少含文件夹内相对路径、文件名与（非成功时）中文原因。前端 MUST 展示两份结果（逐行与逐文件），并 MUST 提供模板下载：一个含 backlog.csv（BOM + 12 列表头、无示例数据行）与示例目录 `示例定制号/示例型号/20260703/`（内含明确标注「仅格式示意，上传前替换或删除」的说明文件）的压缩包。

#### Scenario: 模板可用

- **WHEN** 管理员下载模板并解压
- **THEN** 得到 backlog.csv（12 列表头无数据行）与一个标注为示意的三级示例目录
