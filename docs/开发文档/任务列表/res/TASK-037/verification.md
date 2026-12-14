# Acceptance evidence

<!-- comet-native:acceptance-evidence:start -->
[
  {
    "acceptance_id": "acceptance-2b74ec889f7851e3dbae53da1140d18b5a7972f0fb3482ab6e29e303849a355b",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  },
  {
    "acceptance_id": "acceptance-ec76f69af3bd8222c1a3cfca96134416466146cbf0b1367ba33b8cd40296ab4d",
    "evidence_refs": [
      "apps/web/src/components/DiffViewer.vue",
      "apps/web/src/views/review-detail-wiring.spec.ts"
    ]
  }
]
<!-- comet-native:acceptance-evidence:end -->

# Commands and results

- `npx vitest run apps/web/src/views/review-detail-wiring.spec.ts apps/web/src/views/review-view-model.spec.ts apps/web/src/utils/diff-rows.spec.ts` — 通过：3 个文件、99 条用例全部通过（2026-11-18）。
- `pnpm test:unit` — 通过：143 个测试文件、1605 条用例全部通过（2026-11-18）。
- `pnpm --filter @kb/web build` — 通过：`vue-tsc --noEmit && vite build` 成功。
- `comet native check review-detail-collapse-inline-comments` — 通过，receipt：`runtime/evidence/check-receipts/2e5cb5ffe5a59f4eae0c849776e5a9d9cf36a4c119e6eb0162a9e7f49d79bfcd.json`。

# Skipped checks

- 浏览器端人工走查（折叠提示的实际间距与点击手感）未执行：当前环境无可用浏览器/headless 会话。折叠/展开接线由 `review-detail-wiring.spec.ts` 源码断言把守；本机 Docker 栈更新后可在浏览器实测。

# Spec consistency

- `apps/web/src/components/DiffViewer.vue`：
  - `expandedAnchors` 默认空集，所有有评论的行初始为折叠态；行下方只渲染 `.inline-toggle` 提示（「💬 N 条评审建议 · 展开 ▸」），不渲染正文、作者与时间。
  - `toggleInline` 在锚点集合中增删 `anchorKey(path, line)`，提示文案随之变为「收起 ▴」；展开后才渲染原 `.inline-comments` 区块（AI 标签、作者/时间、编辑/删除、「评论这一行」）。
  - `commentsFor(...).length` 为 0 的行不渲染提示，行结构不变。
  - `submitEditor` 成功分支调用 `expandInline(e.path, e.line)`，新评论提交后该行自动展开。
  - `watch(files)` 重置 `expandedAnchors`，切换文件后回到默认折叠。
- 折叠只是展示层状态：无新增请求、未改数据模型、未改接口与权限。
- 历史 diff 页与浏览页不传评论数据，`DiffViewer` 行为逐字不变。

# Known limitations and risks

- 折叠状态不持久化：切换文件、刷新页面后恢复为收起（与 D2 一致）。
- 展开后的编辑/删除、「评论这一行」与折叠前行为一致；AI 条目仍不可编辑/删除。
- 提示条显示的是当前可见评论数（人工全集 + 通过过滤/忽略后的 AI）；过滤或忽略变化时数量随之更新。
- 浏览器端实际观感未人工走查，见 Skipped checks。

# Conclusion

行内评论默认按行折叠、点击提示展开/收起、提交新评论后自动展开、无评论行不显示提示，均已实现并有 1605 条单测、`vue-tsc`/`vite build` 与内置 check 证据。结论：pass。
