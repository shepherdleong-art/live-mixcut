# Luna 08 run 12 authorization

Run: `luna08-20261118-12`

Date: 2026-11-18

The user explicitly authorized this S01–S07 acceptance run to transfer the
local extracted frames and audio to the following configured destinations
solely for Luna retrieval and boundary analysis:

- `GPT-5-6-Luna-Standard`
- Volc ASR (`volc.seedasr.auc` / `bigmodel`)
- Tencent COS domain `chanzhong-1314313902.linshimuye.com`
- COS signed host `chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com`

COS is authorized only as the transport used by the configured company provider
so that `GPT-5-6-Luna-Standard` can retrieve this run's extracted frames.

No credentials, request bodies, request headers, signed URLs, image bytes, or
audio bytes are persisted as evidence.

Human labels were already frozen before this run and were not provided to the
model: `humanRangesExposedToInference=false`, `humanRangesUsedForInput=0`.
