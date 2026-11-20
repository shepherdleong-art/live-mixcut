Status: ready-for-agent
Execution: resolved

# 同素材三种输入对照

- [x] 确认 Gemini 3.8 Flash 配置和三种输入可用性
- [x] 选取现有素材，固定来源、独立参考与原声依据
- [x] 跑完三种输入并保存脱敏请求、原始响应、耗时与用量
- [x] 对比入点/出点及目标用途，生成可复核报告

## Comments

2026-11-16：用户授权开展真实素材小样本比较，先隔离评估，不修改生产分析行为。

2026-11-16：完成 7 条 × 3 组首轮对照和 2 条 × 3 组复测。B 为实际原声音轨，不是 ASR 文字。以响应 modelVersion 校验版本，发现并排除 3 条 3.1-flash-lite-05-2026 响应；纳入的 27 条响应均回报 gemini-3.8-flash。该字段不能独立证明第三方网关的底层模型身份。无明确促销正例，报告不声称测出促销召回率。

证据：`outputs/verification/gemini-material-input-comparison/report.md`、`index.html`、`summary.json`、`comparison.csv`、`selected-results.json`、`selected-results-repeat1.json`。`references.json` 在首次推理前固定，哈希按 UTF-8/LF 文本核对通过。`artifact-verification.json`：21 组首轮、6 组复测、235 个媒体哈希、7 个原始文件状态、密钥无泄漏、页面脚本语法均通过。浏览器播放检查受 Playwright 进程权限及内置浏览器 file 协议限制未完成，报告中明确注明；未绕过限制。

结论：原声补足钩子和痛点分类；视频对 S01 的收机动作识别有提升，S02 的视频出点复测变化 0.92 秒，尚不足以替代人工确认。生产代码、配置、素材缓存和人工范围均未由本实验修改。
