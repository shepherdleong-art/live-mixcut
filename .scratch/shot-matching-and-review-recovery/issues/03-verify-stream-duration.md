Status: ready-for-agent
Execution: resolved

# 03 原片时长核验与旧任务重试

## What to build

旧任务可以直接重试合法的原声镜头。真正越界或话语被截断时，剪辑师能找到对应的素材和区间。

## Acceptance criteria

- [x] 画面时长按排时间采用的同一画面计时基准核验，实际所用原声另查音轨、范围及受保护台词。原片身份、真实越界和内容变更检查仍有效。
- [x] 在 PS838 隔离副本中重试使用 IMG_1074.MP4 的旧任务：画面 5.485 秒、文件和音轨约 6.044 秒，合法区间通过原失败步骤，不需重写脚本或重新配音。历史记录结合冻结依据和原片复核。
- [x] 分别模拟画面或原声越界，提示可定位的素材、选取区间、实际可用范围和处理入口；脚本预估时长不会触发原片报错。
- [x] 单独复核脚本 6 被编辑后的受保护台词；确实截断时保留对应提示，不因修复音轨尾差而放行。

## Comments

- PR #15 验收使用桌面工作台原 PS838 批次的 SQLite 在线备份、已生成配音及原配乐。在隔离副本对脚本 4 和 8 的原执行检查任务点击等价的重试入口，两条由「公式原片时长与排时间不一致」转为成功。脚本 6 的当前编辑版保留截断台词提示，同时定位到 IMG_1021.MP4 的画面越界（所选 1.000–4.120 秒，画面 4.080 秒，音轨 4.616 秒）。前后三次检查之外的所有阶段结果摘要一致。

- 2026-12-10 计时基准：新增 `lib/live-mixcut/media-duration-basis.ts`，把口径拆成画面（视频流时长，按输出帧率向内对齐整帧）、音轨（第一条音轨时长）和容器时长；`VideoMediaProbe` 补 `videoDurationUs` / `audioDurationUs`（`lib/ffmpeg.ts` 的 ffprobe 读流时长，读不到或走 ffmpeg 回退时明确回退容器时长，不当成读到了视频流）。`durationUs` 保留为容器时长，旧调用方不受影响。
- 2026-12-10 校验改用同一基准：`formula/render-audio.ts`、`formula/output-audio.ts`、`batch-renderer.ts`、`formula/schedule-output.ts` 的画面出点对视频流、原声出点对音轨；冻结时长比较改为跨口径匹配（`matchesFrozenDuration`），不再拿容器时长和冻结的视频流时长做相等比较而误报「原片时长与排时间不一致」。
- 2026-12-10 提示可定位：画面越界与原声越界分别写素材编号或文件名、所选入出点、实际可用范围（画面长度/音轨长度分开）、脚本预估时长（仅说明，不参与判定）以及处理入口（重试核验 / 换镜 / 恢复原声）。脚本预估时长不参与任何原片长度判定。
- 2026-12-10 旧任务重试：执行检查结果版本 `1→2` 并带 `durationBasisVersion`，旧口径结果不当作已通过，按新口径重验；重试只新增执行检查阶段结果，既有各阶段 `resultJson` 逐字不变（不重写稿、不重排时间、不重新合成配音），复用同一 executionTask 且 `attemptCount` 递增。
- 2026-12-10 保护台词：确实截断报 `speech_incomplete`；把可用长度改按音轨（6.044s）后仍报，不因尾差放行。
- 证据夹具：真实 mp4（`color…d=5.48` + `sine 6.044s`，不加 `-shortest`）探测得 `videoDurationUs=5,480,000`、`audioDurationUs=6,044,000`、`durationUs=6,044,000`；画面出点 5.48s 合法、5.52s 报画面越界。PS838 真片已在 `H:\2026\十二月AI\20261204-PS838` 到位并复验：`IMG_1074.MP4` 实测视频流 5.485s、按 25fps 向内对齐 5.480s、音轨/容器 6.043855s，`scripts/ps838-duration-acceptance.manual.ts` 21 项断言全部通过（合法取段放行、5.52s 越界、跨口径冻结匹配不误报、脚本预估时长只作说明）。见 `docs/verification/ps838-live-acceptance.md`。
- 证据命令：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-media-duration-basis.test.ts scripts/live-mixcut-execution.test.ts scripts/live-mixcut-duration.test.ts scripts/media-duration-fallback.test.mjs scripts/live-mixcut-renderer.test.ts` 全部通过；`npx tsc --noEmit` 通过。
- 未做：旧 `formula/duration.ts` 的时间轴上界与 `output-arrangement.ts` 编辑期上界仍以容器时长为上界（过宽、不会误报），改口径会让已保存的越界人工范围变成非法，需要单独迁移策略。
