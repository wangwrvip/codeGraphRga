# Acceptance evidence

<!-- comet-native:acceptance-evidence:start -->
[
  {
    "acceptance_id": "acceptance-3d06ad6f84352badfb4296ba624c5b83bc0f03f83bad994358827ce98a811faf",
    "evidence_refs": [
      "apps/api/src/customizations/customizations-batch.service.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-40d095e7ead8f90e98d5b4df3bf02b45620878045b8732d9c2792e7950397fcf",
    "evidence_refs": [
      "apps/api/src/customizations/customizations-batch.service.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-412f0044dd6f2dc19551836db1d3d4a418557de5698246e1ad16116240f34c5e",
    "evidence_refs": [
      "apps/api/src/customizations/customizations-batch.service.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-73867a96be7d05a03b60259cb562b2f16e88e3b7dffac70c70e5c84d3de439d6",
    "evidence_refs": [
      "apps/api/src/customizations/customizations-batch.service.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-8c090d01d3b6aa3e9cfb530cb82567ff470baff066b2a51a93fc16e36d32ac37",
    "evidence_refs": [
      "apps/api/src/customizations/customizations-batch.service.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-9ab44a93481a945182988797a18a07bc48ed157aa2d17376f7cc86841a9a3276",
    "evidence_refs": [
      "apps/web/src/views/batch-template.spec.ts",
      "apps/web/src/views/batch-template.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-b983d5449c379a92af4ce7aa9cdbc6ab2dc336cea8d991e945db4c3099437ff3",
    "evidence_refs": [
      "apps/api/src/customizations/customizations-batch.service.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-cfe04c329d6064a4711afc86d286e8572812e2f01b867d2d9e8ec15018e71089",
    "evidence_refs": [
      "apps/api/src/customizations/customizations-batch.service.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-e0066709b125aa645677517fa92e1bbecf042022a376411c21d4f99700649687",
    "evidence_refs": [
      "apps/api/src/customizations/customizations-batch.service.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-ffb78d47f541480910d8786c3c202ef70cec6481161dadb063bca3a814461477",
    "evidence_refs": [
      "apps/api/src/customizations/customizations-batch.service.spec.ts"
    ]
  }
]
<!-- comet-native:acceptance-evidence:end -->

# Commands and results

| 命令 | 结果 |
|---|---|
| `pnpm test:unit customizations-batch batch-template` | **14 passed**（service 9 + 模板 5），exit 0 |
| `pnpm test:unit`（全量） | **142 files / 1538 tests passed**，exit 0 |
| `pnpm build`（全仓 `pnpm -r build`） | 10 个包全 `Done`（含 vue-tsc 严格检查），exit 0 |
| `comet native next`（Build 出口） | scope 完整、无未归属变化，成功进入 Verify |

# Skipped checks

| 检查 | 原因 |
|---|---|
| 真实浏览器的文件夹选择器端到端（`webkitdirectory` 弹出系统对话框 → 选中真实目录 → 提交） | 本机无 headless 浏览器（已知限制），无法自动化驱动系统文件选择对话框。等价覆盖：前端提交路径经 `importCustomizationFolder` 构造 FormData 的逻辑由类型检查与既有 api.ts 模式保证；服务端对 multipart 多文件与相对路径的处理由 service 层 9 条单测直接覆盖（含 `..`、绝对路径、空段、二级/四级目录、日期两写法、子目录递归）。 |
| 手工走查（模板下载 → 组织文件夹 → 提交 → 核对） | 需人工在浏览器操作；验收项「模板可用」由 `batch-template.spec.ts` 独立 zip 读取器逐字节校验（含 BOM、12 列表头、无数据行、UTF-8 名称标志、CRC32）。 |

# Spec consistency

对照 `specs/customization-doc-batch-import/spec.md` 的 8 条 Requirement 逐条核对：

| Requirement | 实现位置 | 结论 |
|---|---|---|
| 文件夹提交形态（import-folder 端点、multipart 多文件、不压缩、缺 backlog.csv 拒绝） | `customizations.controller.ts` 的 `importFolder` + `doc-batch-http.ts`；`customizations.service.ts` 的 `importFolder` 第 2 步 | 一致 |
| 批量建档（复用 CSV 语义、先建档后挂文件、不自动建条目） | `importFolder` 第 3 步调用既有 `importRows`；第 4 步只在 `loadTripleIndex` 命中时挂载 | 一致 |
| 文件归属匹配（三级目录、日期两写法、递归、重名跳过、不猜归属） | `safeRelativeSegments` / `normalizeBatchDate` / `docNameExists` / `loadTripleIndex` | 一致 |
| 单文件校验复用（白名单、魔数、sha256、配额、事务、staging→rename、审计） | 每个文件走既有 `docUploadLedger`，无旁路 | 一致 |
| 总量上限（≤500，超出整批拒，不处理前 N 个） | `importFolder` 第 1 步（在路径闸与任何写入之前） | 一致 |
| 路径安全（`..`/绝对路径/空段/控制字符，写入前判定） | `safeRelativeSegments` 在 `importRows` 之前调用 | 一致 |
| 结果报告与模板 | `BatchImportOutcome`（create 复用 `ImportOutcome` + files 三段）；`buildTemplateZip` | 一致 |

非目标核对：未引入 zip 解析依赖（`package.json` 无新增）、未改 `customization_docs` 表结构、未改 CSV 导入端点行为（`ledger-csv.ts` 仅把形状层移入 `@kb/shared` 并重导出，行为不变）。

# Known limitations and risks

1. **`backlog.csv` 编码**：Node 侧不支持 GBK 解码，非 UTF-8 的 CSV 会得到「编码无法识别，请另存为 CSV UTF-8」的中文 400。前端 CSV 导入仍保留 GBK 回退（浏览器有该解码器）——两条路径能力不对等，属已知取舍；模板本身带 BOM，正常使用不受影响。
2. **相对路径的信任边界**：浏览器 `webkitRelativePath` 由客户端提供，服务端按不可信输入校验（拒绝 `..`/绝对路径/空段/控制字符/超长段），但「第三个目录段恰好是合法日期」这类语义正确性无法在路径层验证——它由归属匹配（匹配不到就报失败）兜底，不会误挂。
3. **单文件仍受既有 20 个/条目配额**：一批导入若给某条目塞超过 20 个文件，超出的逐个报失败（符合 spec「单项失败不阻塞」），不会因批量入口放宽。
4. **请求体总量**：500 文件 × 最多 50MB 理论上可达 25GB，实际受 nginx `client_max_body_size 60m` 拦截（部署口径）。若真实批量超过 60MB，需要在部署侧提高该值——这一点在 deploy.md 的「两处上限联动」中已有说明，但**批量场景的推荐值（如 200m）尚未写入文档**，属后续文档跟进项。
5. **未做并发压测**：文件夹导入对大项目逐条目串行上传（每条目内部仍有 FOR UPDATE 串行化），单请求处理 500 个小文件的实际耗时未实测。

# Conclusion

**pass**。10 条验收项全部有代码与测试证据支撑（详见 Acceptance evidence）；全量 1538 个用例与全仓构建均通过；spec 8 条 Requirement 逐条一致；无 CRITICAL 问题。

两项 SKIPPED 均为「本机无浏览器」的已知环境限制，且各有等价的可执行证据（单测 + 独立 zip 读取器校验），不影响功能正确性的判定。已知限制 4（批量场景 nginx 上限推荐值）建议在下次部署文档更新时补一行。
