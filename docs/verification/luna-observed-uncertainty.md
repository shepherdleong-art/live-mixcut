# Luna observed uncertainty reconciliation

日期：2026-11-17

## 诊断

Run 10 的真实端点在语义上是有界的，但模型报告的不确定区间与观察段相差一个 0.10 秒抽帧刻度：

- S03 tail：报告 `8.703–8.903s`，观察 uncertain 段 `8.703–8.803s`，前侧 formal 结束于 `8.703s`，后侧 release 始于 `8.803s`。
- S01 tail：报告 `7.700–7.900s`，观察 uncertain 段 `7.703–7.903s`，前侧 formal 结束于 `7.703s`，后侧 release 始于 `7.903s`。

解析器此前要求报告区间与观察段逐微秒相等，因此把两条真实有界端点误判为缺失。

## 修复

- 报告的 uncertainty 区间保留用于审计和单个复核窗口约束；实际合成端点使用观察到的 uncertain 段边界。
- 观察段必须被有序、正确且相邻的清晰状态夹住：tail 为 `formal → uncertain → release`，head 为 `setup → uncertain → formal`。
- 不确定观察段两端 `±0.10s` 内都必须有密集、非 `contextOnly` 证据。
- 报告区间可以比观察段宽一个量化刻度，但观察段必须完整落在报告区间内；两者都写入 warning/correction。
- 直接 `trim`/`keep_edge` 落在不确定段内仍视为语义矛盾，不进入自动合成。
- 方法版本升级为 `luna-boundary-parser/5`、`formula-luna-binding-final/5`。

## Run 10 回放结果

- S03：tail `8.703s`，精确 `1.000–7.703s`，渲染 `1.000–7.680s`。
- S01：tail `7.703s`，精确 `1.000–6.703s`，渲染 `1.000–6.680s`。
- Run 08 的 S03/S04 一致不确定事实保持原结果；Run 09 的矛盾 `trim` 仍 fail closed。

## 验证

聚焦矩阵 `11/11` 通过；`npm run typecheck` 与定向 ESLint 通过。生产构建完成了 Next.js 编译、类型检查和静态页面生成，但在包装资源同步阶段因该 worktree 缺少打包依赖目录 `node_modules` 而停止；这是隔离 worktree 环境问题，不是本次逻辑改动。

这是 Run 10 真实阶段事实的确定性重放，不是新的 provider 调用，也不是人工切点验收。
