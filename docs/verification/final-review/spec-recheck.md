# Spec recheck

Pinned candidate: `f31a57f7d45485837e306fb168b044d9e52890af`; reviewed `6d671bdbfe198f5d62ffa3cc92cc6d7f341f040c...f31a57f7d45485837e306fb168b044d9e52890af` in the actual review-fixes checkout. Product fix: `076a6eb`. No repository edits, tests, builds, native operations or model calls performed.

**Original P2 batch-progress finding: resolved.** Spec `spec.md:47` requires “查看真实制作进度和失败原因”; ticket 06 requires “制作进度反映实际阶段”. `getBatchWorkspace` now materializes status from the existing current-generation progress projection. Readiness uses the current output's persisted content proof and current cover contract, rather than approval or historical successful task totals. The request joins the batch's current version, and stage selection follows the latest selection revision. Complete, partial, failed and pending results therefore follow the same facts as the output cards.

Worker settlement, list, detail, task and workspace reads converge on this projection; the persisted update is constrained by project, batch and current version. It does not rewrite input, review, artifacts or control state. Paused/stopped work retains its control semantics; the sidebar explicitly displays that state. Current workspace responses update the matching list row, and independent list polling also refreshes siblings while an empty or paused batch is selected.

The committed red log reproduces `running` versus expected `completed`. The seven-case green script and report cover live/reloaded success, partial/all failure, sibling isolation, pause/stop and late responses, retry, existing-result preservation during input editing, a distinct new generation, and real-service restart without duplicate work. The JSON `sidebar` string is an early pre-wait snapshot; subsequent explicit completion and reload assertions are the relevant evidence.

No additional substantiated specification deviation found in this delta. The export-location extraction preserves its previous behavior and removes the direct import cycle; no provider, template, production rule or editing capability was added.

This source recheck does **not** claim the root's newer unified build, clean-source relocation or affected native verification has passed; those gates remain separate.

**Remaining Spec findings: 0. Highest remaining priority within this axis: none.**
