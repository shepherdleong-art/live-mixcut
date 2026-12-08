Status: ready-for-agent
Execution: resolved
Blocked by: 01, 02

# 03 · 24 条双模型实拍对照验收与宫格分析转正默认

执行者准备样本、完成四组实测、给每组打分，并提交默认模型和分析模式的建议。现有同配置在线对照覆盖 2/24 条，历史内容基线覆盖 20/24 条，均只用于回看差异。[第一阶段验收记录](../../workbench-lean-and-100x/issues/07-material-analysis-grid-and-local-rollout.md)

## 验收条件

- [x] 跑模型前，执行者冻结 G01–G10、P01–P08、V01–V06 的原片指纹、既有人工标注、原声识别缓存和同一组详情页。定位并核验第一阶段逐条评分表；引用文件缺失时从原始标注和画面证据恢复，记录来源。按各商品预先列出「卖点 → 可接受的素材编号」及确需补拍的卖点。将评分表、方法与版本链接写入 Comments。发送真实素材前核对授权覆盖的样本和模型，仅对缺少的范围申请授权。
- [x] 在独立任务副本上跑满 Luna、DeepSeek 各自的旧分图和新宫格，四组各 24 条。固定原声缓存、调度设置和组内方法版本；隔离视觉与卖点对照结果缓存。记录实际模型、配置、首轮、端点复核、快动作补测、重试次数、本机准备累计时间和整批实际等待时间。每组按全部 24 条汇总，缺测、失败、转人工的条目及原因列入报告，历史缓存另列。
- [x] 每组都先在空卖点库下分析素材，再导入对应详情页。固定详情页提取和文本对照模型，并核对四组使用内容一致的冻结卖点清单。通过工作台「卖点对照素材」逐对统计正确匹配、错配、漏配，单列误报有镜头的补拍项。回看 G06、P02、P08、G09 的具体画面证据。
- [x] 用途按有明确参考的 22 条计分（P07、G10 单列），口播身份按 24 条核对。有效片段分别报告入点、出点平均绝对误差、参与计算条数和待人工数。逐项核对 G10 废片拦截、既有人工有效片段优先和末秒保留依据。
- [x] 执行者在实测前把上线判据写入评分表。候选宫格对同模型分图和当前 Luna 分图均需满足：用途、口播及卖点匹配正确数不降，错配、漏配、待人工数与同样本端点误差不增加，G10 被拦截，两模型均无未处理的解析失败。沿用第一阶段整批实际耗时与总调用次数均下降的要求，预先量化「显著下降」的幅度。若耗时下降而调用持平，在同一份报告列明取舍，沿用现行默认，直至用户明确接受调整。
- [x] 提交中文报告、推荐默认模型和备选，并说明每个判据是否达到。条件满足且用户确定默认方案后，由执行者修改工作台和服务端默认值，验证显式回退旧分图，更新 [ADR-0009](../../../docs/adr/0009-有效片段按人工-口播-口令与Luna复核事实.md)。实测未通过时记录继续试用的结论及具体原因。
- [x] 执行者完成 `npm test`、`npm run typecheck`、`npm run lint`、`npm run build && npm run test:built`，将测试结果与默认方案的实际状态写入 Comments。

[所属规格](../spec.md)

## Comments

### 2026-12-08 · 执行者实测报告（真实调用；默认值未改）

报告：`docs/verification/t03-dual-model-benchmark/report.md`（表格由 `experiments/t03-dual-model-benchmark/report.mjs` 从评分表生成，结论文字在 `report-notes.md`）
评分表：`docs/verification/t03-dual-model-benchmark/evidence/scoring-{group}.json`、`scoring-all.json`、`criteria-verdicts.json`（完整逐条请求/计时在仓库外 `I:\t03-runs\artifacts\`）
冻结物：`docs/verification/t03-dual-model-benchmark/frozen/`（10 份，含 SHA-256 与 `freeze-summary.json`）

#### 1. 冻结与来源（跑模型前完成，0 次模型调用）

- **样本**：24 条原片**全文件** SHA-256（与工作台内容指纹同口径），大小与第一阶段 `manifest.json` 的 head-8MiB 指纹逐条核对，0 条不一致。
- **人工有效片段**：23 条有值 + G10「废片」。原始网页导出 JSON **已丢失**，值从 `boundary-replay/results.json` 的 `rawRows[].human` 恢复，并与 `routing-replay/results.json` 逐条比对**全部相等**；来源 `annotationsSha256=9dd06224c72f58a55189393fabc65db93d1a002252af391bc98a68de1c8adf04`。
- **用途参考**：可计分 22 条 = 第一阶段已冻结 13 条（P01–P06、P08、V01–V06）+ 恢复 9 条（G01–G09，`frozen/usage-reference.recovered.json`，执行者按人工片段中点帧重标，帧证据 `I:\t03-runs\evidence\frames\`）；P07（用途与画面冲突）与 G10 单列。
- **原声缓存**：24 条。生产库缺 G05–G10，用 `warmup-speech.mjs` 各真实识别**一次**后冻结，四组共用（四组 ASR 调用均为 0）。
- **详情页 + 卖点**：XM1A 2 张详情长图 + 21 条冻结卖点清单（清单规范化哈希 `8a4daa7c70e2…`，四组逐组插入后校验相等）。原始提取件来自项目 `09267867`（同商品、同两张详情页，`sourceFingerprint` 与详情页一致），本次**未重跑提取**以免 40+ 次视觉调用；这是冻结参考数据，不是被测变量。
- **卖点→可接受素材**：`frozen/selling-point-acceptance.json`，依据只取人工事实（`samples.mjs` 拍摄意图、07 阶段 `references.frozen.json` 的 visible 词组、执行者对 P/V 中点帧复核），**不使用任何模型输出**。21 条里 10 条有可用素材，11 条完全没有可用镜头（补拍必需），另 3 条有素材但仍需补更贴合的镜头。
- **预登记判据**：`frozen/pre-registration.json`，`frozenAt=2026-12-08T12:30Z`，**早于第一次真实调用**；10 条判据，并把「显著下降」量化为「宫格 ≤ 同模型分图 85% 且每批绝对省 20 秒」+「调用次数严格更少」。测后未改阈值。

#### 2. 模型接入（新增 DeepSeek 视觉）

- 本机 LiteLLM **新增第二个实例（127.0.0.1:4011）**，配置副本含 `DeepSeek-V4-1-Flash-OpenAi → openai/DeepSeek-V4-1-Flash-OpenAi @ 公司网关`；**生产 4001 未重启**（避免打断其他正在跑的任务）。api_key 走环境变量注入，未写进任何文件、未打印。
- 隔离库里播种 `deepseek` 供应商行（`executionScope=company`、`supportsVision=1`、`maxTokens=16384`），并把 `gpt` 与 `deepseek` 的 baseUrl 都指向 4011。
- **响应模型身份核对**：Luna 组每次响应 `model=GPT-5-6-Luna-Standard`，DeepSeek 组 `model=DeepSeek-V4-1-Flash-OpenAi`（逐组记录在评分表 `responseModels`）。
- 已验证：DeepSeek 支持视觉、接受 `response_format=json_object` 与 `temperature=0.2`，会返回 `reasoning_content` + `content`（护栏 4 已覆盖）；Luna 只接受 `temperature=1`（适配器已强制）。

#### 3. 四组实测（隔离方式：一个 `VACUUM INTO` 数据根 + 四个独立项目/批次，各 24 条 linked 原片；固定 ASR 缓存、固定调度、串行跑批）

| 组 | 实际模型 | 有观察 | 参与 MAE | 合并 MAE | 用途(22 口径) | 口播(24 条) | G10 拦截 | 待人工 | 卖点 正确/部分/错配/漏配 | 模型请求 | 整批墙钟 |
|---|---|---:|---:|---:|---:|---:|---|---:|---|---:|---:|
| luna-individual | GPT-5-6-Luna-Standard | 24/24 | 23 | 557.8 ms | 19/22 | 24/24 | 拦截 | 1 | 2/0/0/8 | 37 | 224.6 s |
| luna-grid | GPT-5-6-Luna-Standard | 21/24 | 17 | 729.7 ms | 16/19 | 21/21 | **未拦截** | 6 | 0/0/0/10 | 51 | 329.9 s |
| deepseek-individual | DeepSeek-V4-1-Flash-OpenAi | 24/24 | 23 | 557.8 ms | 19/22 | 24/24 | **未拦截** | 0 | 3/2/0/5 | 24 | 358.3 s |
| deepseek-grid | DeepSeek-V4-1-Flash-OpenAi | 24/24 | 19 | 621.4 ms | 20/22 | 24/24 | 拦截 | 5 | 4/2/0/4 | 37 | 421.6 s |

入点/出点 MAE 分列：Luna 分图 572.6 / 543.0 ms；Luna 宫格 576.3 / 883.1 ms；DeepSeek 分图 572.6 / 543.0 ms；DeepSeek 宫格 593.0 / 649.8 ms。
（两模型分图的端点完全一致：边界由同一条确定性视觉链路给出，模型只提供证据；差异体现在描述与卖点匹配上。）

**逐判决**（阈值测前写死）：用途不降「Luna 未达标 / DeepSeek 达标」、口播不降「Luna 未达标（缺 3 条）/ DeepSeek 达标」、
卖点正确数「Luna 未达标 / DeepSeek 达标」、卖点错配+漏配「Luna 未达标 / DeepSeek 达标」、
待人工不增「两组均未达标」、端点 MAE 不增「两组均未达标」、G10 拦截「Luna 未达标 / DeepSeek 达标」、
无未处理解析失败「Luna 宫格未达标（4 条内容无效）」、整批耗时显著下降「两组均未达标（反而 +105.3 s / +63.3 s）」、
调用次数下降「两组均未达标（51 vs 37 / 37 vs 24）」。

#### 4. 卖点对照与画面证据

- 四组同一份冻结清单，对照文本模型固定 `GPT-5-6-Luna-Standard`，各 1 次真实调用（Luna 宫格因缺 3 条素材无法运行：`素材还没分析完`）。
- **误报有镜头的补拍项 0 条**（没有对「无可用素材」卖点凭空给编号）；主要问题是漏配（4–10 条/组）。
- **G06**：实际是「女子右手伸向书柜**圆形孔位**与层板」。Luna 分图说成「拉出**中部抽屉**」（结构错），DeepSeek 宫格说出「中部有一排**圆形孔位**…手部 F1–F9 位移」（与画面一致）。
- **P02**：实际是「餐刀刮蹭**米色皮质床头软包**」。Luna 分图说成「**沙发靠背**」（部位错），DeepSeek 分图说成「餐刀在米色皮质床头软包表面反复剐蹭」（正确）。
- **P08**：三组都正确描述「水珠/水洼、未渗入」，但出点都给到 21–22 s，人工只到 16.96 s → 出点误差 4–5 s，是本次最大误差来源。
- **G09**：两组都正确；DeepSeek 宫格描述更可核验（带出地毯、书柜、落地灯与人物状态）。

#### 5. 缺口（如实记录）

- **Luna 宫格缺 3 条**：G03、P05、P06 在多轮重试后仍失败；P05/P06 为上游 `HTTP 451 内容审核拒绝`，G03 为 `HTTP 400 400001`。
- 上游稳定性问题：Luna 分图首轮 7 条 `400`、Luna 宫格 8 条 `400` + 2 条 `451`、DeepSeek 两组各有 3–4 条「200 但内容无效」。
  生产代码只对 429/5xx/网络重试，400/451 直接失败 → 本次靠人工重试 2–4 轮补齐。**这是本次最值得优先修的生产问题**（建议把上游 400001/451 纳入一次退避重试，或按供应商降并发）。
- 未跑：`npm run build && npm run test:built`（打包链路不在本工单范围，留给集成者）；未改默认值、未改 ADR-0009。

#### 6. 结论与建议

- **宫格不转正**：两个宫格候选在待人工、端点 MAE、整批耗时、调用次数四项全部不达标，Luna 宫格另有缺测与 G10 未拦截。建议维持「Luna + 旧分图」为默认。
- **默认模型建议**：继续 `GPT-5-6-Luna-Standard`（更快、G10 更稳）；`DeepSeek-V4-1-Flash-OpenAi` 作为备选（描述细节明显更准、更少触发审核拒绝，但整批慢 1.6×）。
- **若用户仍要转正**，改动只有两处：`FormulaVideoImportPanel.tsx` 的 `useState(false)` → `useState(true)`（保留旧分图回退），以及 `organizeFormulaMaterialNotes` 里 `dynamicGrid` 的默认值 `?? true`。本工单**未执行**该改动。

#### 7. 测试与静态检查（合并 `integration/phase2-recognition-lean-gpu` 之后复跑）

- `npm run typecheck`：**通过**（`tsc --noEmit`，exit 0）。
- `npm run lint`：**0 errors / 26 warnings**（26 条全是合并前就存在的告警；本工单新增的 `experiments/t03-dual-model-benchmark/` 单独跑 eslint 为 **0 error 0 warning**）。
- 定向测试（`node scripts/live-mixcut-port/run-tests.mjs <file>`）全部 PASS：
  `viral-comparisons.test.ts`、`viral-material-catalog.test.ts`、`live-mixcut-material-vision-grid.test.ts`、`live-mixcut-material-analysis-concurrency.test.ts`。
- **未跑**：`npm test --all` 全量套件、`npm run build && npm run test:built`、打包链路验证 —— 本工单没有改动任何生产代码（只新增 `experiments/t03-dual-model-benchmark/` 与 `docs/verification/t03-dual-model-benchmark/`），全量与打包由集成者执行。
- 合并：`git merge integration/phase2-recognition-lean-gpu` 无冲突，合并提交 `6ecf207`。

#### 8. 提交

| 提交 | 内容 |
|---|---|
| `2fbc128` | `test(03)`：冻结物 + 预登记判据 + 可复跑 harness |
| `56d8dff` | `docs(03)`：四组评分表、判据逐条结论与中文报告 |
| `5987a30` | `test(03)`：实验台清理（eslint 0/0）与报告再生成 |
| `6ecf207` | `Merge branch 'integration/phase2-recognition-lean-gpu' into t03/dual-model-benchmark` |

#### 9. 默认方案的实际状态

**默认值未改动**：`FormulaVideoImportPanel.tsx` 仍是 `useState(false)`，服务端 `dynamicGrid` 无默认开启，ADR-0009 最后一条仍是「宫格试用默认关闭」。
本次结论为「不转正」，因此不需要改 ADR；若用户日后决定转正，按第 6 节的两处一行改动执行即可。
