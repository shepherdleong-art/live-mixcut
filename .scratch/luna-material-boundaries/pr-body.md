## Summary

有效片段改由一条确定性决策入口产出：人工优先 → 口播走 ASR → 非口播走现场口令 + Luna 两阶段复核。

```text
分析素材（一次点击）
  ├─ 已有人工范围？→ 直接采用，不再为取段调模型
  ├─ 确认是口播 + 合法 ASR 词级时间？
  │     └─ 首个正式词前 0.5s、末个正式词后 0.2s（受零点／已删话语／视频流末尾约束）
  └─ 非口播
        ├─ 两端都有完整现场口令 → 口令之间，零偏移
        ├─ 一端有口令 → 该端用口令，另一端 Luna 内缩
        └─ 无口令 → Luna 4fps 粗定位 → 两端 10fps 独立复核
              ├─ 入点：keep_edge 时 +1s；正时间点直接采用
              └─ 出点：一律 −1s

最终：向内对齐 25fps 完整帧，不足 13 帧 → 需手动设置（不回退整段）
```

```diff
 lib/media-core/
 ├── luna-boundary/          # 契约、采样、提示词、两阶段服务
 │   ├── contracts.ts
 │   ├── sampling.ts         # 4fps 粗定位 + 10fps 端点窗口
 │   ├── prompts.ts
 │   └── service.ts
 └── effective-boundary-policy.ts   # 单端一秒内缩的唯一入口

 lib/live-mixcut/formula/
 ├── effective-boundary-decision.ts # 版本化决策，分离 finalRangeUs / renderRangeUs
 ├── luna-boundary-orchestration.ts # 接入显式分析运行
 ├── material-luna-boundary-store.ts
 └── material-notes.ts              # 阶段状态与失败原因回读
```

## Evidence

- **Before:** ADR-0008 的规则——缺口令的一端从原片起止裁一秒，自动边界不调用视觉复核；回读时本地重算，会覆盖已保存的 Luna 时间。
  **After:** 复核范围决定内缩基准（不是原片首尾），一秒只应用一次，`/6` 后处理把 run 11 从 5/7 补齐到 7/7；重复读、重试不再变短。

  ```text
  run 11（luna-boundary-parser/6）确定性重算，无新增模型调用：
  S01 1.000–6.700   S02 1.000–6.403   S03 2.500–7.803   S04 1.000–4.802
  S05 2.510–6.310   S06 2.080–5.120   S07 1.640–5.400
  自动边界 7/7；人工标签 0 条用于输入
  ```

  ```text
  run 13 真实模型（19 次模型 + 7 次 ASR 全 200，无重试）：
  入点 MAE 0.312s (run 11) → 0.360s (run 12) → 0.103s (run 13)
  出点 MAE 0.304s，5/7 超出 0.15s 容差
  7 条源素材哈希前后一致；生产库哈希前后一致
  ```

  证据见 `docs/verification/luna-08-real-material-validation/`：`metrics.md`、`human-vs-model-run13.md`、
  `real-run/authorized-luna08-20261118-12|13/`、`annotation/`。

## Merge Danger

**Door:** two-way

代码与 schema 都是可回滚的：新增版本化事实表，旧分析按各自版本解释，不重写历史产物。两点需要注意：

- **出点验收尚未通过。** 出点 MAE 0.304s，5/7 超出 0.15s 容差；"出点一律减一秒"在模型已判准正式终点时会多裁（run 13 的 S01 早 0.777s）。合并后新自动边界不应启用为默认，人工设置仍是兜底。
- **人工标签只有 6 条独立范围**（S02 是旧保存范围，不算留出集），MAE 不能外推为普遍精度。Ticket 08 保持 `claimed`。

**Blast Radius:** material

影响素材分析的边界产出、资料回读、生成快照与排时间取段。另含 Luna 08 的两次真实运行证据（约 30 MB 媒体与 JSON）与 117 个此前未推送的提交——`origin/main` 落后本地 34 个提交，本 PR 会把它们一并带进 main。
