# Spec publication recheck

Pinned delta: `212f0d91181a11139cdc2dbfffa3dbb4c81bdc0b...0fef0edf4caee9c1a212111b5635cce2fdb0ac2a` (merged fix tip `712d700afb293d1d1e3f1d361cc0381e3e28ac76`). Read committed source and evidence in the original target; excluded its documentation-only working changes. No tests, builds, native operations, repository edits or model calls performed.

**Automatic-publication regression: resolved.** Spec `spec.md:55` requires exporting the playable video, corresponding cover and manifest; `:80` requires “编辑后的预览、渲染与导出使用一致的制作状态”. A generation can correctly be `completed` while a newly requested formal render is still queued/running. `LiveMixcutTaskPanel.tsx:327–332` now keeps task/workspace polling alive for that render in the currently selected workspace, only while its expected state and batch control state are `running`. The existing export handler still reads the queued workspace immediately. Subsequent polling observes the real success or failure; the existing pending-export effect can then issue the publication request or show the render failure. The fix does not falsify the generation status or bypass review, render-contract or publication gates.

Evidence distinguishes diagnosis from validation. The delayed-GET timing probe identifies the missing observation but is not counted as repaired acceptance. The normal-timing f3 replay records continued GETs, a real 17.332-second render and the browser's second POST publishing the video/cover, without AI work. The permanent regression is red before repair and green afterward. Its nine groups include actual candidate-directory EACCES, visible UI failure, unchanged previous publication bytes and UI retry automatically publishing the current edited version, alongside prior batch/control/input/restart cases.

**Original P2 batch-progress finding remains resolved.** This delta changes only the client polling predicate; canonical current-generation aggregation, persisted batch status, shared API projection and list refresh remain unchanged. The regression explicitly keeps the batch `completed` during formal rendering.

No additional substantiated missing requirement or scope expansion found. The root's newer unified build, full regressions, exact-source relocation and affected native verification remain separate pending gates, not claims made by this review.

**Remaining Spec findings: 0. Highest remaining priority within this axis: none.**
