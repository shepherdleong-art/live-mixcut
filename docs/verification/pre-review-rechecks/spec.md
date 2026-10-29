# Preliminary Spec recheck

Fixed candidate: `bc2667edf2d9e7e609c071ababfb7ba9fb0b306d` (product fix `c193311`); prior candidate `248447b61bf97270b424070c4156da5ebb5c895d`; original main `23bf2541877a310d08d7536c370f09106fc52145`. Reviewed `git diff 248447b...bc2667e`. The checkout had advanced to `7f69f5c` with eleven additional test-only lines, so source review used the requested immutable revision. No edits, tests, builds or native operations were performed.

## Original finding: resolved

Spec `spec.md:84`: “关闭时有序停止领取、处理中任务、媒体进程和数据库连接”. `lib/ffmpeg.ts` now routes every asynchronous direct FFmpeg/FFprobe spawn through `spawnMediaProcess`, keeps its lifecycle entry until actual `close`, combines caller/shutdown cancellation and blocks spawning after shutdown. Duration analysis propagates its signal; metadata/duration fallback paths cannot restart media after shutdown. Filter-capability probes share this ownership boundary.

Evidence matches the defect: `outputs/verification/pre-review-probes-real-before/report.json` records a real FFprobe child surviving normal old-service exit while shutdown reported zero pending tasks. The new `pre-review-probes/report.json` and `/private/tmp/live-mixcut-review-probes-real-green.log` record real FFprobe and FFmpeg metadata/duration paths reaped before normal service exit, with no additional fallback PID. The filter-capability slow decode and earlier FFmpeg-as-probe experiment are correctly distinguished as fault injection; they are not presented as successful real FFprobe metadata tests.

## Changed scope

The external-narration changes implement the retained capability in spec line 42. The frozen whole recording is used once, manual SRT timing/provenance survives scheduling, preview/edit/export/restart, and no TTS/ASR/alignment is substituted for it. Per-line picture budgets do not split the recording or invent word timings; existing shot/filler scheduling remains in use. Three public production cases cover separate cues, a cue spanning script lines and long-audio filler. Launcher application-root resolution restores the documented existing company connection. Neither change introduces a provider, template or new editing capability.

Clean Git-archive main/desktop build evidence identifies exactly `bc2667e`. Portable mixed-chain evidence records three unchanged video/cover pairs across the repair. The ongoing ordinary-TTS control is not treated as completed evidence here.

**Remaining substantiated Spec findings: 0; worst: none.**

Separate verification gates remain: ticket 09 real Finder reveal; ticket 10 final Mac/main-flow/lifecycle and delivery instructions; final all-ticket integration two-axis review. This preliminary recheck closes none of those gates. Real model/product-media acceptance remains the user's responsibility under the agreed plan.
