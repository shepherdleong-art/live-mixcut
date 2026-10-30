## Standards

Read-only affected-delta recheck of `212f0d91181a11139cdc2dbfffa3dbb4c81bdc0b...712d700afb293d1d1e3f1d361cc0381e3e28ac76`, using the fixed review-fixes tree. The earlier complete Standards review and batch-status recheck remain in force.

**New findings: 0. Remaining Standards findings: 0. Hard documented-standard breaches: 0. Actionable smell judgments: 0. Worst within this axis: none.**

`components/live-mixcut/LiveMixcutTaskPanel.tsx:326–330` adds a named, derived boolean for the current selected workspace’s live formal-render work. It requires matching batch identity, running batch control, running task expectation, and queued/running task status. This supplies the missing observation signal while retaining completed production status; it adds no mutable parallel status model or new publication implementation.

The existing task/workspace interval effects at `:340–357` still depend on primitive signals and retain their cleanup. They do not acquire array/object dependencies that would recreate intervals on each fetched workspace. The selected-batch guard prevents a retained sibling workspace from keeping the wrong batch’s loop alive. Existing success/failure publication handling at `:277–294` is unchanged. The product diff changes no backend aggregate, review gate, render contract, publication idempotency, supplier, template, or editing rule.

The added regression exercises public UI export through real render results, observes render-queued and published responses, and checks zero additional AI work. Its permission-failure case verifies visible failure and unchanged previously published bytes, restores permissions in cleanup, then uses the UI retry to publish the edited version. The nine recorded groups retain control/current-input/restart coverage. Separate normal-timing minimal/f3 green reports are clearly distinguished from the old-code delayed-GET causal probe; that probe is not presented as repaired behavior.

Evidence and source were inspected, not executed. No repository edits, tests, builds, native operations or paid calls were performed. Final current-build provenance, clean-source/portable execution and native affected-path verification remain the root task’s unfinished gates; this review does not claim them passed.
