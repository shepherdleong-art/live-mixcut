# Authorized run `luna08-20261117-05` — partial harness failure

Attempted: 2026-11-17 (Asia/Singapore)

Command:

```powershell
$env:LUNA08_RUN_ID='luna08-20261117-05'
$env:LUNA08_REAL_RUN_OUTPUT='docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-05'
$env:LUNA08_ISOLATED_ROOT='I:\实拍混剪工作台-PUIKIN\.cache\luna08-runs\luna08-20261117-05'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
```

## External calls made

Exactly seven Volc Flash ASR HTTP requests were made, all HTTP 200:

| sequence | endpoint | duration ms |
| ---: | --- | ---: |
| 1 | `https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash` | 1654 |
| 2 | `https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash` | 2013 |
| 3 | `https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash` | 1457 |
| 4 | `https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash` | 413 |
| 5 | `https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash` | 845 |
| 6 | `https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash` | 917 |
| 7 | `https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash` | 1069 |

No LiteLLM/model HTTP request was made. The seven ASR results were persisted in the isolated DB:

- 5 `transcribed`
- 2 `no_speech`

## Failure

The isolated run had a new project and batch:

- project: `fe5a2c94-2111-47f5-9201-7ec6fae0d3fe`
- batch: `09fb71c8-8c3e-47aa-9cb1-bafc8df85105`

Vision analysis failed for all seven materials before opening an HTTP request:

```text
模型分析失败：尚未配置公司供应商
```

The worktree-level `CREATIVE_STUDIO_APPLICATION_ROOT` pointed at a worktree with no `config.yaml`, and the isolated data root had no copied `storage/run/stack.json`, so the existing company-provider runtime gate correctly refused the model calls. This was a harness environment error, not a model result and not an override of the provider gate.

After the inference phase, the harness also hit:

```text
SqliteError: no such column: providerId
```

while reading `usage_call_events`. That table stores provider identity inside `snapshotJson`; the post-processing query was corrected without changing the provider gate.

## Preserved state

- Isolated DB: `.cache/luna08-runs/luna08-20261117-05/data/workbench.db`
- Material analyses: 0
- Luna stage-cache rows: 0
- Luna binding decisions: 0
- Usage event rows: 0
- No clip or readback acceptance artifact is claimed from this attempt.

This attempt is retained as failed evidence. It is not the accepted run.
