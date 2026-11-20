# Authorized run `luna08-20261117-04` — local resolver failure

Attempted: 2026-11-17 (Asia/Singapore)

The first authorized launch stopped during local module resolution, before any provider request:

```text
Error [ERR_MODULE_NOT_FOUND]: Cannot find module
'.../lib/script-providers/openai-compatible'
```

The isolated DB/schema copy was created, but no project analysis, ASR request, model request, clip, readback or acceptance result was produced. The run was retried under a new run ID with the repository's existing TypeScript extension loader; no execution-policy override was attempted.

- Isolated DB: `.cache/luna08-runs/luna08-20261117-04/data/workbench.db`
- External provider calls: 0
- Accepted evidence from this attempt: none
