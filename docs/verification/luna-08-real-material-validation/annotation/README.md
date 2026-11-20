# Luna 08 human annotation packet

Generated: 2026-11-16T18:43:20.266Z

There are **zero human labels** for N01–N10. Candidate media pointers were found from existing production records and the frozen S01–S07 experiment, but every `isHumanLabel` flag is `false`.

The human must fill every field in `missing-labels.csv` (or mirror it in `missing-labels.json`) before any new inference:

- `onCameraSpeech`: yes/no/unknown, based on watching the actual video.
- `plannedLine`: the planned spoken line, not the actual transcript.
- `startCommandTextAndWordTiming` / `endCommandTextAndWordTiming`: exact complete command text and human-checked word/millisecond timing.
- `formalStateDescription`: what visibly marks formal filming establishment/exit.
- Acceptable and preferred in/out ranges, with `mustExcludeSec` listing setup or release imagery.
- `toleranceInterpretation`: whether the tolerance comes from a clear state transition or an editing preference.
- `reviewedBy` and `reviewedAt`.

Freeze a copy of the completed packet before running any model. Do not paste model output into these fields.

The two existing S01/S02 saved human ranges remain the only human ranges; they are not an independent holdout. No claim about general 0.07-second accuracy is made.
