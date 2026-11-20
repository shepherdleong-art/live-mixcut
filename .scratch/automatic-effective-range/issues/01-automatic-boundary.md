Status: ready-for-agent
Execution: resolved

# 实施自动有效片段规则

- [x] 确定性口令边界与默认裁剪、短素材和无效时间处理
- [x] 非口播声音识别、已有缓存本地应用、取消与输入校验
- [x] 素材视图、生成快照、口播排时间遵守同一硬边界
- [x] 保留人工拖动、实时预览、保存及历史快照
- [x] 相关回归、类型检查、构建和浏览器验证

## Comments

用户已明确授权此规则；它替代 ADR-0006 中视觉边界及不固定裁剪的约定，ADR-0007 人工优先继续有效。

2026-11-16 完成。13 个针对性测试文件分轮通过，包含 300 条并发处理、取消后的迟到 ASR、人工及自动边界对片尾续放的约束。类型检查、相关文件 ESLint、git diff --check 通过。

最终独立生产构建于 2026-11-16 02:43:05 UTC 完成；生产浏览器验收于 02:44:50 UTC 通过。当前运行桌面未替换，完整退出并重新运行 start-desktop.cmd 会按源码戳自动构建加载新版。

详细证据：docs/verification/automatic-effective-range.md；outputs/verification/automatic-effective-range/ui/result.json 与截图。未调用真实收费模型，未修改实际素材或真实数据库。
