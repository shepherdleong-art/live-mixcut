# Luna 08 run 09 authorization

Run: `luna08-20261117-09`

Date: 2026-11-17

The user explicitly authorized this run to transfer the local S01–S07 extracted
frames and audio to the following configured destinations solely for Luna
retrieval and boundary analysis:

- `GPT-5-6-Luna-Standard`
- Volc ASR (`volc.seedasr.auc` / `bigmodel`)
- Tencent COS domain `chanzhong-1314313902.linshimuye.com`
- COS signed host `chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com`

COS is authorized only as the transport used by the configured company provider
so that `GPT-5-6-Luna-Standard` can retrieve this run's extracted frames.

No credentials, request bodies, signed URLs, image bytes, or audio bytes are to
be persisted as evidence.
