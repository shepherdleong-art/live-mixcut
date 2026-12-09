Status: ready-for-agent
Execution: claimed
Blocked by: 01

# 04 · AI 写脚本补齐 400001 退避重试与审脚本表真实诊断透传

执行者负责加固 AI 写脚本链路：把公司网关偶发 `400001` 纳入写脚本的自适应降速与退避重试范围，并让审脚本表失败项卡片直接展示安全脱敏后的真实失败原因，不再一律吞成「请检查模型配置后重试」。

[所属规格](../spec.md) · [任务总览](../README.md)

## 实施范围

1. **写脚本可重试错误扩展**（`lib/live-mixcut/viral/copywriter.ts`）
   - 按 01 返回的可信类别处理每次调用。公司网关瞬时 `400001`、普通限流、超时和既有可恢复传输故障沿用 `ADR-0011` 的降速和带抖动退避。
   - 内容审核拒绝、鉴权失败、额度不足、模型不存在、仅推理、输出截断均终止该请求。HTTP 429 携带 `insufficient_quota` 时优先采用额度原因。响应中的字数或文本片段（如「512 字」）不能被解释成 HTTP 5xx。
2. **审脚本表失败原因**（`lib/live-mixcut/viral/copywriter.ts`、`lib/live-mixcut/viral/copy-run.ts`）
   - 首稿与局部修补的 `model_failed` 都用 01 的本地类别生成文案，例如「AI 写文案调用失败（公司 DeepSeek）：模型只返回了推理内容，正文为空」。仅使用本地模型身份及核验过的诊断字段。
   - 写稿运行中模型异常的所有落库出口（含未知异常）都适用这一规则。数据库脚本行的 `errorMessage`、运行错误列表或消息、API 与审脚本表都只展示本地文案。未经分类的模型异常统一使用固定提示，原始异常的长度和是否含敏感特征不影响这一处理。已有本地域错误仍保留相应业务提示。
3. **区分「空稿重取」与「仅推理/输出截断」**（`lib/live-mixcut/viral/copywriter.ts`）
   - 首稿的普通空回复或无效 JSON（含适配器报告「返回了无效 JSON」）各允许一次空稿重取。适配器确认截断的无效 JSON 按截断结束。仅推理、截断和额度不足直接记录对应诊断。

## 验收条件

- [ ] 预置卖点筛选和模板结构缓存，启用网络重试预算，用模拟适配器记录每次首稿实际调用，对照运行统计逐项验收：

  | 模拟返回 | 首稿请求序列 | 最终结果 |
  | --- | --- | --- |
  | 仅返回 512 字推理内容，正文为空 | `[draft]` | 该条失败，显示仅推理 |
  | 输出达到上限，正文被截断为不完整 JSON | `[draft]` | 该条失败，显示截断 |
  | HTTP 429 携带 `insufficient_quota` | `[draft]` | 该条失败，显示额度不足 |
  | 普通空回复，随后给出有效稿 | `[draft, draft_refetch]` | 成稿 |
  | 普通无效 JSON，随后给出有效稿 | `[draft, draft_refetch]` | 成稿 |
  | 连续两次普通空回复或无效 JSON | `[draft, draft_refetch]` | 该条失败 |
  | 公司网关瞬时 `400001`，随后给出有效稿 | `[draft, network_retry]` | 降速、退避后成稿 |

- [ ] 首稿、局部修补失败和运行的未知模型异常出口均应用安全文案。在隔离库中注入仅含普通中文台词的异常，再注入含签名 URL、密钥或提示词的异常。核对脚本行、运行错误、API 以及审脚本表实际卡片：已知失败展示对应本地原因，未知失败展示固定提示，原始文本出现次数均为 0。
- [ ] 扩展 `scripts/viral-copy-single-pass.test.ts` 与 `scripts/viral-copy-run.test.ts`，用审脚本表界面用例覆盖实际显示。模拟网关至少覆盖普通无效 JSON 和仅推理返回经适配器分类后进入写稿的路径。跑通上述用例及以下回归并记录到 `## Comments`：
  - `viral-copy-single-pass.test.ts`、`viral-copy-run.test.ts`、`viral-copywriter.test.ts`、`viral-selling-points.test.ts`、`viral-comparisons.test.ts`、`script-provider-stream-adapters.test.ts`
  - `npm run typecheck`、`npm run lint`（0 新增 error）。

## Comments
