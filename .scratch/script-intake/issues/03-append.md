Status: ready-for-agent
Execution: claimed
Blocked by: 01

# 03 实现整批追加、重试与旧稿状态保留

依据 [功能规格](../spec.md)。

两个入口共用一次提交。检查 `lib/live-mixcut/formula/` 下的 `collection-store.ts`、`import-store.ts`、`settings-store.ts`、`selection-rules.ts`、`script-review.ts`。当前确认会切换 scriptsSessionId，审稿选择会过期并回到全选各一份。用隔离 SQLite 库对照追加前后的有效状态，按项目修订机制保留关联。

校验任务、批次、编辑权限、输入版本、字段及提交大小。每次确认有稳定请求标识，区分网络重试与用户主动再次添加。事务内完成追加。旧预览待处理或其他页面修改时，给出可恢复的冲突提示，保留本次输入。

## 验收条件

- [ ] 空批次能添加，已有三条时先只勾选第 1、3 条，份数 2、1。追加后旧标识、文案修订、勾选、份数、设置、逐句映射与手工指定不丢失。
- [ ] 同一请求双击或重试只生效一次，复用标识却改变内容须拒绝。相同标题的两次独立录入都保留。
- [ ] 中途异常整批回滚，过期版本或冻结批次不能写。重开可读，旧历史和成片未改动。

## Comments
