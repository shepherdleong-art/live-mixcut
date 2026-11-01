# 03: 口播原声区间与生成前检查

Status: ready-for-agent
Execution: resolved

**What to build:** 口播素材也有有效区间：清单行和右侧详情显示实际说的话与起止（各加 0.2 秒）；生成时直接复用；原声＋配音模式下缺区间会拦生成，统一配音模式不拦。

**Blocked by:** 02 — 并发、超时和失败隔离

依据：[规格](../spec.md)

- [x] 口播加入工作池，和画面合计最多 4 条在飞。
- [x] 右侧详情显示实际说的话、有效区间、文件名台词（仅参考）；清单行显示区间和状态。
- [x] 区间是实际说话起止各加 0.2 秒，不伸进倒数和结尾口令，不超出素材时长。
- [x] 同一内容换批次复用原声结果；服务配置变了重跑；台词变了只重新清洗，不再调识别服务。
- [x] 服务未配置、调用失败、无人声、无音轨四种状态分别可见。
- [x] 生成时复用这次结果；原声＋配音模式缺口播区间拦生成，统一配音模式不拦。

## Comments

- 2026-11-01：口播真实转写请求接入与画面相同的 429 退避、共享降速和恢复机制；素材分析关闭适配器内部重试，其他生成路径默认重试不变。补充尾部口令与素材时长边界证据。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-analysis-concurrency.test.ts scripts/live-mixcut-material-speech.test.ts scripts/live-mixcut-voice-pipeline.test.ts`：并发与生成复用通过；口播测试修正测试句后单独复跑 → 1/1 通过。覆盖合计 4 路、0.2 秒区间、尾部口令与时长夹取、换批次/服务身份/台词变化、四种状态、生成前检查。
- 429 证据：持续 429 恰好 4 次且失败不缓存；第四次成功恰好 4 次并缓存；非 429 只请求 1 次；四段口播各 2 次且重试最大在飞 1；缓存复用不再请求。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-speech.test.ts scripts/live-mixcut-source-speech.test.ts scripts/live-mixcut-material-analysis.test.ts` → 3/3 通过，验证 OpenAI 兼容适配器空重试配置与既有行为。
- 生产浏览器 `node scripts/independent-material-analysis.playwright.test.mjs` 通过口播清单/详情、实际文本、有效区间、“按实际原声”和文件名台词“仅参考”；证据：`outputs/verification/material-analysis-review-fixes/browser-01/`。
- `node node_modules/typescript/bin/tsc --noEmit` 与改动文件 ESLint 通过。
