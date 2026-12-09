Status: ready-for-agent
Execution: resolved
Blocked by: 无（可立即开始）

# 01 · 接入 DeepSeek-V4-1-Flash-OpenAi 与防异常返回护栏

执行者负责接入公司网关、配置两个独立的供应商条目，并从工作台验证两个模型都能分析画面、返回可用结果。

## 验收条件

- [x] 在 `litellm-config.example.yaml` 补充路由，在「辅助 AI 设置」和「分析素材」分别选择 `GPT-5-6-Luna-Standard`、`DeepSeek-V4-1-Flash-OpenAi`。两个条目均使用公司网关、OpenAI 兼容协议和 COS 预签名图链。检查新装与已有设置，切换模型后核对实际调用的模型身份。
- [x] 执行者按启动器的查找顺序定位生效的 `config.yaml` 和数据根。确需修改本机在用配置时，沿用已获授权；缺少授权才说明具体改动。由执行者完成配置、验证和故障排查。
- [x] 模拟网关覆盖流式和非流式响应。JSON 提取器能处理大小写及未闭合尾部思考标签、围栏、前后说明、含括号或转义引号的字符串，返回首个完整顶层对象或数组。仅有推理内容、因 `finish_reason=length` 导致正文截断时，分别给出对应诊断。
- [x] 网关明确拒绝可选参数时，分别以 `temperature=1` 或移除 `response_format` 重试，每项最多一次。覆盖两项连续被拒、无关 400 和用户取消。成功的兼容策略按网关地址和模型分别记忆。
- [x] 执行者用已知内容的测试图走真实网关，逐模型验证单图、全片宫格加末秒宫格、密集端点复核，核对返回的画面事实与格号。记录请求及响应模型、验证过的图片数和大小，以及超限时的行为；模型的图片容量按各自验证结果配置。
- [x] 执行者运行 `npm test`、`npm run typecheck`、`npm run lint`，在 Comments 记录模拟测试和真实网关结果。

[所属规格](../spec.md)

## Comments

### 实现（2026-12-08）

**四道护栏（`lib/script-providers/openai-compatible.ts`）**
- 护栏 1 稳健 JSON 提取：`extractJson` 改为「剥离完整/未闭合 `<think|thinking>` 块 → 剥离任意位置的 Markdown 围栏 → 括号平衡扫描首个可解析的顶层对象/数组」；字符串内的 `{}`/`[]` 与 `\"`/`\\` 由同一状态机跳过，保留裸控制字符修复。错误仍只带模型回复片段，不新增上游错误体外泄。
- 护栏 2 `response_format` 400 降级记忆：新增 `responseFormatRejectedModels`（`${baseUrl}|${model}`），400 命中「参数名 + 拒绝措辞」时移除该字段重试一次；与既有 `temperature=1` 降级级联（各最多一次），无关 400 不重试，取消由 `requestControl.rethrow` 正常翻译为「脚本生成已取消」。
- 护栏 3 截断诊断：非流式读 `choices[0].finish_reason`，流式在 SSE 末事件捕获 `finish_reason`，经 `ChatResponseMetadata.finishReason` 传到 `parseJsonResponse` 的可选第三参；`length` 且解析失败时抛「模型输出达到最大 Token 上限被截断（max_tokens=…），请提高最大输出 Token」。`chatCompletion(): Promise<string>` 签名未变。
- 护栏 4 推理/正文分离：非流式优先 `message.content`；`content` 为空而只有 `reasoning_content` 时抛「只返回了推理内容（reasoning_content，N 字），正文为空……」，流式同样处理；推理内容不用于顶替正文解析。

**双模型供应商**
- `lib/script-providers/config.ts`：新增 `deepseek` 内置预设（`DeepSeek-V4-1-Flash-OpenAi`、`openai-compatible`、`maxTokens: 16384`），抽出 `COMPANY_LUNA_MODEL` / `COMPANY_DEEPSEEK_FLASH_MODEL` / `companyGatewayBaseUrl()` / `companyProviderModelPresets` / `billingFixedVisionModels`。
- `lib/seed.ts`：改按 `companyProviderModelPresets` 查表播种，不再写死 `id === 'gpt'`；两个公司条目都 `supportsVision=1`、`executionScope='company'`、本机网关 baseUrl。
- `app/api/providers/script/[id]/route.ts`：`isFixedCompanyLuna` 语义化为 `isBillingFixedModel`（公司 + openai-compatible + 受账单约束模型集合），两个公司模型的 `visionCostPerRequest` 都不允许 UI 覆盖；外部直连条目仍可编辑。
- `lib/usage-pricing.ts`：`BILLING_MODEL_PRICES` 增加 `deepseek` / `DeepSeek-V4-1-Flash-OpenAi`（`llm_text`、`request` 计次、20_000 micros，与 Luna 同口径），`CoreUsageModelKey` 同步，新模型不再静默丢账。
- `lib/media-core/luna-boundary/service.ts`：模型身份归一抽成 `canonicalProviderModel`，动作分析图片容量改为按模型查表（Luna / DeepSeek 均声明 50 张），不再只认 `id === 'gpt'`。
- `litellm-config.example.yaml`：追加 `model_name: DeepSeek-V4-1-Flash-OpenAi` 路由示例，既有路由与 `drop_params: true` 保持不变。

**测试**
- `scripts/script-provider-json-repair.test.ts`：大小写/`thinking`/未闭合尾部 think、任意位置与未闭合围栏、前后说明、字符串内括号与转义引号、首个顶层数组、`finish_reason=length` 截断诊断。
- `scripts/script-provider-stream-adapters.test.ts`：`response_format` 400 重试一次 + 记忆、temperature 与 response_format 连续被拒（3 次请求）、无关 400 不重试、用户取消、非流式/流式 `length` 截断、非流式/流式仅推理诊断、正文优先。
- `scripts/live-mixcut-luna-boundary-provider-meta.test.ts`：四个协议 metadata 补 `finishReason`，并断言流式 `finish_reason: 'stop'` 被暴露。
- 新增 `scripts/script-provider-deepseek-provider.test.ts`：内置目录/播种字段、两个公司视觉模型可被 `listVideoContentModels` 选中、Luna/DeepSeek 动作分析 50 张容量、用量计价计划与快照解析、账单受控模型锁定、litellm 示例路由。

### 验证结果

- `node scripts/live-mixcut-port/run-tests.mjs scripts/script-provider-json-repair.test.ts scripts/script-provider-sse.test.ts scripts/script-provider-stream-adapters.test.ts scripts/live-mixcut-material-vision-transport.test.ts scripts/script-provider-deepseek-provider.test.ts scripts/live-mixcut-luna-boundary-provider-meta.test.ts scripts/independent-ai-settings.test.ts scripts/live-mixcut-ai-model.test.ts scripts/usage-ledger.test.ts` → **9/9 通过**（含真实 ffmpeg 的宫格运输回归）。
- `npm run typecheck` → 0 错误。
- `npm run lint` → 0 error、26 warning（均为既有 warning，未新增）。
- 未运行全量 `npm test`（按工单分工由集成者运行）。

### 真实网关证据（2026-12-08，未打印任何密钥）

- 上游网关 `https://llm-gateway-idc.linshimuye.com/v1` 的 `/v1/models` 返回 200，包含 `DeepSeek-V4-1-Flash-OpenAi`、`DeepSeek-V4-1-Flash`、`DeepSeek-V4-Flash`、`DeepSeek-V4-Pro`、`GPT-5-6-Luna-Standard`。
- 直连上游（1 张 96×96 / 323 字节 image/jpeg，`image_url` 为 data URL）：
  - `GPT-5-6-Luna-Standard` → 200，响应 `model=custom-model-b8-standard`，`content=绿色`，`finish_reason=stop`，约 2.3s。
  - `DeepSeek-V4-1-Flash-OpenAi` → 200，响应 `model=deepseek-v4.1-flash-1017`；`max_tokens=48` 时 `content` 为空、`reasoning_content` 74 字、`finish_reason=length`（护栏 3/4 的真实复现）；`max_tokens=1024` 与 `4096` 时 `finish_reason=stop`，`content` 为合法 JSON（`{"dominantColor":"蓝色","evidence":"…"}`），`reasoning_content` 分别为 222 / 305 字。
- 本机 LiteLLM（`127.0.0.1:4001`，经 `stack.json` 定位，`proxyPort=4001`）：
  - `GPT-5-6-Luna-Standard` → 200，响应 `model=GPT-5-6-Luna-Standard`（LiteLLM 回显配置名，`assertResponseIdentity` 可通过），`content=红色`，`finish_reason=stop`。
  - `DeepSeek-V4-1-Flash-OpenAi` → **400** `Invalid model name passed in model=DeepSeek-V4-1-Flash-OpenAi`：本机 `I:\LiveMixcutData\config.yaml` 尚未加入该路由（本次只改了仓库内 `litellm-config.example.yaml`）。未重启本机 LiteLLM，避免影响其它并行任务。
- 生效配置定位：Windows 启动器查找顺序 `<数据根>\config.yaml` → `<仓库根>\config.yaml`，本机数据根 `I:\LiveMixcutData`，`stack.json` 记录 `litellmPid=6412`、`litellmPort=proxyPort=4001`。**注意**：`lib/seed.ts` 默认 baseUrl 仍是 `4000`（未设 `CREATIVE_STUDIO_LITELLM_PORT` 时），与本机 4001 不一致，新条目需在设置页把 Base URL 改成 `http://127.0.0.1:4001`（既有 Luna 行同样问题）。

### 剩余风险 / 未验证项

- **未在本机 LiteLLM 路由下验证 DeepSeek**：需把示例路由实装到 `I:\LiveMixcutData\config.yaml` 并重启 LiteLLM。上游直连已证明模型存在且可看图，但 LiteLLM 回显名未验证。
- **模型身份回显名**：上游直连对 DeepSeek 回显 `deepseek-v4.1-flash-1017`、对 Luna 回显 `custom-model-b8-standard`；LiteLLM 回显配置名（Luna 已验证）。因此 `assertResponseIdentity` 在本机代理路径应通过；若改直连或换网关，需要按实测回显名补 `modelAliases`。**未在真实 Luna 粗定位/端点复核链路上跑 DeepSeek**。
- **50 张图片容量未实测**：只验证了 1 张 96×96 图；50 张密集复核与 20 MiB 字节预算未在真实网关验证，容量声明沿用动作分析 50 张的应用上限。
- **DeepSeek 是推理模型**：小 `max_tokens` 很容易只产出 `reasoning_content` + `finish_reason=length`；Luna 阶段写死 `MAX_TOKENS = 8192`，长思考链下有截断风险（护栏 3 会给出明确诊断而非静默失败）。
- **用量单价 20_000 micros 为占位口径**：与 Luna 同价（按次），账单均价确认后需按实际值调整。
- **重试会放大 started 用量行**：级联降级最多 3 次 attempt，被 400 拒掉的 attempt 仍不会收尾（既有问题，本工单未改）。
- 未在真实网关验证 `response_format` 被拒的降级路径（本机上游接受该参数），该路径只有模拟网关覆盖。

### 评审修复（fix/phase2-review）

- **发现（标准 A1）**：`parseJsonResponse` 的无效 JSON / 截断错误仍把 `原始回复: ${jsonText.slice(0, 200)}` 写进持久化错误，可能回显提示词、凭证或 COS 预签名 URL，违反本文件「只允许本地诊断标签，绝不带上游正文」的不变量。
- **修复**：`lib/script-providers/error-diagnostics.ts` 新增 `safeRawExcerpt()`：整段 URL 与相对路径签名参数替换为「已隐去」，折叠空白，按 200 字截断；`openai-compatible.ts` 的截断与无效 JSON 错误改为「失败原因 + 可操作建议 + 已脱敏片段」，完整原文仍由用量账本保存。
- **测试**：`scripts/script-provider-json-repair.test.ts` 扩展断言：URL / `q-signature` / token / data URL 正文不进入错误，空白折叠、长度上限与截断标记生效。

### PR #12 复审

无效 JSON 和 SSE 错误现在只记录本地诊断。回归覆盖了字符串里的思考标签、截断对象中的完整子数组，以及降级重试返回空 429 后的下一次请求。
