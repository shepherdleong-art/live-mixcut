Status: ready-for-agent
Execution: resolved
Blocked by: none

# 对比 10 张和 40 张
- [x] 固定抽帧，实测两组，同一公司 DeepSeek。
- [x] 记录阶段耗时、重试和短片限制。
- [x] 核对 30 对答案并提供可检查的结果。

## Comments

同批 30 条均有至少 72 帧，取 10 和 40 张均无重复时间点。DeepSeek-V4-1-Flash-OpenAi 实际成功 60 次，40 张另有 B0034、B0018、B0074 三次 120 秒超时后重试成功。实测 546159 和 861638 ms。27 对没有重试的素材平均 40.77 和 48.52 秒。按 reference.tsv 与随机换序判分，两组均通过 29/30，关键变化 10/10。输出位于 outputs/vg30/counts，已检查报告 1500 张图的链接、筛选结果、评分和耗时 CSV 行数。此次只测分图画面分析，未改工作台生产逻辑。
