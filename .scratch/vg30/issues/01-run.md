Status: ready-for-agent
Execution: resolved
Blocked by: none

# 运行两组对照并复核
- [x] 固定样本，隔离素材和分析输出。
- [x] 两组实测，记录耗时和失败。
- [x] 结合独立画面核对质量，输出结果与局限。

## Comments

2026-12-17 用户了解传输方式后要求继续。公司 DeepSeek-V4-1-Flash-OpenAi 实际响应 45 次，零失败重试。全量 559366 ms，通过 28/30。分层初筛 128322 ms，12 条精看 281551 ms，合计 409873 ms，通过 24/30。初始人工计数误写 9 条，核对原 reference.tsv 有 10 条关键变化，按原表全部计入，分别通过 9 和 8 条。按 order.json 随机换序后在 marks.tsv 记录判分，score.mjs 恢复组名。outputs/vg30/results.html、scores.csv、metrics.json、run.jsonl 已核验，30 行、所有引用路径及 5 种筛选结果通过检查。仅比较画面理解，未修改正式批次或默认设置。

已用 prep.mjs 固定 30 条，复用 11 条代理并在 outputs/vg30/video 单独生成 19 条。reference.mjs 生成 6 张核对图和两条长片的加密图，reference.tsv 按随机顺序预先记录画面及 9 条动作。local.mjs 禁用网络，在调用模型之前停止。本地准备全量 1301 张、42.098 秒，初筛 3 张、21.844 秒，不含精看。report.mjs 生成 outputs/vg30/review.html。在线实验需要明确同意 COS 与公司 DeepSeek 传输。
