# 标注文件格式

本目录只放**格式定义**与**门槛预设值**；真正的标注在
`outputs/verification/01-offline-benchmark/annotations/`（被 gitignore，不进版本库）。

## 文件与流转

```
experiments/offline-benchmark/annotations/
  schema.md           ← 本文件（提交）
  thresholds.json     ← 门槛预设值 + 冻结状态（提交）

outputs/verification/01-offline-benchmark/annotations/
  draft.json          ← 自动生成的草稿（source="draft"、needsHumanReview=true）
  draft.human.json     ←（可选）剪辑师另存的副本
  frozen.json         ← 只能由 freeze.mjs --confirm-human 写出，评分只认它
```

流转：

1. `run-benchmark.mjs --provisional` 用在线 ASR + 工单表列计划台词生成 `draft.json`。
2. 剪辑师**听实际原声**、**看片定逐端有效片段**，把所有 `source` 改成 `"human"`、
   `needsHumanReview` 改成 `false`，并填齐下面「必填项」。
3. 剪辑师确认 `thresholds.json` 的每一项：`status` 改 `"frozen"`，`value` 填数值，
   顶层 `status` 也改成 `"frozen"`。
4. 执行 `node experiments/offline-benchmark/freeze.mjs --confirm-human --reviewer "<姓名>"`。
   任一项没填完就**拒绝冻结**。
5. `node experiments/offline-benchmark/run-benchmark.mjs` 用 `frozen.json` 评分。

> 没有 `frozen.json` 时评分脚本**默认拒绝运行**，只有显式 `--provisional` 才降级出报告，
> 且报告首行印「草案标注，非人工冻结，结论不可用于上线判定」。

## 逐样本字段

`version` 固定为 `offline-benchmark-annotations/1`。顶层还需要
`source: "human"`、`needsHumanReview: false`、`frozenAt`、`reviewer`。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `source` | `"human"` | 必须是 `human`；`"draft"` 会被拒绝冻结 |
| `needsHumanReview` | `false` | 必须显式为 `false` |
| `referenceBasis` | `"human_transcription"` \| `"planned_line"` \| `"online_asr"` | 参考文本的来源。草稿用后两者，冻结时必须是 `human_transcription` |
| `referenceTranscript` | `string` | **实际原声听写**。C 组必填；不是计划台词 |
| `transcriptStatus` | `formal_speech` \| `no_formal_speech` \| `undetermined` | C 组必须是 `formal_speech` |
| `sentenceStartUs` | `int \| null` | C 组必填：**整句正式开口**的时刻（微秒） |
| `sentenceEndUs` | `int \| null` | C 组必填：**整句说完**的时刻（微秒），必须晚于 `sentenceStartUs` |
| `startCommand` | `{text,startUs,endUs} \| null` | 开拍口令。`startUs/endUs` 是口令本身的起止 |
| `endCommand` | `{text,startUs,endUs} \| null` | 停拍口令 |
| `startCommandStatus` | `present` \| `absent` \| `undetermined` | `present` 必须带时间；`absent` 不能带时间 |
| `endCommandStatus` | 同上 | |
| `effectiveRange` | `{inUs,outUs,undetermined,reason}` | **逐端人工有效片段**。出点排他 |
| `notes` | `string` | 看不准的地方写在这里 |

### `effectiveRange`

- 可交付时：`{ "inUs": 1200000, "outUs": 5400000, "undetermined": false, "reason": "" }`，
  要求 `outUs > inUs`。
- 看不准 / 没有可用连续片段时：`{ "inUs": null, "outUs": null, "undetermined": true, "reason": "..." }`，
  **必须写清原因**。这类样本在报告里单列计数，不混进误差分布。

### 时间与数字约定

- 时间一律**整数微秒**，从素材 0 点起算，与生产 `VideoEffectiveBoundary` 同口径。
- 出点**排他**（`outUs` 那一帧不属于有效片段）。
- 归一口径（字错率、专词、数字）由 `lib/normalize.mjs` 统一实现，直接复用生产
  `speechContent`：NFKC 全半角统一、去表情、去句读与空白、字母小写，
  数字之间的小数点/正负号/百分号保留含义。
- 专词表见 `lib/samples.mjs` 的 `DOMAIN_TERMS`；数字差错按「数字片段出现顺序」做 LCS 比较。

## `thresholds.json`

```json
{
  "version": "offline-benchmark-thresholds/1",
  "status": "pending",
  "items": [
    {
      "id": "asr_cer_offline_max",
      "label": "离线识别正式口播字错率（各离线引擎取最差）",
      "metric": "asr.cer.offlineMax",
      "comparator": "lte",
      "unit": "ratio",
      "preset": 0.15,
      "value": null,
      "status": "pending",
      "requiresOnlineComparison": false,
      "requiresAiBaseline": false,
      "note": "..."
    }
  ]
}
```

- `preset` 是我在看模型输出**之前**写下的提案值。
- `value` 是剪辑师确认后的**冻结值**；`status` 必须是 `frozen` 才会给出「通过 / 未通过」。
- 未冻结一律判**待定**；报告会同时给「参考判定（按预设值，非上线依据）」。
- `requiresOnlineComparison` / `requiresAiBaseline` 为真的相对门槛，在对应基线缺测时判**证据不足**，
  并阻塞「解锁工单 07」。
- 判定规则（机械，无人工干预）：

  | 顺序 | 条件 | 判定 |
  | --- | --- | --- |
  | 1 | `status !== "frozen"` | 待定 |
  | 2 | 要求在线对照但在线缺测 | 证据不足 |
  | 3 | 要求 AI 基线但基线缺测 | 证据不足 |
  | 4 | 实测值缺失 | 证据不足 |
  | 5 | `comparator(实测, value)` 成立 | 通过 |
  | 6 | 否则 | 未通过 |
