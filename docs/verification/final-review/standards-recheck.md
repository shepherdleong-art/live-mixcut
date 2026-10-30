## Standards

Read-only recheck of `6d671bdbfe198f5d62ffa3cc92cc6d7f341f040c...f31a57f7d45485837e306fb168b044d9e52890af`, using the fixed candidate in the review-fixes worktree. The original whole-diff Standards conclusion remains valid.

**New findings: 0. Remaining Standards findings: 0. Hard documented-standard breaches: 0. Actionable smell judgments: 0. Worst within this axis: none.**

- `lib/live-mixcut/batch-workspace.ts:784–794` derives the aggregate from the existing current-request readiness projection, then updates only that project/batch/current-version status. It does not introduce another stage/task-count interpretation. The `controlState === 'running'` guard preserves paused/stopped results. `:830–831` limits the shared refresh entry to formula batches; semantic behavior stays on its existing path.
- List/detail/task reads reuse that entry (`batches.ts:22–35`, batch detail route `:28`, tasks route `:30`). `runner.ts:456–464` refreshes after attempt settlement and isolates refresh failure from the attempt’s result. Ownership/readiness checks and the prior commit/lease/control fences remain intact.
- Moving the unchanged export-location queries into `batch-export-location.ts:8–20`, with compatibility re-exports at `batches.ts:20`, removes the direct workspace/list import cycle. Both consumers exist now; this is a justified module boundary, not speculative generality or an unnecessary middleman. Directory and naming rules are unchanged.
- `LiveMixcutTaskPanel.tsx:240` synchronizes the selected row; `:353–368` independently polls sibling rows with cancellation on cleanup/project change. `BatchProductionSidebar.tsx:71–73` presents existing paused/stopped controls separately from production completion. No supplier, template, scheduling rule, or editing capability was added.

The committed public-production script and records cover seven success/failure/control/retry/current-input/restart groups, plus five focused retained regressions, types and lint. These were inspected as evidence, not rerun. The report correctly distinguishes headless production UI from Mac native validation. Final unified build provenance, clean-source/portable verification and native affected-path checks are not claimed complete by this recheck. No repository edits, tests, builds, paid calls or GUI operations were performed.
