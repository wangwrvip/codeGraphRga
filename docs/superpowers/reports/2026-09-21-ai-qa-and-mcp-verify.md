# 验证报告：ai-qa-and-mcp（RAG 代码问答 + MCP 开放）

- 日期：2026-09-21 ｜ verify_mode：**full**（11 任务 > 3、2 个 capability、117 文件 > 8）
- 产物语言：zh-CN ｜ 分支：feature/20260920/ai-qa-and-mcp ｜ 区间：970b947...HEAD（+9479/−529，117 文件，35 提交线性）
- 方法：openspec-verify-change 三维验证（Completeness / Correctness / Coherence）。证据分三层：①本 verify 新鲜实测；②同日最终轻量审查亲跑全量门禁（final-review.md，含真 LLM 全量 int）；③15 个任务的 per-task 独立审查报告（task-1-review.md ~ task-15-review.md）。

## Summary

| 维度 | 状态 |
| --- | --- |
| Completeness | **11/11 任务完成；5/5 Requirements 已实现；9/9 Scenarios 有证据覆盖** |
| Correctness | 5/5 Requirements 实现对照成立、无阻塞 divergence；4 条已知限制如实声明（见下） |
| Coherence | design 6 项决策全部落实（1 项传输形态偏差已在计划自检记录落位，非新增漂移）；delta spec 无 build 期修改；跨任务接缝 4/4 过 |

## 一、Completeness

| 检查 | 实测（新鲜） | 结果 |
| --- | --- | --- |
| tasks.md 勾选 | `grep -c '\- \[ \]'`=0；`grep -c '\- \[x\]'`=11；openspec progress total=11 complete=11 remaining=0 | PASS |
| 计划复选框 | docs/superpowers/plans/2026-09-20-ai-qa-and-mcp.md 15 任务全勾（T15 checkoff PASS，提交 76e9647） | PASS |
| Requirements 实现面 | 5/5 个 `### Requirement` 逐一对应实现模块（见第二节映射表） | PASS |
| 关联设计文档可定位 | docs/superpowers/specs/2026-09-20-ai-qa-and-mcp-design.md 存在 | PASS |

## 二、Correctness——Requirement → 实现 → 证据映射

### code-qa-rag（specs/code-qa-rag/spec.md）

| Requirement / Scenario | 实现（锚点） | 验证证据 |
| --- | --- | --- |
| R1 检索先行问答 | packages/kb-core/src/{retrieval.ts,extract-terms 由 api 侧持有}.ts + apps/api/src/qa/{qa.service.ts,assemble-context.ts}；prompt 约束仅基于给定上下文；引用锚点校验 apps/api/src/qa/citation-guard.ts（未命中剥离并标注） | 用例级：qa-smoke 用例1 真 LLM 回答带 `/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513` 可跳引用 |
| ├ Scenario 代码定位类问题 | 同上 | apps/api/test/qa-smoke.int.spec.ts 用例1（真 LLM 8.2s 往返）+ T15 E2E §4 headless 实测 kb_explore 11 次调用 |
| ├ Scenario 超出知识库范围 | qa.service 三级「未找到」 + citation-guard | qa-smoke 用例3：固定「未在知识库中找到…」+ done + citations=[] |
| R2 上下文预算与缓存 | apps/api/src/qa/assemble-context.ts（8k 可配、符号源码>调用关系>文档）+ cache-key.ts（hash(问题+project+revision)）+ qa.service 缓存回放 | int-8 预算截断用例；qa-smoke 用例2 cached=true 零新 LLM；T15 E2E 缓存短路回放 5177ms→6ms |
| ├ Scenario 预算截断 | assemble-context.ts 优先级截断 | apps/api/test/qa.int.spec.ts 预算截断用例（T9 int-8） |
| ├ Scenario 缓存命中 | cache-key + qa.service | qa.int 缓存命中用例 + qa-smoke 用例2（强分支）+ E2E 运行期复现 |
| R3 LLM 降级 | qa.service 三级降级（重试→纯检索列表→未找到）+ apps/api/src/qa/qa-concurrency.ts | **int-5（二级纯检索）/ int-6（三级未找到）用例覆盖**；运行期未自然复现（LLM 全程健康）——T15 E2E 如实声明并沿用 int 证据 |
| └ Scenario LLM 故障 | 同上 | 同上（「不影响其他功能」由全量回归兜底：int 319/0 failed + unit 855/855 + build 0） |

### mcp-access（specs/mcp-access/spec.md）

| Requirement / Scenario | 实现（锚点） | 验证证据 |
| --- | --- | --- |
| R1 MCP 工具面 | apps/mcp/src/tools/{kb-explore,kb-svn-history,kb-projects,register}.ts（SDK 锁 1.30.0）；返回含与 Web 一致定位信息（buildBrowseUrl 收口） | mcp-tools.int.spec 9 用例全链路（真 kb_test + InMemoryTransport） |
| ├ Scenario Claude Code 查询 | 同上 | **T15 E2E §4 运行期实测**：claude CLI 2.1.270 `mcp add -t http` 接入，headless 三问分别触发 kb_explore/kb_svn_history/kb_projects |
| └ Scenario 项目过滤 | kb-explore.ts 项目不存在分支 | mcp-tools.int.spec 用例3：明确「项目不存在」+ 可用清单 |
| R2 MCP 鉴权 | packages/kb-core/src/pat.ts（sha256 入库/一次性明文/前缀 8 位）+ apps/api/src/tokens/* + apps/mcp/src/{auth.ts,rate-limit.ts}（401 单出口、限流 30/min 突发 10） | tokens.int.spec 7 用例 + mcp auth/rate-limit 单测 + T15 E2E 401 双路径对照 + 吊销即时 401 |
| ├ Scenario token 校验 | auth.ts 401 不泄存在性 | E2E：无效 token 401 对照 + PAT id=3 吊销后即时 401（库内 revoked_at 实证） |
| └ Scenario 权限等同 | register.ts 仅注册三只读工具（admin 类工具面不注册） | mcp-tools.int.spec 用例1 工具清单机制断言 + E2E tools/list 仅三工具 |

## 三、Coherence

| 检查 | 结果 |
| --- | --- |
| design.md 决策 1（检索→组装→生成 + 引用锚点防幻觉） | 符合（citation-guard 未命中剥离 + T8/T9/T14 证据） |
| 决策 2（缓存键 hash(问题+project+revision)，PG qa_cache） | 符合（cache-key.ts + 迁移 1760000000003） |
| 决策 3（MCP 独立进程 + 共享 service 层） | **独立进程 ✓、kb-core 共享包 ✓；传输形态 stdio→HTTP streamable stateless 单传输——该偏差在计划自检记录（§13 偏差 3）与 Superpowers Design Doc 已落位**，delta spec 未规定传输形态，无 spec 矛盾；属已记录偏差，非新增漂移 |
| 决策 4（三工具够用、MCP 面只读） | 符合（register.ts 仅三只读工具；写面恰 writeAudit kind='mcp'，T12/T14/T15 三轮 grep 取证） |
| 决策 5（PAT 鉴权 + 按角色过滤工具） | 符合（pat.ts + auth.ts + 工具清单断言） |
| 决策 6（降级三级） | 符合（qa.service + int-5/6） |
| delta spec 与 design doc 漂移 | delta spec 在 build 期零修改（handoff hash 变化仅因 tasks.md 勾选）；无未记录漂移 |
| 代码模式一致性 | 最终审查接缝抽查 4/4 过（搬移零副本、QaSseEvent 三端一致、六变量三方对齐、文档间口径一致） |

## 四、门禁证据

| 门 | 命令 | 结果 | 新鲜度 |
| --- | --- | --- | --- |
| build | `pnpm -r build` | exit 0（10 包 Done） | **本 verify 亲跑**（2026-09-21） |
| unit | `pnpm test:unit` | 855 passed (855) / 87 files，exit 0 | **本 verify 亲跑** |
| smoke（ops） | `API_URL=http://127.0.0.1:3100 pnpm smoke` | `[smoke] PASS: api 健康、pg/redis up、worker 已连队列` | **本 verify 亲跑** |
| 全量集成（含真 LLM 冒烟） | `KB_IT=1 pnpm test:int` | **319 passed / 0 failed / 2 skipped**（skip=llm-smoke pre-existing skipIf），89s | 同日最终轻量审查亲跑（final-review.md，写库对账 +3 行审计恰对应复跑） |
| compose | `docker compose --profile full config --quiet` | exit 0 | 同日最终轻量审查亲跑 |
| 控制字节 | 全部 114 个变更文件 `grep -rcP '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]'` | 全 0 | 同日最终轻量审查亲跑 |
| 安全扫描 | PAT 明文（`kbp_[A-Za-z0-9_-]{30,}`）/*\_enc/*\_iv/*\_tag 明文/密码字面量 | 全部 0 命中 | 同日最终审查 + 本 verify 对文档目录复扫 0 |

## 五、问题清单

**CRITICAL：无。**
**WARNING：无。**

SUGGESTION / 记录性事项（均不阻塞，处置已定）：

1. 浏览器观感（流式渲染/引用跳转 UI）属**人工观察项**（仓规禁止 UI 机器验证）：HTTP 级等价证据已在 docs/kb-platform/e2e-ai-qa-and-mcp.md（SSE 帧序列 + /qa 可达），留用户日常使用确认。
2. LLM 故障降级未运行期自然复现（LLM 全程健康）：int-5/6 用例覆盖该路径，E2E 已如实声明——接受。
3. claude CLI 只向模型转发 structuredContent（客户端边界，服务端 structuredContent+text 双形态符合契约）：已记入 mcp-access-setup.md 已知边界。
4. 累积 MINOR 13 项终审 triage 已完成（final-review.md）：0 修复批 / 6 归档后小修或下游 change（5 处一行级 + #6 无归属 MCP 调用审计需 schema 决策→下游独立 change）/ 7 接受存档。
5. pre-existing skip：apps/worker/test/llm-smoke.int.spec.ts 2 skip（skipIf 环境门，非本 change 产物）。

## 六、最终结论

**All checks passed. Ready for archive.**——5/5 Requirements、9/9 Scenarios 全部有实现与证据；proposal.md 三条 What（检索先行 RAG / MCP Server + PAT / 问答页面）全部交付；任务 11/11、delta spec 两能力齐备。按流程运行 `comet guard ai-qa-and-mcp verify --apply` 推进至 archive 阶段。
