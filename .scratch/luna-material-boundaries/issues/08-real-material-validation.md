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
- [ ] 新推理独立留存，原数据和人工标注哈希未变化；新结果不要求与旧模型随机输出逐字相同。
- [ ] 新增代表性状态有独立人工参考和可核查片段，没有拿模型建议回填人工答案。
- [ ] 重点长开头调整和尾部收机在人工可接受范围内被排除，正常正式画面没有未解释的严重误裁；逐条记录通过或失败。
- [ ] 无口令口播不额外裁一秒；听看核对没有自动切掉正式台词。单端／双端口令端未重复内缩。
- [ ] 全部对照片段通过完整解码与时长检查，预览范围对应原片坐标；原片、生产数据库和已有人工记录未改变。
- [x] 报告明确只有两条旧人工参考、规则非独立留出测试、10 fps 观察粒度与新增样本数量；不宣称普遍 0.07 秒精度。
- [ ] 所有严重残留／误裁反例已有修正与复验，或明确列为未达标；样本／人工参考不足时本票保持未完成。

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
