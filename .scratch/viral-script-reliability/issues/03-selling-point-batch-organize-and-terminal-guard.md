Status: ready-for-agent
Execution: resolved
Blocked by: 02

# 03 · 大批量卖点分批整理与整理阶段不可恢复终止

执行者负责加固卖点提取的最后一步「卖点整理（`organize`）」：解决 DeepSeek 等推理模型整理几十条事实时思考链撞顶、正文为空且盲目重复 3 次的问题，并确保整理阶段遇不可恢复错误时直接终止、不拿半成品修补发布。

[所属规格](../spec.md) · [任务总览](../README.md)

## 实施范围

1. **区分内容校验失败与输出受限错误**（`lib/live-mixcut/viral/selling-points.ts`）
   - `organizeFacts` 通过 01 的可信错误类别区分三类失败：
     - **内容/结构未通过本地校验**（`validateOrganized` 未过或返回结构缺字段）：维持既有带反馈重试机制，但反馈文案与最终错误只引用本地诊断，不拼原始模型异常正文。
     - **输出受限错误**（`仅推理内容，正文为空` 或 `输出达到最大上限被截断`）：**禁止**带着同一份完整事实列表再拼更长 `feedback` 盲目重跑 3 次。
     - **不可恢复错误**（内容审核拒绝、鉴权失败、额度不足、模型不存在、配置变化、用户取消）：立即抛出终止整轮（`failed` 或 `cancelled`），即使已有局部分组也不得进入 `repairOrganized` 修补发布；保留上一版可用卖点库，不触发自动对照。
2. **大批量事实分批整理与合并校验**（`lib/live-mixcut/viral/selling-points.ts`）
   - 当待整理事实数量超过分批阈值（例如 `> 25` 条），或首次整批整理命中「仅推理内容 / 输出截断」时，自动转入分批整理降级路径：
     - 将待整理事实按顺序拆分为规模可控的批次（例如每批 15～20 条事实），每批保留独立的 `F` 编号映射后分别调用 `model.organize`；
     - 单批若遇可恢复的瞬时错误（如 `400001`、限流、超时、5xx）沿用 02 的退避重试；遇不可恢复错误立即停止后续批次并终止整轮；
     - 全部批次完成后合并各批分组，并整体执行既有的 `validateOrganized`（确认全量事实唯一归属、无遗漏无重复、全部数字与材质/认证/功效/绝对化说法均可在原文依据中找到）及既有 `repairOrganized` 兜底；
     - 若分批后仍因输出受限无法产出有效分组，返回清晰可读的本地诊断（明确指出输出受限原因）。
   - 整理阶段的未知模型异常在落库 `errorsJson`、运行消息、API 与反馈中统一使用 01 的固定本地通用提示，严守脱敏边界。
   - 不改变 `ADR-0003` 的卖点原文依据、限定条件保留和卖点库版本不可变约束。

## 验收条件

- [x] 传入大批量事实（例如 50～60 条，模拟 PS838 的 59 条规模）时，自动分批整理并合并为完整卖点库；全量事实恰好归属一次、无遗漏无重复，数字与限定原文核对全部通过。
- [x] 当假模型在整批整理返回「只返回了推理内容，正文为空」或「输出达到最大 Token 上限被截断」时，不再按原整批列表盲目重试 3 次，而是切换到分批整理成功完成；若分批后仍全部受限，清晰报错且不发布损坏版本。
- [x] 在整理阶段（包括分批整理的中间批次，以及前面已产出候选分组后）注入鉴权失败、HTTP 429 携带 `insufficient_quota` 或 HTTP 451，验证失败请求只发 1 次、停止后续批次、不调用 `repairOrganized` 发布半成品、运行以 `failed` 收尾、上一版卖点库可读、自动对照次数为 0。
- [x] 在整理阶段注入只含一句普通中文台词的未知异常及含密钥/签名 URL/提示词的异常，核对数据库运行消息、错误列表、API 返回与整理反馈中均只出现本地通用诊断，原始文本出现次数为 0。
- [x] 扩展 `scripts/viral-selling-points.test.ts` 覆盖上述全部场景（零真实收费调用），跑通 `scripts/viral-selling-points.test.ts`、`scripts/viral-comparisons.test.ts`、`npm run typecheck` 和改动文件 lint，并把结果写入 `## Comments`。

## Comments

### 2026-12-09 实施与验收证据

分支：`codex/viral-03-organize-batches`。仅在分配工作树内工作，使用临时 SQLite、临时图片和确定性假模型；未调用真实收费模型，未读写正式任务数据，未改数据库 schema、证据门禁或版本规则。

- **大批量分批与合并**：`facts.length > 25` 直接按全局 `F` 编号分批，56 条事实拆为 `19/19/18`。测试断言三次整理合起来恰为 `F1…F56`、无遗漏无重复，最终发布 56 条卖点；带 `12` 的数字事实和每条限定均在原文依据内通过全量 `validateOrganized`。
- **输出受限不盲试**：24 条事实先整体调用一次并返回 `reasoning_only` 或 `output_truncated`，随后立即改为两个小批成功，完整事实列表只发送一次。56 条分批在第二批准入 `reasoning_only` 时立即停止，运行 `failed`，消息包含“分批后仍输出受限/未发布卖点库”，不执行后续批、不修补半成品。
- **终止边界**：在第二整理批注入鉴权失败、HTTP 429 `insufficient_quota`、HTTP 451。三次场景均只记录 `[19, 19]` 两个批请求，失败请求发生一次，无第三批；运行 `failed`，旧 ready 版本仍是当前可读版本，`publishedLibraryId=null`，比对表行数不变。密钥、签名 URL 和上游正文未进入 `message/errors`。
- **可恢复错误与计数**：第二整理批注入 `invalid_json` 后，按 02 注入阶梯等待 `[29]` 重试成功；实际发生 4 次 `organize`（包含失败请求），运行 `counts.modelCalls` 与 `extract + recheck + organize` 实测调用数完全相等。
- **内容修复保留**：既有“详解数字无原文”用例仍执行三次带本地反馈的整理，并由 `repairOrganized` 回退为事实句后发布；该兜底只发生在内容/结构未通过路径，不进入输出受限或不可恢复错误路径。
- **脱敏**：既有整理阶段未知异常用例继续断言只出现 `上游未提供可安全识别的原因`，普通中文原句、密钥、提示词和签名 URL 在运行消息与错误列表中均为 0 次。

命令结果：

- `node scripts/live-mixcut-port/run-tests.mjs scripts/viral-selling-points.test.ts scripts/viral-comparisons.test.ts` → `2/2 通过`（卖点 12s、对照 7s）。
- `npm run typecheck` → 通过，无输出错误。
- `npx eslint lib/live-mixcut/viral/selling-points.ts scripts/viral-selling-points.test.ts` → 通过，0 error、0 warning。
- `git diff --check` → 通过，无空白错误。

### PR #13 合并前复验

回环模拟响应先返回缺少事实编号的分组，再返回完整分组。测试确认后续请求收到指明 `factIds` 的本地反馈，最终发布的一组卖点保留了全部五条事实与原文，即使拼接后超过 2,000 字。
