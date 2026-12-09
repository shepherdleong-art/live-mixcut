Status: ready-for-agent
Execution: resolved
Blocked by: 无（可立即开始）

# 01 · 上游 400001 诊断标签与全链路输出上限 / 超时继承

本单交付 02、03、04 共同使用的供应商错误分类、本地展示文案，以及共享文本入口和卖点看图适配器的输出上限继承规则。

[所属规格](../spec.md) · [任务总览](../README.md)

## 实施范围

1. **在供应商调用边界生成可信诊断**（`lib/script-providers/error-diagnostics.ts` 及 `completeJson` 可达的适配器）
   - 提供可由调用方直接判定的本地类别，以及根据类别生成安全文案的入口。覆盖限流、超时、服务端/网络故障、鉴权、额度、内容审核、模型不存在、仅推理、输出截断、普通空回复、无效 JSON、公司网关瞬时拒绝和未知错误。保留现有上下文、图片、参数等具体诊断。
   - 使用真实 HTTP 状态、供应商返回的已知错误码、适配器解析结果以及当前供应商运行方式（显式传入 `executionScope`，不从 URL 或原始正文猜测）做分类。具体原因优先，例如 HTTP 429 携带 `insufficient_quota` 属于额度不足。仅当 `executionScope === 'company'`、上游返回数字或字符串 `400001` 或消息匹配 `request parameters are malformed`，且无更具体原因时，映射为「上游网关拒绝请求，可能为通道瞬时异常或参数不被接受（400001）」。
   - 核对 OpenAI Compatible、OpenAI Responses、Anthropic Messages、Gemini 的 HTTP 错误及各自支持的流式错误路径。公开文案由本地模板生成，可带经验证的状态码、计数或本地模型身份。任意未归类异常一律使用固定的本地通用提示，包括只含普通中文台词的短异常。02、03、04 在落库和返回 API 时沿用该入口。
2. **共享文本 JSON 模型入口放开默认上限与超时**（`lib/media-core/adapters/text-json.ts`）
   - `resolveTextJsonModel` 未显式传入 `limits?.maxTokens` 时，不再硬编码传 `4096` 覆盖供应商配置，改为仅在调用方显式传入有效正数时传递 `maxTokens`，否则留空让 `completeJson` 继承供应商已配置的 `maxTokens`（`runtime.maxTokens`）。
   - 默认超时从 `60_000` 放宽到至少 `120_000`（调用方显式传入 `limits?.timeoutMs` 时仍尊重调用方）。
3. **卖点模型按配置发送输出上限**（`lib/live-mixcut/viral/extract-model.ts`）
   - 提取、复看、整理均取供应商运行时 `maxTokens` 的确切正整数值。设置项缺省时优先使用供应商自身的有效默认值。运行时仍无有效值时，三步才依次回落到 8000、4096、8000。看图链路现有 4 分钟超时继续适用。

## 验收条件

- [x] 模拟公司网关（`executionScope === 'company'`）分别只返回数字码、字符串码、上述英文消息，均得到含 `400001` 的本地诊断；非公司直连（`executionScope === 'external'`）返回相同英文消息时不得误判为公司网关 `400001`。同时命中具体参数、内容审核或额度规则时保留具体原因。普通 HTTP 429 与携带 `insufficient_quota` 的 HTTP 429 得到不同类别。
- [x] 在各适配器原先可能抛出原始错误体或流事件的路径注入普通中文台词，以及含提示词、密钥、签名 URL 的错误。检查公开诊断及向调用方抛出的异常只含预期本地文案；附加文本未进入可展示字段。非上游来源的未知异常也只能得到固定提示。
- [x] 在模拟传输层检查实际输出上限。配置分别为 `2048` 和 `16384` 时，文本默认、切片看图、复看、整理每一路都发送对应数值。设置项缺省但供应商默认有效时发送供应商默认值；运行时无有效值时，卖点三类请求依次发送 8000、4096、8000。
- [x] 共享文本默认超时至少 120 秒；显式给出有效 `limits.maxTokens`、`limits.timeoutMs` 时检查实际发送的上限和采用的超时均等于显式值。
- [x] 补齐自动化单元测试（优先扩展 `scripts/script-provider-stream-adapters.test.ts` 或新增紧邻测试，不调用真实收费模型），跑通既有脚本供应商测试、类型检查（`npm run typecheck`）和改动文件 lint（`npm run lint`），并把结果写入 `## Comments`。

## Comments

- 2026-12-09 实施与本地验收（全部使用模拟 `fetch`、临时 SQLite 和测试数据；未调用真实收费模型，未读取或修改正式任务数据）：
  - `node scripts/live-mixcut-port/run-tests.mjs scripts/script-provider-stream-adapters.test.ts`：PASS，1/1。
  - `node scripts/live-mixcut-port/run-tests.mjs scripts/script-provider-json-repair.test.ts scripts/script-provider-sse.test.ts scripts/script-provider-deepseek-provider.test.ts scripts/video-analysis-frames.test.ts scripts/viral-selling-points.test.ts`：PASS，5/5。
  - `npm run typecheck`：PASS。
  - `npx eslint lib/live-mixcut/viral/extract-model.ts lib/media-core/adapters/text-json.ts lib/script-providers/anthropic-messages.ts lib/script-providers/error-diagnostics.ts lib/script-providers/gemini-native.ts lib/script-providers/gemini.ts lib/script-providers/index.ts lib/script-providers/openai-compatible.ts lib/script-providers/openai-responses.ts lib/script-providers/request-control.ts scripts/script-provider-stream-adapters.test.ts`：PASS，0 error。

### 2026-12-09 双轴审查修复补验

- **分类优先级**：移除 `invalid_request_error` 作为 `unsupported_parameter` 的唯一依据；明确 `param`/参数文本仍优先。真实 HTTP 401/403/404/402/429/408/504/5xx/451 优先于公司 `400001`，公司 `400001` 只在无更具体 code/message/param/status 原因时使用；external 同一文案不误判。
- **输出类别**：新增共享 `createProviderEmptyOutputError`，统一 `content_filter → content_rejected`、`length/max_tokens → output_truncated`、仅推理 → `reasoning_only`、其余 → `empty_response`。OpenAI-compatible 流式/非流式 `content_filter` 均为终止类；OpenAI-compatible/Responses/Anthropic 不再各自维护空稿构造器。Anthropic 非流式坏响应体明确归 `invalid_json`；Gemini native 同类回归通过。
- **红绿证据**：分类矩阵修复前公司 `400001 + invalid_request_error` 实际为 `unsupported_parameter`；输出回归先因缺少共享构造器失败；修复后对应测试通过。
- **验证**：`node scripts/live-mixcut-port/run-tests.mjs scripts/script-provider-stream-adapters.test.ts scripts/viral-copy-single-pass.test.ts scripts/viral-copy-run.test.ts scripts/viral-copywriter.test.ts scripts/viral-selling-points.test.ts scripts/viral-comparisons.test.ts` → `6/6 通过`。
- `npm run typecheck` → 通过。
- `npm run lint` → 通过，**0 error / 26 warning（均为既有 warning，0 新增 error）**。

### PR #13 合并前复验

`script-provider-stream-adapters.test.ts` 已覆盖字符串 SSE 错误、限流码与消息冲突、请求编号恰为 400001，以及 Gemini、Anthropic 和 OpenAI 接口的输出拒绝。Gemini 单独覆盖了正文为空且达到上限、仅有推理、推理和正文分段返回。素材分析并发测试确认网络中断仍可补试，429 额度耗尽会停止。
