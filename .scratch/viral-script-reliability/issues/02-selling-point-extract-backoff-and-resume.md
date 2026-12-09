Status: ready-for-agent
Execution: resolved
Blocked by: 01

# 02 · 详情页提取自适应退避、批次断点续传与面板按钮

执行者负责加固详情页看图提取与证据复看：把固定 4 路并发 + 0 毫秒原地重试升级为自适应降并发与带抖动退避；实现单张长图的切片批次级断点持久化与无损回读；在后端与面板补齐「继续提取」和「重新提取卖点」的显式意图与按钮联动。

[所属规格](../spec.md) · [任务总览](../README.md)

## 实施范围

1. **看图提取与证据复看的自适应降并发与退避**（`lib/live-mixcut/viral/extract-model.ts`、`lib/live-mixcut/viral/selling-points.ts`）
   - 切片看图提取（`extract`）与高风险卖点证据复看（`recheck`）取消 0 毫秒原地连续重试。
   - 引入自适应并发控制与带抖动退避（可复用或对齐 `lib/live-mixcut/formula/analysis-concurrency.ts` 的模式，初始并发不超过 `VIRAL_EXTRACT_CONCURRENCY` 即 4，支持测试注入零延迟与确定性抖动）：
     - **限流 / 超时 / 公司网关瞬时 `400001`**：立刻减半并发（最低 1 路），按退避阶梯带抖动等待后重试（如 3～4 次退避）；连续成功若干次后逐步恢复并发。
     - **5xx / 网络中断 / JSON 格式无效**：带短退避有限次重试，不强行压垮并发。
     - **不可恢复错误**：切片提取与证据复看均使用 01 的可信诊断。遇内容审核拒绝、鉴权失败、额度不足、模型不存在或运行配置变化，立即停止派发新请求和退避中的重试，整轮以 `failed` 收尾；用户停止以 `cancelled` 收尾；在飞回调不得改写终态或发布新版。
     - 复看成功但未找到原文时仅排除该卖点，继续处理其余事实；鉴权等终止原因即使发生在单条复看也终止整轮。保留上一版可用卖点库，仅当本次成功发布新版才触发自动对照。
   - 提取与复看写入 `errorsJson`、运行消息、API 及面板失败提示的供应商诊断均由 01 的本地类别生成，未知模型异常统一使用固定提示。
2. **切片批次级断点保存与无损回读**（`lib/live-mixcut/viral/selling-points.ts`）
   - 保持现有数据库表结构不变，不新增数据库迁移版本。
   - 在运行记录的 `progressJson` 中，除现有 `pageResults`（整页结果）外，按页和切片批次起始编号保存已完成批次结果；在进度或 `settingsJson` 中记录切片计划标识与每批张数，确保即使总片数相同也能识别切片位置变化。
   - 每批成功即持久化，续提运行也继承已复用的断点，供再次中断后使用。
   - 单批响应的条数限制只用于单批模型入口。读取整页 `pageResults` 时恢复全部已保存条目，包括旧记录中超过 40 条（如 62 条）的页面；完整保持顺序、原文依据、限定和整页切片编号。
3. **「继续提取」与「重新提取卖点」的前后端单一校验口径**（`lib/live-mixcut/viral/selling-points.ts`、`app/api/live-mixcut/viral/selling-points/route.ts`、`components/live-mixcut/viral/SellingPointPanel.tsx`）
   - 抽取一份共享的断点兼容性校验逻辑（核对任务归属、最近一次运行、运行状态为 `failed` 或 `cancelled`、来源指纹、每页内容指纹及顺序、切片计划标识、每批张数和模型身份；旧格式只有 `pageResults` 时按既有整页切片规则兼容）。
   - `readSellingPointsView` 与 `GET /api/live-mixcut/viral/selling-points`（支持按当前选中 `providerId` 或返回结构化断点元数据，由共享校验逻辑计算）向前端明确透出最近一次运行是否可继续及对应的 `runId`，避免前端另写一套猜测逻辑。
   - `SellingPointPanel.tsx` 补齐显式操作：
     - 首次无卖点库且无可用断点时显示「提取卖点」，从头运行；
     - 仅当最近一次运行失败或停止且与当前详情页、所选模型兼容时显示「继续提取」按钮，点击后向提取 POST 显式提交继续意图与该 `runId`；
     - 「重新提取卖点」按钮显式提交从头提取意图，即使存在可用断点或历史失败运行也从第一批读取全部切片。
   - 服务端 `POST /api/live-mixcut/viral/selling-points`：
     - 显式继续时先用同一份共享逻辑校验并绑定续提来源；断点失效（如换图、换模型、已非最新运行）直接提示刷新或重新提取，**本次模型调用为 0**；
     - 显式从头提取时忽略任何旧断点；
     - 兼容旧客户端省略意图字段：只检查最近一次运行，若该运行失败或停止且有兼容断点则续提，其余情况（包括最近一次运行已成功时）一律从头提取，绝不跨过成功运行回溯更早的失败记录。

## 验收条件

- [x] 模拟切片看图和证据复看遇 `400001`，记录退避及之后实际发出的请求。在飞请求排空后，新请求的并发上限减半；连续成功后逐步恢复，最终生成完整卖点库。
- [x] 在切片阶段注入 HTTP 451，在复看阶段注入鉴权失败或 HTTP 429 携带额度不足。失败请求均只发 1 次，观察到终止原因后没有新派发；即使已有合格卖点，运行终态也为 `failed`，上一版卖点库仍可读，新版发布数和自动对照次数均为 0。单独验证正常复看未找到原文只排除该条，其余合格卖点仍可发布。
- [x] 分别在提取和复看阶段注入只含一句普通中文台词的未知异常，以及含密钥、提示词、签名 URL 的异常。核对数据库运行消息与错误列表、API 和面板提示，均只出现本地通用诊断，原始附加文本出现次数为 0。
- [x] 真切片、确定性假模型，记录每次 `extract` 的页码和起始切片。分别模拟单批重试耗尽及用户手动停止；重新打开面板点「继续提取」，仅补缺批，结果顺序与一次跑完一致。更换、删除、重排图片或换模型后面板不再提供该断点继续；显式提交过期的继续请求时模型调用为 0。
- [x] 单页分多批返回 62 条有不同原文、限定和切片引用的候选，整页保存后在后续阶段中断。通过「继续提取」完成后，本轮 `extract` 调用为 0，62 条全部进入同一套证据门禁。用相同假响应与一次跑完比较候选数、最终事实、原文、限定、引用和顺序；复看与整理单独计数。用只有 `pageResults` 的旧记录再验证一次。
- [x] 从实际按钮发起「重新提取卖点」，在有兼容断点时、在「失败 → 继续成功」之后，两种情况下都从第一批开始，每个切片批次均被请求。旧客户端省略意图字段时分别验证最近运行中断可续、最近运行成功则全量提取。
- [x] 编排测试扩展 `scripts/viral-selling-points.test.ts`（临时 SQLite + 真切片 + 假模型），按钮、POST 意图、断点失效与失败提示扩展 `scripts/viral-selling-points.playwright.test.mjs`。跑通上述用例、`scripts/viral-comparisons.test.ts`、`npm run typecheck` 和改动文件 lint，把结果写入 `## Comments`。

## Comments

### 2026-12-09 实施与验收证据

分支：`codex/viral-02-extract-resume`。仅在分配工作树内工作，使用临时 SQLite、临时图片、本机回环假模型和假时间/零延迟注入；未调用真实收费模型，未读写正式任务数据，未新增表或迁移。

- **退避与自适应并发**：`extract`/`recheck` 已移出适配器内 0ms 循环。编排层按 01 类别处理：限流、超时、`company_gateway_rejected` 降并发并带抖动退避；5xx、网络、无效 JSON 短退避有限重试；终止类别立即停派发并等在飞收尾。测试记录到重试延迟 `[37]`、`[41]`、`[19]`，在飞排空后半速上限为 2，连续成功后恢复到配置上限。
- **终止与安全文案**：切片 HTTP 451、复看鉴权失败、整理鉴权失败均只发一次对应的终止请求；运行 `failed`，旧 ready 版本和卖点仍可读，复看 `quote=null` 只排除该条。提取、复看、整理对未知异常统一落 `上游未提供可安全识别的原因`，测试断言密钥、提示词、签名 URL、普通中文原句均未进入 `message/errors`。
- **批次断点与 62 条无损**：`settingsJson` 记录 `checkpointVersion=1`、切片计划版本、每页 `tilePlanFingerprint/tileCount`、`batchSize=6` 和模型运行方式（可用时）；`progressJson` 逐批记录 `{pageIndex,startIndex,tileCount,result}` 并每批成功立即 CAS 持久化。单页首批成功、次批短退避耗尽后，续提只请求起始切片 7，按 1→7 原序合并。两批共 62 条不同原文、限定、切片引用在整理中断后，续提 `extract=0`，62 条全部进入门禁；仅 `pageResults` 的旧格式同样 62 条无损回读。
- **显式意图与断点校验**：`fresh` 始终忽略断点；`resume(runId)` 只接受最近一次 `failed/cancelled` 且任务、来源指纹、页面内容/顺序、切片计划指纹、每批张数、模型 id/model/executionScope 全兼容的运行。换模型、换运行方式、重排详情页或过期 runId 的显式续提均在任何模型调用前拒绝。旧客户端省略意图时只续最近一次中断；最近一次成功后从头提取，不回溯旧失败。
- **状态与自动对照**：进度、心跳、取消、失败、发布均使用 `WHERE id=? AND state='running'` 并检查 changes。测试中外部先把运行标为 `cancelled`，在飞批次返回后终态仍为 `cancelled` 且发布数为 0。路由仅在本次运行返回 `publishedLibraryId` 且对应新 ready 版本时自动对照；451 失败后旧库仍可读，比对表行数不变。
- **API/面板**：GET 支持 `providerId` 返回后端计算的 `resume` 元数据；面板按结果显示「继续提取」与「重新提取卖点」/「提取卖点」。Playwright 实际按钮验证续提 POST 提交 `{mode:'resume',runId}`、重提提交 `{mode:'fresh'}`，换模型后继续按钮消失并显示断点失效原因，过期续提返回 409 且模型调用为 0。

命令结果：

- `node scripts/live-mixcut-port/run-tests.mjs scripts/viral-selling-points.test.ts scripts/viral-comparisons.test.ts` → `2/2 通过`（卖点 10s、对照 4s）。
- `npm run build` → 成功；仅有既有 Turbopack NFT tracing warning，standalone 静态资源已同步。
- `node scripts/viral-selling-points.playwright.test.mjs` → 通过；最终版本 4、页面错误 0、fixture 错误 0、重启回读通过。证据：`outputs/verification/05-viral-selling-points/report.json`、`01-source-choice.png`、`02-selling-points.png`、`03-version.png`、`04-continue.png`。
- `npm run typecheck` → 通过。
- 改动文件 ESLint → `0 error`；保留 1 条既有 `@next/next/no-img-element` warning（`SellingPointPanel.tsx:61`）。

### 2026-12-09 双轴审查修复补验

- `cancelSellingPointExtraction` 与 `updateSellingPointChecks` 新增可选 `modelIdentity`，返回视图时带入当前模型身份；旧调用省略该参数仍兼容。
- `PATCH /api/live-mixcut/viral/selling-points` 接收 `providerId` 并复用 GET 的身份解析 helper；`SellingPointPanel` 的停止与勾选请求均显式提交 `providerId`。
- 新增回归覆盖失败提取后勾选、手动停止后读取，`resume.available` 均按当前模型保持 `true`。Playwright 还断言 `checks/cancel` PATCH 请求带当前 `providerId`，且失败后勾选不会让「继续提取」消失。
- `node scripts/viral-selling-points.playwright.test.mjs` → 通过（失败 451 注入在第二页，确保第一页已有可复用批次）。
- `npm run typecheck`、`npm run lint` 与六套指定回归均通过；全量 lint 为 **0 error / 26 warning（0 新增 error）**。

### PR #13 合并前复验

卖点提取回归覆盖了缺少卖点数组的响应、显式空数组、未知或不一致的断点版本，以及鉴权失败打断另一个批次的退避。已经发出的成功批次仍能保存。复看缺少 `quote` 时按无效响应重试，显式 `quote: null` 则只排除该条。
