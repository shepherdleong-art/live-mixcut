# 统一候选两轴预审（未完成最终验收）

日期：2026-10-30。固定点为初始规格 `23bf2541877a310d08d7536c370f09106fc52145`；候选为 `248447b61bf97270b424070c4156da5ebb5c895d`，比较命令为 `git diff main...HEAD`。该候选组合了已验收集成分支和仍待原生验收的 09 候选。

以下为两个独立审阅者的报告，保留各自判断。工单 09 的 Finder 原生检查、工单 10 和全部完成后的最终集成审查仍未通过；本文件不用于关闭这些门槛。所有实际发现交由同一个实现者，在隔离修复分支复现并处理。

## Standards

Preliminary read-only review of `git diff main...HEAD`: fixed `23bf2541877a310d08d7536c370f09106fc52145`, candidate `248447b61bf97270b424070c4156da5ebb5c895d`. Reviewed extraction, lifecycle, provider settings, build resources and retained production paths. No hard violation of the supplied AGENTS/GLOSSARY/domain/triage rules found; the findings below are actionable heuristic/correctness judgments, not automatic smell violations. Existing reuse requirements take precedence over broad refactoring.

1. **[P1] Possible Duplicated Code: the two narration implementations disagree about imported audio.** In `lib/live-mixcut/formula/stage-executor.ts:158–163`, the V2 branch always executes `const narration = await synthesizeFormulaNarration(...service: input.service...)`; `pipeline-v2.ts:389–391` constructs its input exclusively from `request.input.ttsService`. The analogous legacy branch at `stage-executor.ts:246–249` reuses `input.externalNarration.audio`, validated by `narration-store.ts:32–38`. The public V2 generation route nevertheless accepts/freezes confirmed external audio and SRT. Consequently that input fails when no TTS is configured, or triggers fresh synthesis and changes the supplied voice when TTS is configured. Reuse the confirmed external-audio decision in the V2 narration/scheduling path and test through the actual V2 public generation boundary; the existing external-narration test omits rulesVersion and exercises legacy generation only. A localized fix is sufficient.

2. **[P2] Possible Shotgun Surgery: application-root resolution diverges across launchers.** `scripts/run-next.mjs:1–3` sets only `NEXT_MANUAL_SIG_HANDLE`, while desktop launchers separately provide `CREATIVE_STUDIO_APPLICATION_ROOT`. `lib/company-provider-runtime.ts:146–155` uses `applicationRoot = process.env.CREATIVE_STUDIO_APPLICATION_ROOT` and checks project-root `config.yaml` only when that env exists. Follow README:30 with project-root config, start this app’s LiteLLM via `scripts/start-litellm.sh`, then run `npm run dev` or `npm run start`: status reports `not_configured` and `assertProviderExecutionAvailable` rejects company models despite the owned healthy proxy. Set the application root consistently in the web launch path (and preserve it for sidecar cleanup), with a launcher-level regression. Do not bypass the gate.

Standards: 2 findings, 0 hard documented-standard breaches; worst is P1 imported narration being ignored. No tests/builds/native operations were run from this reused review checkout. Pending 09/10 native acceptance is outside this preliminary source review.


## Spec

Candidate `248447b61bf97270b424070c4156da5ebb5c895d`; fixed main `23bf2541877a310d08d7536c370f09106fc52145`; comparison `git diff main...HEAD`. Read-only source review, including all ten tickets, domain decisions, extraction boundary, settings, analysis, lifecycle, production/edit/export and portable-resource evidence. Existing ignored builds/dependencies were not executed or treated as candidate evidence.

## Findings

**[P2] Media probes escape the unified shutdown registry.** Spec `spec.md:84`: “关闭时有序停止领取、处理中任务、媒体进程和数据库连接”. `lib/ffmpeg.ts:201–205`, `249–253`, `321–325` and `404` spawn FFprobe/FFmpeg directly without registering them in `processLifecycle.ffmpegProcesses`; only `runFfmpeg` registers children. `probeDurationSec` also accepts no AbortSignal. This is reachable during explicit visual analysis (`lib/media-core/adapters/video-analysis.ts:28`) and video import (`lib/live-mixcut/media-catalog.ts:150`). If the user exits during a slow/failed duration probe, its full-decode FFmpeg fallback can exceed the 12/15-second shutdown budget. `lib/shutdown.ts:55–65` then closes SQLite and the service exits while this media child remains alive; `desktop/service-shutdown.ts:79–84` skips process-group cleanup once the service has exited. Imports have neither a registered request controller nor a passed probe signal, so shutdown can incorrectly report zero pending work immediately. Register/drain all probe children and propagate shutdown cancellation, including preventing fallback spawn after shutdown. Existing 06 media evidence observes a `runFfmpeg` child and does not cover these paths. This finding is source-confirmed; no new runtime reproduction was performed in this read-only review.

No additional substantiated missing product capability, scope creep or changed production rule was found. Four-step UI, two explicit analysis modes, manual-edit protection, auxiliary settings, current V2/edit/export paths and independent resource preparation are represented in code and recorded evidence.

## Outstanding verification gates — not missing product-code findings

Ticket 09 still requires real Mac Finder reveal. Ticket 10 remains unclaimed: final clean-source build/regressions, current Mac lifecycle/main-flow and independent delivery verification, final configuration/startup/data-location instructions, and final integration two-axis review remain required. Existing portable `dd05eae` evidence and prior ticket evidence do not close these final gates. Real paid-model/product-media business acceptance remains with the user, as specified.

Spec: **1 finding (P2)**. Preliminary review only.


以上为初审时的判断：规范轴 2 项，最高 P1，无硬性标准违规；规格轴 1 项，最高 P2。

## 修复复核

四项实际问题已在同一实现分支修复并整合：规范轴初审的 2 项及复核新增的长日志时长回退问题均已解决，剩余 0；规格轴的媒体探测停机问题已解决，剩余 0。分别见[规范复核](pre-review-rechecks/standards.md)、[规格复核](pre-review-rechecks/spec.md)和[实际红绿证据](pre-review-fixes.md)。

最新代码还通过精确 Git 源码归档构建、仅 standalone 搬移及完整真实生产／交付主链。Mac 原生门槛、工单 10 和全部完成后的正式集成审查仍待完成；本次预审与复核不关闭这些门槛。
