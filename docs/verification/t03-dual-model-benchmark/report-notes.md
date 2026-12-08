## 六、结论与推荐（执行者意见，转正需用户拍板）

### 6.1 一句话结论

**宫格分析本次不达标，不建议转正默认**：两个宫格候选组在「待人工条数」「端点 MAE」「整批耗时」「总调用次数」四项上都不比同模型分图更好，
Luna 宫格还额外丢了 3 条素材、G10 废片没拦住、卖点匹配也退步。**建议默认仍保持 `GPT-5-6-Luna-Standard` + 旧分图**，
DeepSeek 作为备选模型（识别细节更准、更少触发上游审核拒绝，但更慢）。

### 6.2 逐条判据

| 判据 | 结论 | 依据 |
|---|---|---|
| 用途不降 | **未达到**（Luna 宫格 16/19 vs 分图 19/22；DeepSeek 宫格 20/22 vs 19/22 达标） | 用途按 22 条可计分样本（G10/P07 单列）；Luna 宫格 3 条缺测被排除在分母外，已是「对宫格最有利」的算法 |
| 口播不降 | **未达到**（Luna 宫格 21/21 但少 3 条；DeepSeek 宫格 24/24 达标） | 口播身份按 24 条；Luna 宫格缺测的 P02/P05/P06 恰好都是「无口播」 |
| 卖点正确数不降 | **未达到**（Luna 宫格 0 vs 分图 2；DeepSeek 宫格 4 vs 3 达标） | 逐组用同一份 21 条冻结卖点清单 + 同一文本模型（Luna）对照 |
| 卖点错配+漏配不增 | **未达到**（Luna 宫格 10 vs 8；DeepSeek 宫格 4 vs 5 达标） | 见第四节明细 |
| 待人工不增 | **未达到**（Luna 宫格 6 vs 1；DeepSeek 宫格 5 vs 0） | 待人工 = 无自动范围 或 边界未完成 |
| 端点 MAE 不增 | **未达到**（Luna 宫格 +171.9 ms；DeepSeek 宫格 +63.6 ms） | 合并 MAE：分图 557.8 ms；Luna 宫格 729.7 ms；DeepSeek 宫格 621.4 ms |
| G10 被拦截 | **Luna 未达到，DeepSeek 达标** | Luna 宫格把 G10 出成 2.60–18.68 s 的连续范围（含中间废片）；DeepSeek 分图出成 1.0–17.68 s；Luna 分图与 DeepSeek 宫格转人工（incomplete） |
| 两模型均无未处理解析失败 | **未达到** | Luna 宫格 4 条「画面分析未返回有效内容说明」；两模型共有 7 条上游 400/451 |
| 整批耗时显著下降（≤85% 且省 20 s） | **未达到** | Luna：224.6 s → 329.9 s（**+105.3 s**）；DeepSeek：358.3 s → 421.6 s（**+63.3 s**）。方向与第一阶段「宫格更快」相反 |
| 总调用次数严格下降 | **未达到** | Luna 37 → 51 次；DeepSeek 24 → 37 次（宫格会追加端点复核/快动作补测） |

判据表由 `score.mjs` 逐条计算、`report.mjs` 渲染；阈值在 `frozen/pre-registration.json`，**测前写死、测后未改**。

### 6.3 宫格为什么没变快

第一阶段宫格的收益主要来自「首轮图片数 −96.8%、图片字节 −79.7%」，那是**请求准备阶段**的收益。
本次实测暴露出两件被高估的事：

1. **宫格会追加复核请求**：宫格把「端点不明确」暴露得更充分，于是触发 4 次端点复核/快动作补测（Luna 宫格 followUp 8 次请求、DeepSeek 宫格 4 次），
   把首轮省下的时间又吃回去，调用次数反而增加；
2. **高风险素材的审核拒绝**：Luna 宫格有 2 条被上游 `HTTP 451 内容审核拒绝`（P05/P06 卧室人物镜头），另 8 条 `HTTP 400 400001`。
   宫格把整段画面压成一张大图，人物占比更大，比逐帧分图更容易触发审核。

### 6.4 模型对比（同为分图的老路径）

| 维度 | Luna 分图 | DeepSeek 分图 | 结论 |
|---|---|---|---|
| 用途命中 | 19/22 | 19/22 | 持平 |
| 口播身份 | 24/24 | 24/24 | 持平 |
| 端点合并 MAE | 557.8 ms | 557.8 ms | 持平（两模型的边界都由同一条确定性视觉链路得出，模型只提供证据） |
| 卖点正确 | 2 | 3（另有 2 条部分正确） | DeepSeek 略好 |
| G10 拦截 | 拦截（转人工） | **未拦截**（1.0–17.68 s） | Luna 好 |
| 整批耗时 | **224.6 s** | 358.3 s | Luna 快 1.6× |
| 失败条数（首轮） | 7 条需重试（400） | 4 条（200 但内容无效） | DeepSeek 更稳 |
| 细节描述质量 | 会把圆孔翻板叫「抽屉」、把软包床头叫「沙发靠背」 | 能说出「圆孔孔位」「米色皮质床头软包」「手部 F1–F9 位移」 | **DeepSeek 明显更准** |

**推荐**：默认模型继续用 `GPT-5-6-Luna-Standard`（更快、G10 更稳），把 `DeepSeek-V4-1-Flash-OpenAi` 作为「需要更高细节保真」时的备选；
默认分析模式保持**旧分图**，宫格继续以试用开关形式保留。

### 6.5 转正要改哪里（本次**没有改**，等用户拍板）

确认要转正时，改动只有两处（一行级）：

1. `components/live-mixcut/formula/FormulaVideoImportPanel.tsx`：`const [dynamicGrid, setDynamicGrid] = useState(false)` → `useState(true)`，并保留「旧分图」显式回退选项；
2. `lib/live-mixcut/formula/material-notes.ts` 的 `organizeFormulaMaterialNotes`：把 `input.dynamicGrid` 的默认值从「假值」改成 `?? true`（服务端默认同口径）。

ADR-0009 最后一条（2026-12-08「宫格试用保持默认关闭」）**本次未修改**：按工单 :16，只有在条件满足且用户确定默认方案后才由执行者更新。
本报告的建议是**维持默认关闭**，因此 ADR 不需要改，只在工单 Comments 记录本次实测结论。

## 七、卖点对照与补拍

- 四组都使用**同一份**冻结清单（21 条，规范化哈希 `8a4daa7c70e2…`），逐组插入后校验相等；
  详情页 2 张 XM1A 长图按生产导入函数复制进各组项目，指纹与冻结一致。
- 对照用的文本模型固定 `GPT-5-6-Luna-Standard`（`resolveTextJsonModel('gpt')`）。
- 预登记里「有可用素材」的卖点 10 条，「必须补拍」的 11 条。模型给出的匹配全部落在可接受集内的只有 DeepSeek 宫格（4 条）。
- **误报有镜头的补拍项：0 条**（四组都没有对「无可用素材」的卖点凭空给出编号）。
  这说明模型在「没有对应镜头」时倾向于给空，而不是硬凑；真正的风险在「漏配」（把可用的镜头漏掉，共 4–10 条/组）。

补拍清单（按卖点）：A 类皮革检测报告、64.6cm 床头对比测量、置物平台与两侧挡板、13mm/14cm 床帮床腿五金特写、
四款排骨架（松木/榉木/无结松木）、榫卯穿插榫、13mm 间隙与加宽木条、3D 网布静音、龙骨与 8 脚、整床 2000 斤承重测试、10 年质保卡。

### 7.1 G06 / P02 / P08 / G09 画面证据回看

| 样本 | 实际画面（执行者回看帧） | 模型描述对照 | 判断 |
|---|---|---|---|
| G06 | 女子跪坐在黑白格地毯上，右手伸向书柜中部**圆形孔位**与层板（`frames/G06-4.6s.jpg`） | Luna 分图：「拉出**中部抽屉**并取放瓶罐」→ 结构认错；DeepSeek 宫格：「中部有一排**圆形孔位**…右手从 F1 起反复伸向不同层搁板」→ 与画面一致 | DeepSeek 宫格更准，正是规格里点名要修的「圆孔翻板被认成抽屉」 |
| P02 | 手持**餐刀**在米色皮质软包上反复刮蹭，表面无划痕（`frames/P02-3.6s.jpg`） | Luna 分图：「特写展示**沙发靠背**，手持刀具反复剐蹭」→ 材质/部位错；DeepSeek 分图：「餐刀在**米色皮质床头软包**表面反复剐蹭」→ 正确 | DeepSeek 分图更准 |
| P08 | 22 s 长镜头：水珠落在木面上并沿木纹滚动（`frames/P08-12.3s.jpg`） | 三组都能描述「水珠/水洼、未渗入」；但出点全部给到 21–22 s，人工只到 16.96 s → 出点误差 4–5 s，是本次最大误差来源 | 描述对、边界差；这类「镜头后段仍在展示但剪辑不要」的收尾仍需人工 |
| G09 | 女子坐在黑色皮沙发上看书，背景书柜与落地灯（`frames/G09-3.8s.jpg`） | Luna 分图：「安静阅读，缓慢展示整体空间」；DeepSeek 宫格：「倚靠…捧着平板/书本低头阅读…先后带出地毯、书柜、落地灯」 | 两者都对；DeepSeek 描述更可核验 |

## 八、缺口与失败（如实记录）

1. **Luna 宫格缺 3 条**：G03、P05、P06 在多次尝试（首轮 + 3 轮重试）后仍失败。
   其中 P05、P06 是「卧室人物/软包特写」类镜头，上游返回 `HTTP 451 内容审核拒绝`；G03 是 `HTTP 400（400001）`。
   因此该组的卖点对照无法运行（`素材还没分析完：还有 3 段缺少画面分析`），用途分母只有 19 条、口播分母 21 条。
2. **上游 400 的稳定性问题**：分图模式首轮 7 条 400（Luna），DeepSeek 分图 4 条 200-但内容无效。
   生产代码只对 429 与 5xx/网络错误重试，400 直接失败；本次靠人工重试 2–4 轮才补齐，**这是本次最值得修的生产问题**
   （建议：把上游 `400001`/`451` 纳入一次带退避的重试，或按供应商降并发）。
3. **V01 在前 3 轮都失败**，第 4 次单条串行才成功；说明并发是诱因之一。
4. 本报告不含 `npm run build && npm run test:built` 之外的集成验证；全量套件与打包由集成者执行。

## 九、授权与密钥纪律

- 外发内容：24 条样本的**抽帧图/宫格图/末秒密集图**（经腾讯云 COS 预签名 URL）与**文本提示**；卖点提取/对照只发文本；
  在线 ASR 只处理了 G05–G10 六条音频（其余 18 条用生产缓存），**没有重跑整批音频**。
- 模型：只用了 `GPT-5-6-Luna-Standard` 与 `DeepSeek-V4-1-Flash-OpenAi` 两个公司网关模型。
- 密钥：只从 `I:\LiveMixcutData\.env.local` 与 `config.yaml` 只读加载；本报告与全部产物只记录「已配置」布尔值，未出现任何密钥/签名。
- 生产库：只以只读连接 `VACUUM INTO` 快照到 `I:\t03-runs\root`，**未写入生产库**；生产 LiteLLM（4001）未重启，
  DeepSeek 路由加在**第二个实例 4011** 上（配置副本 `I:\t03-runs\litellm\config.yaml`，api_key 走环境变量注入）。

## 十、复跑

```powershell
node --import ./experiments/offline-benchmark/lib/alias-hook.mjs experiments/t03-dual-model-benchmark/freeze.mjs
node --import ./experiments/offline-benchmark/lib/alias-hook.mjs experiments/t03-dual-model-benchmark/prepare.mjs
node --import ./experiments/offline-benchmark/lib/alias-hook.mjs experiments/t03-dual-model-benchmark/warmup-speech.mjs
node experiments/t03-dual-model-benchmark/run.mjs
node --import ./experiments/offline-benchmark/lib/alias-hook.mjs experiments/t03-dual-model-benchmark/compare.mjs
node experiments/t03-dual-model-benchmark/score.mjs
node experiments/t03-dual-model-benchmark/report.mjs
```

原始证据（仓库外，`I:\t03-runs\artifacts\`）：
`raw/<group>.json`（逐条请求/计时/落库结果）、`raw/comparison-<group>.json`（卖点对照）、`scoring-<group>.json`（评分表）、
`scoring-all.json`（四组合并 + 判据）、`criteria-verdicts.json`；画面证据在 `I:\t03-runs\evidence\`。
