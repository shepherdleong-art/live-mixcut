Status: ready-for-agent
Execution: claimed
Blocked by: 07

# 08 · 回放既有样本并补验真实切点效果

关联：[spec 的真实素材验证与冻结结果](../spec.md#testing-decisions)。要先完成 [07](07-workflow-regression.md)。

## 要解决的问题

当前只有两条既有人工范围，且一秒规则是在看过结果后提出。接入可运行不等于能减少人工校对；需保留原有证据并补足长时间找构图、口令组合和正常运镜的反例。

## 工作范围

- 只读当日冻结输出，先做确定性回放，核对 S01–S07 的最终范围和来源；原始模型请求／响应、人工范围和归档诊断不改写。
- 通过接入后的显式分析入口在隔离环境独立运行同一批素材，冻结提供方、提示词、采样和后处理版本，保存阶段结果、实际耗时、调用次数及可播放对照。
- 补充代表性素材，至少覆盖：开头连续数秒调整；结尾松手／甩动；正常平稳运镜；正常起落幅或静止展示；双端现场口令；仅开拍或仅停拍口令；无口令口播；极短镜头。不能把同一素材的重复推理算成独立素材。
- 新样本的人工参考先于模型推理冻结，记录允许范围／容差和排除原因；若尚无人工标注，完成可独立完成的准备并明确缺口，不由 AI 自己制造“人工真值”。
- 模型请求、窗口选择和运动阈值均不接触人工答案。旧 S01／S02 只在最终评分时使用。
- 报告每端有符号误差、绝对差、废片残留、正式内容误裁、是否需人工调整，分别对比原片首尾一秒、Luna 粗定位、密集复核和复核后内缩。
- 同时检查 ASR 是否保留完整正式字词、排除清洗拍摄话语；以实际听看核对必要样本，不仅以 ASR 自证 ASR。
- 用 07 的失败注入结果佐证 ASR 失败组合，真实样本佐证有口令和单端口令组合。不能把本批“没有口令”的结果当成有口令分支已实测。

## 验收条件

- [x] 固定回放得到 S01 1.00–6.80、S02 1.00–6.55、S03 1.00–7.80、S04 1.00–5.50；口播 S05 2.51–6.31、S06 2.08–5.12、S07 1.64–5.40。
- [x] 新推理独立留存，原数据和人工标注哈希未变化；新结果不要求与旧模型随机输出逐字相同。
- [x] 新增代表性状态有独立人工参考和可核查片段，没有拿模型建议回填人工答案。
- [ ] 重点长开头调整和尾部收机在人工可接受范围内被排除，正常正式画面没有未解释的严重误裁；逐条记录通过或失败。
- [x] 无口令口播不额外裁一秒；听看核对没有自动切掉正式台词。单端／双端口令端未重复内缩。
- [x] 全部对照片段通过完整解码与时长检查，预览范围对应原片坐标；原片、生产数据库和已有人工记录未改变。
- [x] 报告明确只有两条旧人工参考、规则非独立留出测试、10 fps 观察粒度与新增样本数量；不宣称普遍 0.07 秒精度。
- [x] 所有严重残留／误裁反例已有修正与复验，或明确列为未达标；样本／人工参考不足时本票保持未完成。

## 验证与导航

参考：[当日逻辑 HTML](../../../outputs/verification/2026-11-16-素材分析测试逻辑.html)、[Luna 汇总](../../../outputs/verification/luna-boundary-refinement/summary.json)、[最终内缩数据](../../../outputs/verification/luna-boundary-refinement/trim-comparison.json)、[口播数据](../../../outputs/verification/luna-boundary-refinement/speech-comparison.json)、[冻结参考](../../../outputs/verification/gemini-material-input-comparison/references.json)、[原视频对照页](../../../outputs/verification/luna-boundary-refinement/index.html)。

## 交付与完成规则

交付新的独立验收目录：样本清单、冻结人工参考、版本清单、原始结果、指标表和可播放 HTML。结论分别写“工程接入通过”“哪些实拍效果通过”“仍缺什么”，不能用平均值掩盖反例；真实验收通过后才建议启用新默认，不在本票自动重分析全部生产素材。

## Comments

2026-11-16：两条旧人工参考的端点 MAE 从原片一秒基线 0.5258 秒到复核内缩 0.0725 秒；这只是固定小样本事实，不能成为全体素材统一精度门槛。

2026-11-17：已完成可独立执行的部分，只勾选真正有证据的两项；本票保持 `Execution: claimed`。

新增证据目录：`docs/verification/luna-08-real-material-validation/`。其中包含：

- `frozen/source-media.frozen.json`：S01–S07 原片完整 SHA-256、size、纳秒 mtime；7 条共 206,266,021 字节。原片抽帧哈希复核粗定位 221/221、密集复核 550/550。
- `frozen/asr-caches.frozen.json`：7 条既有 ASR 缓存行、服务身份、原文/词级时间及 transcript SHA-256。
- `frozen/version-manifest.json`：provider/ASR 配置身份、prompt/sampling/motion/parser/ASR 方法版本、28 个 prompt/request 文件与 73 个阶段产物的哈希。
- `frozen/references.frozen.json`：只把真实存在的 S01 `1.00–7.04`（记录 `1d1c4bf4-db91-4e2e-ac82-6ff0c41a915d`）和 S02 `1.00–6.60`（记录 `53d78e2a-a52d-4de7-9b2e-2efd89a4a0ee`）记为人工参考；S03–S07 为 null，暂定观察明确标为非人工真值。
- `replay/results.json`、`replay/metrics.csv`：经生产 `decideLunaMaterialBoundary` 回放，精确决策和 25 fps 向内对齐分开记录。七条 exact/render/full-frame 分别为 S01 `1.00–6.80` / `1.00–6.80` / 145，S02 `1.00–6.55` / `1.00–6.52` / 138，S03 `1.00–7.80` / `1.00–7.80` / 170，S04 `1.00–5.50` / `1.00–5.48` / 112，S05 `2.51–6.31` / `2.52–6.28` / 94，S06 `2.08–5.12` / `2.08–5.12` / 76，S07 `1.64–5.40` / `1.64–5.40` / 94。新增模型调用 0、转写调用 0。
- `media/`、`media-verification.json`：23 个历史对照片段复制后哈希相同，全部完整解码；七条原片复制后核验 SHA-256 / size / mtime 未变化。
- `annotation/missing-labels.json`、`missing-labels.csv`、`README.md`：N01–N10 的人工标签数为 0。文件只给候选媒体指针和必填字段，`isHumanLabel` 全为 false；没有把旧模型观察或候选状态写成人类真值。
- `index.html`、`report.md`、`metrics.md`：可播放对照、原始结果索引、逐端误差/残留/误裁表，以及明确分开的“工程回放通过 / 真实效果未解决 / 仍缺什么”。

验证命令与结果：

```powershell
node scripts/live-mixcut-port/run-tests.mjs `
  scripts/luna-08-replay.test.ts `
  scripts/luna-08-annotation.test.ts `
  scripts/luna-08-report.test.ts `
  scripts/live-mixcut-luna-workflow-regression.test.ts `
  scripts/live-mixcut-effective-boundary-decision.test.ts
```

结果：`5/5 通过`；整链回归 32 秒，其余 0 秒。`npm run typecheck` 通过；本票新增脚本定向 ESLint 为 `0 errors, 0 warnings`。

真实 provider 尝试：`http://127.0.0.1:4001/health/liveliness` 返回 HTTP 200，配置为 `gpt / GPT-5-6-Luna-Standard / company / vision`，ASR 为 `volc-flash-asr / volc.seedasr.auc / bigmodel`，COS/ASR 所需环境键均存在（未记录值）。启动 `node scripts/luna-08-real-run.ts` 时，执行策略在发出任何外传请求前拒绝：该流程会把本地抽帧和音频上传到外部 Luna/ASR 目的地，而当前授权未明确覆盖这些目的地。该结果记为“服务/授权不可用”，不是模型失败。没有发出模型或 ASR 请求，没有新阶段结果、真实耗时或切点效果可报告；临时隔离数据库副本在记录后已删除。

未勾选项及原因：

- 新推理独立留存：未执行真实 provider 运行。
- 新增代表性状态人工参考：N01–N10 全缺人类标签。
- 长开头/尾部收机真实效果：无人签认，不能判定。
- 无口令口播听看和单端/双端口令真实样本：只有既有 ASR/历史样本；ASR 失败与口令组合仅由 ticket 07 可控故障注入覆盖，不能冒充真实样本已验收。
- 全部新增对照片段与生产数据库前后不变：历史对照片段和原片已验证，但没有真实新结果的片段；也没有在真实运行前后形成完整生产库对照。
- 严重残留/误裁反例修正或判未达标：没有真实新结果可产生/复验这些反例，故保持未解决。

2026-11-17 授权真实运行：

用户随后明确授权把 S01–S07 的本地抽帧/音频发送到当前配置的 `GPT-5-6-Luna-Standard` provider 和 Volc ASR。本次没有绕过执行策略。

本地/预检失败均保留，没有覆盖：

- `real-run/authorized-luna08-20261117-04/bootstrap-failure.md`：缺少 TypeScript extension loader，0 外传。
- `real-run/authorized-luna08-20261117-05/partial-failure.md`：7 次 ASR HTTP 200；7 条画面分析在 HTTP 前报“尚未配置公司供应商”；post-processing 另有 `usage_call_events.providerId` 错列。
- `real-run/authorized-luna08-20261117-06/gate-failure.md`：硬预检以 `runtime_not_configured` 停止，0 外传。
- `real-run/blocked.txt`：授权前阻断原文原样保留。

接受证据：`docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-07/`。

准确命令：

```powershell
$env:LUNA08_RUN_ID='luna08-20261117-07'
$env:LUNA08_REAL_RUN_OUTPUT='docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-07'
$env:LUNA08_ISOLATED_ROOT='I:\实拍混剪工作台-PUIKIN\.cache\luna08-runs\luna08-20261117-07'
$env:CREATIVE_STUDIO_APPLICATION_ROOT='I:\LiveMixcutData'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
node scripts/luna-08-real-evidence.ts
node scripts/luna-08-report.ts
```

实际目的与服务：

- 模型：`gpt / GPT-5-6-Luna-Standard / company`；本地 `http://127.0.0.1:4001/v1/chat/completions`，LiteLLM 上游 `https://llm-gateway-idc.linshimuye.com/v1`。17 次 POST 全部 HTTP 200，返回模型均 `GPT-5-6-Luna-Standard`；0 次重试。
- ASR：`volc-flash-asr / volc.seedasr.auc / bigmodel`，`https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash`。7 次 POST 全部 HTTP 200；5 `transcribed`、2 `no_speech`；0 次重试。
- 预算/用量：17 次模型调用在 usage ledger 合计 `340000` micros（`0.34` 个计费单位，账本未编码币种）；输入 389192 / 输出 11908 tokens。ASR 成本未记录。
- 传输：COS 648 次（180 PUT、288 GET 206、180 GET 404）；LiteLLM health 18 次 GET 200。日志不含 headers、body、密钥、签名或图片/音频。

真实结果：

| 样本 | 状态 | 真实精确 s | 真实渲染 s | 帧 | 历史精确 s | S01/S02 人工 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| S01 | complete | 1.000–6.703 | 1.000–6.680 | 142 | 1.00–6.80 | 1.00–7.04 |
| S02 | complete | 1.800–6.500 | 1.800–6.480 | 117 | 1.00–6.55 | 1.00–6.60 |
| S03 | needs_evidence | — | — | — | 1.00–7.80 | 缺 |
| S04 | complete | 2.200–4.903 | 2.200–4.880 | 67 | 1.00–5.50 | 缺 |
| S05 | complete | 2.510–6.310 | 2.520–6.280 | 94 | 2.51–6.31 | 缺 |
| S06 | complete | 2.080–5.120 | 2.080–5.120 | 76 | 2.08–5.12 | 缺 |
| S07 | complete | 1.640–5.400 | 1.640–5.400 | 94 | 1.64–5.40 | 缺 |

有保存人工参考的误差：

- S01 入 `+0.000s`、出 `-0.337s`；尾部误裁 0.337s；渲染尾部误裁 0.360s。
- S02 入 `+0.800s`、出 `-0.100s`；头/尾误裁 0.800/0.100s；渲染 0.800/0.120s。
- S01/S02 真实精确端点平均 MAE `0.30925s`，旧内缩 `0.0725s`。同样的两条旧参考、非独立留出，不能外推；但真实结果确实更差。

失败与冲突：

- S03 coarse HTTP 200 但状态 `uncertain`：开头约 1.75–2.50s 门框遮挡/快速建立，尾部仍推进、未见退出；没有候选范围，未调用端点复核，也没有片段。
- S02 全片视觉动作称从 0s 连续，但端点复核找到 0.800s 更晚的正式起点；保存人工为 1.000s。新入点 1.800s 是真实 0.800s 头部误裁。
- S01/S03 的 ASR 有转写，而视觉观察无对镜说话；可能是画外/背景人声，未由人听看判定。
- S01 尾部原始 `keep_edge` 与数值裁切不一致；解析器保留原始响应并纠正为 1.317s 内缩。
- S02/S03/S04 的 ASR/全片画面容器时长分别比 Luna 视频流长 0.103/0.491/0.484s；本次边界使用视频流坐标。

完整解码与不变性：

- 12 个真实片段全部存在、SHA-256 与 run.json 一致、再次完整解码通过；视频流时长均在 1 帧内，最大差 0.013667s；首帧对源片起点 SSIM 0.9976–0.9995。
- 7 条原片运行前/后/当前 SHA-256、size、mtime 均与冻结一致。
- 生产 DB 主库前后 SHA-256 均为 `01bdf10d7886a15f1246a15dcd0dd0f68d7ab5b363c0904dc1629d0f012062a1`，当前仍一致；WAL 0 字节，SHM 哈希相同但 mtime 变化。
- 23 个历史片段保留且全部可解码；人工参考/标注文件未改。

本次勾选：

- 新推理独立留存、原片/人工记录未变。
- 所有真实生成的 12 个片段完整解码、时长与源坐标核验通过，生产库前后未变。
- 严重反例已明确列为未达标：S03 无自动结果，S02 有 0.800s 人工参考头部误裁；这不是“修正后通过”。

仍未勾选：

- 新增代表性状态人工参考：N01–N10 仍 0 条。
- 长开头/尾部收机人工可接受与正常画面严重误裁逐条通过：S02 已出现真实反例，S03/S04–S07 缺人工参考。
- 无口令口播听看、单端/双端口令真实样本：S05–S07 只有 ASR/视觉机器证据，没有人耳签认。

因此 `Execution: claimed` 保持不变，不能建议把该自动边界作为已验收默认。剩余必须先补人的 S01/S02 反例裁决、S03 人工范围、S04–S07 边界标签与 S05–S07 听看；独立代表 N01–N10 仍为空。

2026-11-17 合并与复验：

- `git fetch origin spec/luna-material-boundaries` 返回 `fatal: couldn't find remote ref spec/luna-material-boundaries`；没有远程同名分支可拉取。
- 本地当前集成 tip `spec/luna-material-boundaries` = `82bb241`，是本分支接受运行提交的祖先。`git merge --no-ff spec/luna-material-boundaries` 返回 `Already up to date.`，无需伪造合并提交。
- 合并检查后重跑：`npm run typecheck` 通过；4 个改动脚本的定向 ESLint `0 errors, 0 warnings`；ticket 08 五个定向测试 `5/5 通过`（整链回归 40 秒）。
- 本地 headless Chromium 打开 `index.html`：35 个 video 元素、0 个媒体加载错误；S03 失败文本可见。截图见 `real-run/authorized-luna08-20261117-07/html-top.png`、`html-s03.png`。

2026-11-17 S02/S03 受控质量修复：

- 已用授权真实运行的阶段事实复现：S02 入点复核 `0.800s` 被再叠加强制一秒后成为 `1.800s`；S03 粗定位 `uncertain` 但范围 `2.252–8.936667s` 结构合法，旧流程却未生成候选范围或端点复核。
- 修复以受控阶段事实验证：S02 形状精确入点改为 `1.000s`，原始 `0.800s` 复核证据保留并记录纠正 warning；`1.200s` 清晰准备段仍得到 `2.200s`。S03 形状现在触发两端复核，受控成功结果为 `1.000–7.800s`；复核不确定、失败或缺候选范围时仍 fail closed。
- 临时候选可写读阶段缓存并复用；`luna-edge-prompt/2`、`luna-boundary-parser/2`、`formula-luna-binding-final/2` 使旧阶段/最终缓存失效。详情见 `docs/verification/luna-boundary-quality-fixes.md`。
- 本次没有发出真实 provider/ASR 请求，没有改写历史原始响应或运行证据。S03 真实新端点范围和 S02 真实重跑仍未验证；本票继续 `Execution: claimed`，上述真实效果项仍不能勾选。
- 提交 `0985aa6` 后合并当前 `spec/luna-material-boundaries` tip `0db0b3b` 返回 `Already up to date.`。合并后 `npm run typecheck`、定向 ESLint 和 15 个聚焦边界测试均通过（`15/15`）；生产构建也通过，剩余两条 Turbopack NFT tracing 为仓库既存警告。

2026-11-17 S02/S03 修复后授权真实重跑：

- 用户明确授权本 run 把 S01–S07 的 JPEG 抽帧上传到 COS `chanzhong-1314313902.linshimuye.com` / signed host `chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com`，仅供 `GPT-5-6-Luna-Standard` 取图；Luna 和 Volc ASR 沿用先前授权。授权、调用和证据中均无凭据、签名、请求体或媒体字节。
- 新 run `luna08-20261117-08` 使用独立 `spec/luna-08-rerun` worktree、隔离 DB `.cache/luna08-runs/luna08-20261117-08` 和同一冻结源片/引用。run 07、04–06、blocked 及旧人工证据未改动。
- 实际发出 **19** 次 Luna HTTP 200（17 → 19；coarse/head/tail = 4/4/4），**0** 次模型重试；**7** 次 Volc ASR HTTP 200，**0** 次重试。所有响应模型均为 `GPT-5-6-Luna-Standard`。模型累计 HTTP 时间 345314 ms（run 07 为 284267 ms），整次 run 153091 ms（run 07 为 142383 ms），usage ledger 380000 micros（run 07 为 340000），输入/输出 token 446386/13899（run 07 为 389192/11908）。
- 逐条 07 → 08 精确范围：S01 `1.000–6.703` → `1.000–6.700`；S02 `1.800–6.500` → `1.000–6.450`；S03 两边均为 `needs_evidence`、无范围；S04 `2.200–4.903` → `needs_evidence`；S05 `2.510–6.310` 不变；S06 `2.080–5.120` 不变；S07 `1.640–5.400` 不变。自动完成从 6/7 降至 **5/7**。
- S02 live：raw head `0.000s`、无 warning、final `1.000–6.450s`，所以本次没有重演 run 07 的 raw `0.800s`。对 run 07 的持久化 S02 事实执行 0 网络调用的当前决策回放：raw head 仍为 `0.800s`，final exact `1.000–6.500s`，并产生“未超过强制 1 秒内缩，避免重复裁切”的 warning；raw 保留、final 起点、warning 四项检查全部通过。重复内缩缺陷已由该确定性回放确认修复，但 live 的 0.8s 分支未重新观测。
- S03 live：coarse 为 `confident` 的 `2.252–8.936667s`，head 与 tail 各调用一次；head `complete @ 0.000s`，tail `uncertain`，不确定区间 `8.703–8.903s`。最终 `needs_evidence`、exact/render 均 null、pending 仅“出点复核未完成”，没有用候选范围伪造片段。本 run 没有重现 run 07 的 `uncertain` coarse，因此临时候选触发复核仍只有受控回归证据；端点不确定时 fail closed 已由 live 结果确认。
- S04 回归：coarse 仍为 `0.000–6.803s`，但 head review 在 `0.600–0.900s` 间返回 `uncertain`，tail `complete @ 6.303s`；没有生成 final/render，旧 `2.200–4.903s` 未被回填。这是本次修复后明确的新失败。
- S01/S02 旧人工参考精确端点 MAE 从 `0.30925` 降至 `0.12250s`，但仍差于历史固定内缩 `0.0725s`。S01 入/出误差 `0 / -0.340s`；S02 为 `0 / -0.150s`。S02 头部 0.800s 误差消失，尾部误差由 -0.100s 变为 -0.150s。两条仍是旧参考、非独立留出，不能外推。
- 新 previews 10 个（只有 5 条 complete）；全部存在、SHA-256 匹配、再次完整解码、视频流时长在一帧内、首帧 SSIM ≥0.95，SSIM 范围 `0.997655–0.999470`。七条原片运行前/后/当前哈希、size、mtime 未变；生产 DB 前后与当前均为 `01bdf10d7886a15f1246a15dcd0dd0f68d7ab5b363c0904dc1629d0f012062a1`。
- 证据目录：`docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-08/`。其中 `before-after.json/.csv`、`fix-acceptance-replay.json`、`comparison.*`、`readback.json`、`stage-observations.json`、`provider-usage.json`、`generation-snapshot.json`、`sanitization.json`、`authorization.md` 和 10 个 previews；根目录 `report.md`、`metrics.md`、`index.html` 已同时记录 before/after。
- 验证：定向边界/回放/报告测试 `5/5` 通过，`npm run typecheck` 通过，改动脚本定向 ESLint `0 errors, 0 warnings`；headless Chromium 打开 HTML 得到 22 个 before/after video 元素、22/22 加载 metadata、0 媒体错误。截图 `real-run/authorized-luna08-20261117-08/html-smoke.png`。
- 提交 `54853c8` 后检查当前 `spec/luna-material-boundaries` tip 仍为 `b5c05e3`；`git merge --no-ff spec/luna-material-boundaries` 返回 `Already up to date.`，该 tip 已是本分支祖先，没有伪造空合并提交。
- 人工缺口未变化：新增人工边界/听看标签 **0**，N01–N10 仍空。没有对 S03/S04–S07 宣称人工通过。`Status:` 不变，`Execution: claimed` 保持不变；本票不能 resolved。

2026-11-17 有界端点不确定：

- 使用 run 08 的 S03 tail 与 S04 head 原始响应回放，不发出 provider/ASR 请求。S03 的 `formal → uncertain → release` 和 S04 的 `setup → uncertain → formal` 均被解析器识别为有界不确定；端点只取观察时间：S03 tail `8.703s`、S04 head `0.900s`。模型 `boundary.timeSec`（`8.803s`、`0.800s`）和中点不参与取值。
- 经生产编排和最终决策，S03 精确 `1.000–7.703s`、渲染 `1.000–7.680s`；S04 精确 `1.900–5.303s`、渲染 `1.920–5.280s`。原始响应、`uncertaintyUs`、`resolution="bounded_uncertainty"` 和 warning/correction 保留；S03 头部复核与 S04 尾部复核继续按各自完整端点计算。
- 负向回归覆盖缺相邻状态、非相邻边界、观察异常重叠、边界密集证据不足、区间反向、区间覆盖整个复核窗口和相邻状态类型错误；这些情况仍不产生端点或最终范围。直接 `0.900s` 入点复核仍受冗余内缩 guard 影响，只有有界不确定合成端点会按 `+1s` 得到 `1.900s`。
- S01/S02/S05/S06/S07 既有精确／渲染回归不变。解析与最终方法升级为 `luna-boundary-parser/3`、`formula-luna-binding-final/3`，端点提示词仍为 `luna-edge-prompt/2`。详情见 `docs/verification/luna-boundary-quality-fixes.md`。
- 本次是历史阶段事实的确定性回放，不是新真实模型运行，也不是人工切点验收；S03/S04 人工范围仍未新增。`Execution: claimed` 保持不变，不能勾选真实效果或人工验收项。

2026-11-17 有界不确定后授权真实 run 09：

- 用户明确授权本 run 把 S01–S07 的本地抽帧/音频发送到 `GPT-5-6-Luna-Standard`、Volc ASR，以及 COS `chanzhong-1314313902.linshimuye.com` / signed host `chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com`，仅用于 Luna 取图。授权记录见 `real-run/authorized-luna08-20261117-09/authorization.md`；证据中无凭据、签名、请求体、图片或音频字节。
- 新 run `luna08-20261117-09` 使用独立 worktree `spec/luna-08-rerun-2`（基于 `e459d4e`）、隔离 DB `.cache/luna08-runs/luna08-20261117-09` 和同一冻结源片/人工参考。run 04–08 及既有冻结/回放/标注证据未改动；72 个 prior-run 文件在运行前后的 SHA-256、size、mtime 全部相同，见 `prior-evidence-preservation.json`。
- 实际发出 **19** 次 Luna HTTP：**18 次 200、1 次 502**；该 502 对应 S04 head，未重试。按每 stage 一次调用的 surplus 计为 **0** 次重试，并不表示 502 已恢复。**7** 次 Volc ASR 全部 HTTP 200、0 次重试。模型累计 HTTP 时间 345047 ms，整次 run 161710 ms；18 条 usage ledger 合计 360000 micros，输入/输出 token 415014/12490。ASR 状态为 `{"transcribed":5,"no_speech":2}`。
- S02：live 入点复核 raw `0.000s`、无 warning，最终 exact `1.000–6.503s`、render `1.000–6.480s`；最终起点为 `1.000s`，没有 double trim。本次没有重演 run 07 的 raw `0.800s` 分支；该分支继续由 run 08 的零网络确定性回放证明。
- S03：coarse `0.000–8.936667s`，head `complete @ 0.000s`；tail observations 为 `formal` 至 `8.703s` → `uncertain 8.703–8.803s` → `release` 自 `8.803s`，但模型 decision 为 `trim`、`boundary.uncertaintySec` 为 `8.803–8.903s`，与 observations 不一致。有界合成未触发，直接端点 `8.803s` 产生 exact `1.000–7.803s`、render `1.000–7.800s`。若只按 observations 的 uncertain 起点才应为 exact `1.000–7.703s`、render `1.000–7.680s`；该保守结果没有被伪造或回填。
- S04：coarse `0.000–6.803333s`；head 在返回 observations 前收到 HTTP 502，failure `provider_failed`，没有 `setup → uncertain → formal` 可审核事实；tail `complete @ 6.403s` 仍保留。最终 `needs_evidence`、exact/render null、pending “入点复核未完成”，没有用 tail 或 run 07 旧范围拼接。
- 稳定性：S05–S07 的 exact/render 与 run 07、08 完全不变；S01 变为 `1.000–6.800s`，较 run 08 出点 +0.100s；S02 出点为 `6.503s`。S01/S02 旧人工参考的精确端点 MAE 为 run 07 `0.30925` → run 08 `0.12250` → run 09 `0.08425`；仍是两条旧参考、非独立留出，不能外推。
- 12 个 run 09 previews 全部存在、SHA-256 匹配、完整解码、视频流时长在一帧内、首帧坐标 SSIM ≥0.95（范围 `0.997655–0.999470`）。七条原片运行前后/当前哈希、size、mtime 未变；生产 DB 主库前后仍为 `01bdf10d7886a15f1246a15dcd0dd0f68d7ab5b363c0904dc1629d0f012062a1`，当前仍等于运行结束。
- 三段报告已更新：`report.md`、`metrics.md`、`index.html`；run 09 目录含 `before-after-3way.json/.csv`、`run09-diagnostics.json`、`comparison.*`、`readback.json`、`generation-snapshot.json`、`provider-usage.json`、`sanitization.json` 和 12 个 previews。`luna-08-report.test.ts` 通过；headless Chromium 打开 HTML 得到 34/34 video metadata、0 media error。
- 人工缺口没有变化：S03–S07 仍无人工边界签认，S05–S07 仍无人耳听看，新增人工标签仍为 **0**。本票继续保持 `Execution: claimed`，不能勾选真实效果或人工验收项，也不能建议把自动边界作为已验收默认。

2026-11-17 S04-only child retry：

- 初始 run 09 的 38 个 evidence 文件在子尝试前后 SHA-256、size、mtime 全部相同；未另跑完整 7 条。子尝试 `run09-retry1` 使用同一 isolated project/batch/data root，只传 S04 binding。
- S04 的 coarse、tail、ASR 与分类全部复用；只新增 `start_review`。实际调用 **1 次 Luna HTTP 200**、**0 次 ASR**、**0 次 502**；模型时间 24323 ms，子尝试总时长 42158 ms，成本 20000 micros，输入/输出 token 25553/1025，COS 34 次。
- live head observations 为 `setup 0.000–1.000s → formal 1.000–3.000s`，没有 `uncertain` 段；decision `trim`、endpoint `1.000s`、uncertainty `0.900–1.100s`。冗余内缩 guard 保留 raw 值并得到 final exact `1.000–5.403s`、render `1.000–5.400s`。条件预期 `1.900–5.303s / 1.920–5.280s` 不适用。
- 合并 run 09 为 **7/7 complete / state completed**：20 次 Luna HTTP（19×200、1 次初始 502）、7 次 ASR HTTP 200、19 条 usage ledger 合计 380000 micros；两次 attempt 时间合计 203868 ms。14 个 previews 全部存在、hash 匹配、完整解码、视频流时长在一帧内、首帧 SSIM ≥0.95。
- 原片运行前/后/当前未变；生产 DB 主库仍为 `01bdf10d7886a15f1246a15dcd0dd0f68d7ab5b363c0904dc1629d0f012062a1`。S03 的 live 模型差异不变；S01/S05–S07 的逐条范围也不变。
- 报告、metrics、HTML 已切换到 combined 证据：`real-run/authorized-luna08-20261117-09/run09-retry1/combined/`。人工缺口仍为 S03–S07 边界签认与 S05–S07 听看，新增人工标签 0；本票仍 `Execution: claimed`。

2026-11-17 最终正确性修复：

- run 09 S03 的 `trim @ 8.803s` 与 observations 的 `formal→8.703 → uncertain→8.803 → release→8.803+` 冲突。解析现在把该类清晰标签改为 `uncertain`、端点为空；完整编排回放不再生成旧的 `1.000–7.803s`，而是 `needs_evidence`。一致 `decision=uncertain` 的 S03 形状仍保守得到 `8.703s`，最终精确 `1.000–7.703s`／渲染 `1.000–7.680s`。
- 最终方法、端点提示词、解析分别升级为 `formula-luna-binding-final/4`、`luna-edge-prompt/3`、`luna-boundary-parser/4`。`/1`–`/3` Luna 最终事实只保留审计，资料回读和生成均 fail closed；合法人工范围仍可满足生成。
- 有界不确定只在单个复核窗口内成立，且两端都要求密集证据；不确定端点事实和原始观察写入阶段缓存，重试可复用，不再暴露悬空缓存 key。只一端有停拍口令且入点复核缺失／失败／不确定时返回 pending 入点，不再抛错。
- 聚焦回归 `14/14` 通过，包含真实 run 09 S03 raw fact 回放、S01 现有范围、S02 冗余入点 guard、S03/S04 一致不确定合成和生成/资料旧版本拒绝；`npm run typecheck`、定向 ESLint 与生产构建通过。没有发出新的 provider／ASR 请求，没有改写历史原始响应；真实模型重跑仍待授权执行。

2026-11-17 最终 live run 10：

- 用户授权、独立 worktree `spec/luna-08-final` 和隔离 DB 下执行 `luna08-20261117-10`，方法为 `luna-edge-prompt/3` / `luna-boundary-parser/4` / `formula-luna-binding-final/4`。实际 19 次 Luna HTTP 全部 200、0 次 502／重试；7 次 ASR 全部 200；模型响应均为 `GPT-5-6-Luna-Standard`。模型累计 370928 ms，整 run 162820 ms，`380000` micros，输入／输出 token `441013 / 13210`。
- **S02 通过**：raw head `0.000s`，无 head warning，最终 exact `1.000–6.403s`、render `1.000–6.400s`，没有 double trim。尾部有界不确定端点为 `7.403s`。
- **S04 通过自动完成**：head 直接 `keep_edge @ 0.000s`，没有 502，没有 child retry；tail 为 `bounded_uncertainty @ 6.303s`，最终 exact `1.000–5.303s`、render `1.000–5.280s`。条件 `1.900–5.303s` 分支不适用。
- **S03 未满足本次“连贯最终范围”验收**：live decision 明确为 `uncertain`，报告 uncertainty `8.703–8.903s`，observations 为 `formal→8.703 → uncertain 8.703–8.803 → release 8.803+`。解析器 /4 要求报告区间与观察 uncertain 段完全相等，因此没有采用 `8.703s` 保守端点；最终 `needs_evidence`、exact/render 为空。该行为安全 fail closed，没有产出旧的无效范围，但不能写成连贯范围通过。
- **S01 发生 no-range 回退**：live tail `decision=uncertain`，报告 uncertainty `7.700–7.900s`，观察 uncertain 为 `7.703–7.903s`，仅差 0.003s，但同样的精确等号条件拒绝有界合成；最终较 run 09 `1.000–6.800s` 变为 `needs_evidence`，无 exact/render。模型输出确实变化，不能写成稳定。
- **S05–S07 稳定**：exact/render 与 07、08、09 完全一致。
- 10 个 run 10 previews 全部存在、SHA-256 匹配、完整解码、视频流时长在一帧内、首帧坐标 SSIM ≥0.95（`0.997655–0.999470`，最大时长差 `13667 µs`）。七条原片、生产 DB 主库前后未变；04–09 共 167 个证据文件、25443908 字节 before/after 全部相同。
- 证据与报告：`docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-10/`、`report.md`、`metrics.md`、`index.html`。人工边界／听看新增标签仍为 **0**；本票保持 `Execution: claimed`，不宣称人工验收通过。

2026-11-17 报告区间与观察段量化差异修复：

- Run 10 暴露报告 uncertainty 与观察 uncertain 段相差一个抽帧刻度：S03 `8.703–8.903` 对观察 `8.703–8.803`；S01 `7.700–7.900` 对观察 `7.703–7.903`。旧解析要求逐微秒相等，导致真实有界端点被误判缺失。
- 现在报告区间保留用于审计和单窗口约束，合成端点取该窗口内由正确相邻清晰状态包住的观察 uncertain 段边界；两端仍要求 `±0.10s` 内有密集非 contextOnly 证据。直接 `trim/keep_edge` 落入不确定段仍 fail closed。
- Run 10 原始阶段事实回放：S03 tail `8.703s` → `1.000–7.703s` / render `1.000–7.680s`；S01 tail `7.703s` → `1.000–6.703s` / render `1.000–6.680s`。方法升级为 parser `/5`、final `/5`。
- 报告仍是真实阶段事实的确定性重放，不是新 provider 调用或人工签认；本票保持 `Execution: claimed`。

2026-11-17 正式状态边缘兜底：

- Run 11 的 live observations 已清楚给出 formal 段，但模型单点 `timeSec`/`uncertaintySec` 不稳定：S01 tail 为 `formal 6.000–7.700 → release 7.700–9.020`，S03 tail 为 `formal 5.902–8.803 → uncertain 8.803–8.937`，S03 head 为 `setup→0.700 → uncertain→1.500 → formal 1.500–3.000`。
- `decision=uncertain` 时新增 formal 状态边缘兜底：入点取最早 formal 起点（前面若有 uncertain 仍须有 setup），出点取最晚 formal 终点（后面可为 release 或 uncertain）；报告区间与观察段不再强制逐微秒相等。
- 仍要求单个复核窗口、0.10 秒抽帧容差、边缘两端密集非 contextOnly 证据；缺 formal、缺 setup、跨窗口、覆盖整窗、重叠观察或证据不足继续 fail closed。直接 trim/keep_edge 落入不确定段仍不合成。
- 对 run 11 live facts 确定性重放：S01 `1.000–6.700 / 1.000–6.680`，S03 `2.500–7.803 / 2.520–7.800`，S02/S04/S05–S07 保持；parser/final `/6`。聚焦矩阵 `11/11`、typecheck、定向 ESLint 通过。
- 这是 run 11 真实阶段输出的确定性重放，不是新 provider 调用或人工签认；本票保持 `Execution: claimed`。

2026-11-17 最终授权 live run 11（parser/final `/5`）：

- 用户授权、独立 worktree `spec/luna-08-final-5`（基于 `1b595b3`）和隔离 DB `.cache/luna08-runs/luna08-20261117-11` 下执行 `luna08-20261117-11`，方法为 `luna-edge-prompt/3` / `luna-boundary-parser/5` / `formula-luna-binding-final/5`。实际 **19 次 Luna HTTP 全部 200**、**0 次 502/其他**、**0 次重试**；**7 次 Volc ASR 全部 200**，状态 `{"transcribed":5,"no_speech":2}`；模型响应均为 `GPT-5-6-Luna-Standard`。模型累计 HTTP 时间 **380509 ms**，整 run **165868 ms**，usage ledger **380000 micros**（19 条，账本未编码币种），输入／输出 token **441015 / 13799**；COS 517 次、LiteLLM health 20 次。
- **S02 通过**：raw head `0.000s`，无 double trim，最终 exact `1.000–6.403s`、render `1.000–6.400s`；tail observations `formal 5.600–7.403s → uncertain 7.403–7.503s → release 7.503–8.620s`，有界端点 `7.403s`。
- **S04 通过自动完成**：head `keep_edge @ 0.000s`（observations `formal 0.000–0.800s → formal 0.800–3.000s`）；tail `trim` / `bounded_uncertainty @ 5.802s`（`formal 5.102–5.802s → uncertain 5.802–6.003s → release 6.003–6.803s`）；最终 exact `1.000–4.802s`、render `1.000–4.800s`。没有 502、没有 child retry。
- **S03 预期 `/5` 分支未重现，安全 fail closed**：head observations 为 `setup 0.000–0.700s → uncertain 0.700–1.500s → formal 1.500–3.000s`，报告 uncertainty `1.500–1.800s` 不覆盖观察 uncertain 段；tail observations 为 `formal 5.902–8.803s → uncertain 8.803–8.937s`，报告 `8.803–8.903s`，但 uncertain 后没有 release。两端均 `uncertain`，最终 `needs_evidence`、exact/render 为空。任务中的 `8.703s → 1.000–7.703s / 1.000–7.680s` 在本 run raw 事实中不存在，没有回填；若仅有 release 的诊断值为 `8.803s → 1.000–7.803s / 1.000–7.800s`，未应用。
- **S01 预期 `/5` 分支未重现，安全 fail closed**：tail `decision="uncertain"`，报告 uncertainty `7.703–7.803s`；observations 为 `formal 6.000–7.700s → release 7.700–9.020s`，没有 uncertain 观察段。最终 `needs_evidence`、exact/render 为空，没有用报告区间或 `7.700s` 清晰 transition 伪造端点。任务预期 `7.703s → 1.000–6.703s / 1.000–6.680s` 未重现；诊断性 transition 值为 `1.000–6.700s / 1.000–6.680s`，未应用。
- **S05–S07 稳定**：exact/render 与 run 07、08、09、10、11 完全一致。Run 09 S03 的矛盾 `trim` 仍由当前 parser/final 的确定性回放覆盖为 fail closed，没有产出旧的 `1.000–7.803s`。
- 10 个 run 11 previews 全部存在、SHA-256 匹配、完整解码、视频流时长在一帧内、首帧坐标 SSIM ≥0.95；SSIM `0.997655–0.999470`，最大时长差 `3000 µs`。七条原片运行前/后/当前哈希、size、mtime 未变；生产 DB 主库前后与当前均为 `01bdf10d7886a15f1246a15dcd0dd0f68d7ab5b363c0904dc1629d0f012062a1`；runs 04–10 共 **203** 个证据文件、**30478703** 字节 before/after 全部相同。`sanitization.json` `passed=true`、forbidden tokens 0。
- 证据：`docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-11/`（`run.json`、`network-calls.json`、`stage-observations.json`、`readback.json`、`generation-snapshot.json`、`provider-usage.json`、`comparison.json/.csv`、`before-after-5way.json/.csv`、`run11-diagnostics.json`、`prior-evidence-before/after/preservation.json`、`authorization.md`、10 个 previews、`html-smoke.json/.png`）。`report.md`、`metrics.md`、`index.html` 已更新为 07→11。
- 验证：15 个聚焦测试 **15/15 通过**（含 run 09 S03 矛盾 trim fail-closed、S02 冗余入点 guard、S03/S04 有界不确定、生成快照、完整工作流回归和 run 11 报告）；`npm run typecheck` 通过；3 个新增/改写脚本定向 ESLint 为 `0 errors, 0 warnings`；headless Chromium 打开 HTML 得到 **56/56** video metadata、0 media error。
- 人工缺口未变化：S03–S07 边界签认仍为 **0**，S05–S07 人耳听看仍为 **0**，N01–N10 仍空。本 run 没有人工验收；本票保持 `Execution: claimed`，不能勾选真实效果/人工验收项，也不能建议把自动边界作为已验收默认。

2026-11-17 run 11 提交与集成检查：

- 提交 `01ac9ad`（`test(luna): record final /5 run 11 live acceptance`）包含 run 11 证据、`report.md`/`metrics.md`/`index.html` 07→11 更新、`scripts/luna-08-run11-report.ts`、`scripts/luna-08-prior-evidence.ts` 和本票注释。
- `git merge --no-ff spec/luna-material-boundaries` 返回 `Already up to date.`；当前集成 tip 为 `1b595b3`，已是本分支父提交，没有伪造空合并提交。
- 合并后未再改代码；worktree `I:\实拍混剪工作台-PUIKIN\.cache\worktrees\luna-08-final-5` 保留，branch `spec/luna-08-final-5`，工作区 clean。

2026-11-17 人工标签冻结与真实模型对比：

- 用户口头确认“基本OK”，11 条人工标签已冻结：`docs/verification/luna-08-real-material-validation/annotation/human-labels.frozen.json`（sha256 `3d8beaa1…c6cb9f`）与 `human-labels.filled.csv`（sha256 `649717ca…0f0e05`）。草稿来源为 Edge localStorage `085511.log`，入出点、口播判断与文字说明逐条恢复。
- 对比 run 11 真实响应：原始只完成 4/7（S02/S04/S05/S06/S07），S01/S03 fail closed；`/6` 后处理补齐 7/7，但对 6 条有人工范围的样本端点 MAE 为 **0.423s**，仅 S07（0.150s）接近阈值。
- 明确反例：N03（S04）出点早 1.048s，裁掉正常正式运镜；N02（S01）入点早 0.75s、出点早 0.78s；N01（S03）入点晚 0.62s；N09（S07）入点晚 0.24s。详见 `docs/verification/luna-08-real-material-validation/human-vs-model.md`。
- 结论：工程接入通过，真实切点效果未通过，不得把自动边界启用为默认，人工设置仍为必要兜底。本票保持 `Execution: claimed`。
- 促销：无真实视频正例，仅登记话术示例“林氏家居双十一，XX沙发只需这个价！”，`countsAsRealRecall=no`，不计算召回率；Ticket 09 相应验收项仍未满足。
- 待复核：N07 用途候选为“非口播”但人工判断口播=yes；N05 正式状态说明“开头讲了321”与口令候选“三秒走”不一致。两处均保留原值。

2026-11-17 人工更正：

- N07 `onCameraSpeech`：`yes` → `no`（用户确认不是口播）。
- N05 开拍口令：ASR 候选“三秒走” → 用户确认“321走”；词级时间沿用 380–1060ms。
- 冻结标签与 CSV 已重写：json sha256 `ec558cca…d112eb`、csv `ab6fc7a9…85669b`。两处更正不影响 `human-vs-model.md` 的误差表（这两个样本本批没有真实模型输出）。原“待复核”两项已清除。

2026-11-17 N04–N08 针对性真实验证（run `luna08-n04-20261117-01`，隔离库，生产库未写入）：

- 结果 2/5 完成。N06 `2.200–7.803`（人工 `3.880–8.110`，入点早 1.680s）、N07 `1.000–4.902`（人工 `1.960–5.280`，入点早 0.960s）、N08 正确 `needs_manual`、N05 `needs_evidence`、N04 未执行。
- **N04**：画面分析被上游内容审核拒绝（HTTP 451），未进入边界阶段。
- **N05**：12.955s 需 52 张图，超过 50 张保守预算，粗定位 `capacity_exceeded`，口令无机会生效。已知容量边界。
- **N06／N07 口令分支未被验证**：用真实 ASR 词级数据跑 `readBoundaryFilmingCommands` 均为 `valid=true` 但 start/end 为 null。原因：`开`、`来` 不在白名单；逗号把「三二一，开」拆段；`OK` 单独出现按 ADR-0008 有意不采纳；N05 的 ASR 还把「321走」误听成「三秒走」。
- 结论：口令分支未验证，视觉分支偏差 0.96–1.68s，自动边界仍不宜作为默认。报告 `docs/verification/luna-08-n04-n08-validation/report.md`。本票保持 `Execution: claimed`。

2026-11-17 口令放宽后 N05–N07 真实验证（run `luna08-n05-20261117-02`，隔离库）：

- 按用户决定改：口令白名单接受「三二一开」「三二一来」「三秒走」「OK」「卡」，普通「好」「可以」仍不裁切；粗定位图片预算 50 → 60。ADR-0009 同步修订。
- 结果 **3/3 完成，全部走口令分支**：N05 `non_speech_commands` `1.060–12.080`（人工 `1.20–11.44`，入 -0.140 / 出 +0.640）；N06 `non_speech_mixed_commands` `1.090–7.703`（人工 `3.88–8.11`，入 -2.790 / 出 -0.407）；N07 `non_speech_commands` `2.080–5.590`（人工 `1.96–5.28`，入 +0.120 / 出 +0.310）。
- 双端口令（N05、N07）正确跳过粗定位与端点复核，口令端偏移为零；单端口令（N06）仅尾部走视觉内缩。容量 60 后 N05 不再 `capacity_exceeded`。
- **N06 暴露真实歧义**：素材开头有两次「三二一」，ASR 只给第一次，规则取了 1.09s，而人工认为开拍在 3.88s。需要后续按“最后一次开拍口令”择取，或保留人工确认。
- 报告：`docs/verification/luna-08-n04-n08-validation/report-commands.md`。原片与生产库未改变。本票仍 `Execution: claimed`。

2026-11-17 多次开拍口令（不关机重录）修正与 N06 复验（run `luna08-n06-20261117-04`）：

- 用户确认：现场偶尔第一次口令没开成，不关闭重录会再喊一次，因此同一素材可能有两条开拍口令。
- 规则改为取“停拍口令之前最后一次开拍口令”；停拍口令取该次开拍之后的第一条。补充粤语「嚟」（「来」）作为完整开拍变体。
- N06 复验：路由 `non_speech_mixed_commands`，入点由 `1.090s` 修正为 `3.450s`，出点 `7.803s`；对照人工 `3.880–8.110`，入/出误差从 `-2.790 / -0.407` 降到 `-0.430 / -0.307`。
- 回归：policy、decision、automatic-boundary、workflow、boundary-facts、luna-boundary-contract 全部通过；typecheck 与定向 ESLint 通过。
- 报告更新：`docs/verification/luna-08-n04-n08-validation/report-commands.md`；证据 `real-run-retake2/`。原片与生产库未改变。

2026-11-17 验收项复核（只勾有证据的两项）：

- **已勾选「新增代表性状态有独立人工参考和可核查片段」**：N04–N10 共 11 条人工标签已冻结（`annotation/human-labels.frozen.json`，sha256 `ec558cca…d112eb`），全部由用户看片确认，未使用模型建议回填。N04、N08 的人工范围已切成可核查片段：`docs/verification/luna-08-n04-n08-validation/human-clips/N04-human.mp4`（3.25–8.90，5.66s）、`N08-human.mp4`（0–0.46，0.46s），`manifest.json` 记录分辨率与时长。
- **已勾选「无口令口播不额外裁一秒…」**：S05/S06/S07 精确范围分别为 `2.510–6.310`、`2.080–5.120`、`1.640–5.400`，与 ASR 清洗后台词 +0.2s 一致，无额外一秒。逐词核对：S05 被排除的 7 个词全是「三二一开始」「好」「OK」，S06 的 6 个全是「三二一开始」「OK」，S07 无词被排除；正式台词完整。口令端（N05/N07 双端、N06 单端）偏移均为 0，未重复内缩。
- **保持未勾选「重点长开头调整和尾部收机…正常正式画面没有未解释的严重误裁」**：N03（S04）出点 `4.802s` 对人工 `5.850s`，早 `1.048s`，属未解释的严重误裁；N02（S01）、N01（S03）本批仍 `needs_evidence`。该反例尚未修正。
- 本票继续保持 `Execution: claimed`：视觉分支仍有真实反例，不能作为已验收默认。

2026-11-17 N03 出点复核与标签更正：

- 用户看过模型 `4.802s` 片段后确认“这个4.8也可以，能用”，人工出点由 `5.850` 改为 `4.890`，标签已重写（json `a9fe8402…5d7664`、csv `3567fd47…6f6feb`）。
- **原因更正**：模型尾端复核出点是 `5.802s`，相对人工 `4.890s` **晚 0.912s**；固定内缩 1 秒后得到 `4.802s`，误差变为 `-0.088s`。此前记录的"只差 -0.048s"是拿旧标签 `5.850` 算的，已作废。
- 因此这一秒不是在拖后腿，而是在补偿复核出点偏晚的偏差；N03 恰好补得贴近。
- 同批对比（4 条有真实输出且有人工范围）：8 个端点平均绝对误差 `0.220s`；N03 出点、S07 出点、N05 出点在 `0.15s` 内。剩余偏大的是入点（N03 `-0.430`、N10a `+0.360`、N09 `+0.240`），多与开头调整段和 ASR 起点有关。
- `human-vs-model.md` 已同步更正。本票仍 `Execution: claimed`：入点侧仍存在 0.24–0.43 秒的偏差，且 N01/N02 本批 `needs_evidence`。

2026-11-17 关于“首尾各缩 1 秒”的验收结论：

- 4 条有真实输出且有人工范围的样本（N03/N09/N10a/N10b）上：模型复核出点平均绝对误差 **0.438s**，方向不一致（N03 晚 0.912s、N10b 早 0.470s）；固定内缩 1 秒后为 **0.127s**。入点同法为 **0.312s**。
- 结论：这一秒在补偿复核端点的系统性偏差，不是多余裁剪。用户确认保留该规则。
- 局限：样本仅 4 条、8 个端点，不能外推为普遍精度；N01/N02 本批仍 `needs_evidence`。ADR-0009 已记录该结论。
