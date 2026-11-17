# Authorized run `luna08-20261117-06` — model preflight gate stop

Attempted: 2026-11-17 (Asia/Singapore)

The new preflight `assertStoredScriptProviderExecutionAvailable('gpt', { capability: 'media' })` stopped the run before any ASR or model request:

```text
ProviderExecutionGateError: 尚未配置公司供应商
code: runtime_not_configured
executionScope: company
```

The isolated `storage/run/stack.json` had been copied, but `CREATIVE_STUDIO_APPLICATION_ROOT` pointed at the repository worktree rather than the installation directory that contains `config.yaml`. The runtime inspector therefore found neither required config location. The provider gate refused execution as designed.

Consequence:

- External ASR requests: 0
- External model requests: 0
- COS requests: 0
- Project analysis rows: 0
- Acceptance evidence: none

The next attempt uses the existing installation directory `I:\LiveMixcutData` as the application-root config location; it does not bypass the gate.
