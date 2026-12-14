Status: ready-for-agent
Execution: resolved
Blocked by: 无

- [x] 复现批次 2 的重复，区分主镜头与补镜。
- [x] 分配时考虑同批其他成片和不同句子的特定需求，补镜避开同片已用和相邻原片。
- [x] 验证口播、人工指定、有效片段、缺镜和可复现性。用原有审片统计对比三条成片。

## Comments

2026-12-13 从批次 2 的当前成片按审片页 buildVideoUsage 复核。三条成片 24 段画面，16 份原片，5 份重复，共复用 8 次。13 段区间相交，重复使用的源时长合计 11.92 秒。M1、M23、M24、M25、M27 各出现 2、2、3、2、4 次。脚本 2 播放 M27 1.00–3.52 秒后，补镜又播放了它的 1.00–2.00 秒。原规则将 7 句材质和纹理文案都约束在 4 个纹理近景上，合计只有 8.48 秒。补镜也会先取模型相关列表内已用的文件。

改动覆盖旧稿自动备用镜头、新稿勾选生成、跨片补镜、相同原片取段和连续触摸的动作起点。优先满足候选较少的句子。纹理仍要有纹理近景，手感和一般材质可选有接触动作的相关镜头。可选生活场景只用于旧 AI 稿相邻的同类客厅空镜，不影响明确指定和导入顺序。

在只读数据库的内存副本中，使用保存的原始公式、素材分析、相关镜头判断及实际声音，调用 recoverAutomaticDetails、selectFormulaOutputV2、buildFormulaSchedulingMaterials、assignFormulaVoice 和 buildFormulaSchedulePlan，按 buildVideoUsage 汇总。三条重排后为 21 段、21 份、0 次复用、0 段区间重叠。重复计算结果一致，原声与配音文本、源入出点相同。M61 的取段从 0.28–1.92 秒调整到 1.76–3.40 秒。脚本 3 的第二段改为 M43，与相邻空镜形成区别。对照页位于 outputs/verification/ps838-batch-usage/PS838-批次2选镜对照.html，45 张原片截帧均已检查加载。

类型检查、修改文件 ESLint、git diff --check 通过。scripts/live-mixcut-port/run-tests.mjs 覆盖 live-mixcut-automatic-detail-shots、live-mixcut-scheduling、live-mixcut-scheduling-hard-range、viral-planner、live-mixcut-voice-pipeline、live-mixcut-generation、live-mixcut-generation-boundary-snapshot-v2、viral-schedule、viral-review-confirm 和 viral-review-edit。最终生产构建通过，基于本地模型夹具的 independent-single-output、viral-review-confirm 两项浏览器回归通过。实拍批次未重跑外部模型、未重新导出、未写回。
