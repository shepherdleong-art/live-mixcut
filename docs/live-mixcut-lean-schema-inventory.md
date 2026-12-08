# 实拍混剪数据库收敛清单：旧表 / 磁盘文件 → 新位置 → 验证方法

配套决策：[ADR-0012](adr/0012-实拍混剪数据库收敛为精简结构与单文件备份.md)。
数据来自 2026-12-08 本机真实库 `I:\LiveMixcutData\data\workbench.db`（97,116,160 B，`journal_mode=wal`）
的**只读副本**盘点（`scripts/live-mixcut-schema-inventory.mjs`），以及 `scripts/fixtures/legacy-schema/`
回放 v1–v24 得到的结构并集。真实数字来自副本上的演练：
`node scripts/live-mixcut-schema-restore-drill.mjs <副本> <工作目录>`（见 `outputs/verification/05-schema-lean/drill.json`）。

## 计数口径

| 分类 | 收敛前 | 收敛后 | 说明 |
| --- | --- | --- | --- |
| 实拍混剪业务表 | 90 | 77 | 目标 15～20 张**未达成**，见 ADR「剩余风险」 |
| 应用配置 / 用户资产表 | 9 | 10 | `script_providers`、`live_mixcut_asr_providers`、`final_edit_tts_providers`、`final_edit_bgm_tracks`、`final_edit_title_presets`、`font_favorites`、`live_mixcut_viral_template_libraries`、`..._entries`、`job_logs` + 新增 `live_mixcut_lut_catalog` |
| 用量账本 | 3 | 3 | `usage_ledger`、`usage_call_events`、`usage_backfill_state` |
| 迁移元数据 | 3 | 3 | `app_schema_migrations`、`live_mixcut_schema_migrations`、`usage_schema_migrations` |
| **全库表数** | **105** | **93** | 105 − 11（合并）+ 1（合并表）− 2（死表）− 3（v24 已取代）+ 3（应用级 LUT 换项目级）±0 |

> 90 → 77 = −13；全库 105 → 93。收敛后 `live_mixcut_*` 表由 93 张降为 81 张。
> 视图 3；触发器 89 → 94（合并表补回 owner/restrict/immutable）；索引 51 → 47。
> 库文件 97,116,160 → 13,848,576 B（−85.7%，主要是清空旧任务 + `VACUUM`），本次演练耗时 4.5 秒，
> 单文件备份 97,116,160 B 保留全部旧任务（28 任务 / 70 批次 / 17 脚本 / 17 编排）。

## 旧表清单

写「保留（同名新结构）」的表在新库里保留结构与同名，但**旧任务行不迁移**：升级时清空，
只留在 `workbench.db.pre-v2-lean.<timestamp>.bak`。这样新库从「没有任务」开始，
而表结构仍是现行流水线需要的。

| 旧表 | 收敛前行数 | 新位置 / 备份位置 | 验证方法 |
| --- | --- | --- | --- |
| `live_mixcut_allocation_runs` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_artifacts` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_asset_analysis` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_asset_analysis_requests` | 0 | 删除（零代码引用） | `.bak` 中仍可读；新库 `DROP` |
| `live_mixcut_asset_exclusions` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_asset_filmstrips` | 192 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_asset_pool_items` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_asset_preview_proxies` | 690 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_asset_sources` | 1235 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_assets` | 1220 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_audio_loudness` | 118 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_batch_preview_proxy_settings` | 16 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_asset_bindings` | 2504 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_asset_ranges` | 81 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_audio_mapping_results` | 0 | `live_mixcut_stage_results`（合并） | 同一 `stageId` 读写、owner/restrict 触发器、阶段用例 |
| `live_mixcut_formula_audio_mapping_stages` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_collections` | 51 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_disabled_materials` | 6 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_execution_checks` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_execution_results` | 0 | `live_mixcut_stage_results`（合并） | 同一 `stageId` 读写、owner/restrict 触发器、阶段用例 |
| `live_mixcut_formula_external_narrations` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_generation_outputs` | 17 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_generation_requests` | 1 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_import_sessions` | 6 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_input_revisions` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_judgment_results` | 17 | `live_mixcut_stage_results`（合并） | 同一 `stageId` 读写、owner/restrict 触发器、阶段用例 |
| `live_mixcut_formula_judgment_stages` | 17 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_judgments` | 17 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_luna_binding_decisions` | 812 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_luna_stage_cache` | 928 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_manual_audio_inputs` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_manual_media` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_manual_speech` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_material_analysis` | 1002 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_material_detail_versions` | 13 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_material_folder_classifications` | 2234 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_material_folder_sets` | 2245 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_material_folders` | 4232 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_material_organize_runs` | 40 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_material_profiles` | 4120 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_material_speech_references` | 949 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_material_voice_versions` | 4009 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_narration_results` | 0 | `live_mixcut_stage_results`（合并） | 同一 `stageId` 读写、owner/restrict 触发器、阶段用例 |
| `live_mixcut_formula_narration_stages` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_output_versions` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_replacement_hints` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_reselections` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_schedule_execution_checks` | 29 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_schedule_execution_results` | 17 | `live_mixcut_stage_results`（合并） | 同一 `stageId` 读写、owner/restrict 触发器、阶段用例 |
| `live_mixcut_formula_schedule_manual_media` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_schedule_output_versions` | 28 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_schedule_results` | 28 | `live_mixcut_stage_results`（合并） | 同一 `stageId` 读写、owner/restrict 触发器、阶段用例 |
| `live_mixcut_formula_schedule_stages` | 32 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_script_line_maps` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_selection_results` | 17 | `live_mixcut_stage_results`（合并） | 同一 `stageId` 读写、owner/restrict 触发器、阶段用例 |
| `live_mixcut_formula_selection_rules` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_settings` | 2 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_source_speech_cache` | 818 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_speech_results` | 9 | `live_mixcut_stage_results`（合并） | 同一 `stageId` 读写、owner/restrict 触发器、阶段用例 |
| `live_mixcut_formula_speech_stages` | 9 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_stages` | 17 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_timeline_results` | 0 | `live_mixcut_stage_results`（合并） | 同一 `stageId` 读写、owner/restrict 触发器、阶段用例 |
| `live_mixcut_formula_timeline_stages` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_voice_narration_results` | 16 | `live_mixcut_stage_results`（合并） | 同一 `stageId` 读写、owner/restrict 触发器、阶段用例 |
| `live_mixcut_formula_voice_narration_stages` | 17 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_formula_voice_results` | 17 | `live_mixcut_stage_results`（合并） | 同一 `stageId` 读写、owner/restrict 触发器、阶段用例 |
| `live_mixcut_formula_voice_stages` | 17 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_luts` | 0 | `live_mixcut_lut_catalog`（应用级） | 显示名/指纹/路径逐行比对 + 新任务选用 |
| `live_mixcut_output_plans` | 17 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_output_versions` | 28 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_production_versions` | 1 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_productions` | 70 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_projects` | 28 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_script_narrations` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_script_snapshots` | 17 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_scripts` | 17 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_task_attempts` | 141 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_tasks` | 155 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_viral_comparisons` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_viral_confirmations` | 2 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_viral_detail_images` | 6 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_viral_extract_runs` | 8 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_viral_point_filter_cache` | 0 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_viral_rankings` | 41 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_viral_script_edits` | 0 | 删除（零代码引用） | `.bak` 中仍可读；新库 `DROP` |
| `live_mixcut_viral_scripts` | 88 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_viral_selling_point_libraries` | 4 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_viral_selling_points` | 46 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_viral_template_style_cache` | 66 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |
| `live_mixcut_viral_write_runs` | 6 | 保留（同名新结构） | 结构自检 + 旧行清空（备份留档） |

磁盘文件与应用级配置：

| 磁盘文件 / 配置 | 新位置或备份位置 | 验证方法 |
| --- | --- | --- |
| 原片与链接素材（`storage/live-mixcut/media`、外接盘原路径） | 原地不动 | 升级前后 sha256 清单一致；正式导出前 `export-preflight` 重新核验 |
| 预览代理（原片同目录 `proxy/`） | 原地不动 | 升级前后文件数与首末帧指纹一致 |
| 已导出成片与封面（`storage/live-mixcut/exports`） | 原地不动 | 升级前后文件数与 sha256 一致 |
| 自定义 LUT `.cube`（`storage/luts/**`） | 原地不动，数据库只搬索引 | 升级前后 sha256 一致；`resolveColorSnapshot` 可解析 |
| 配乐（`storage/bgm/**`） | 原地不动 | `readBatchBgmPool` 路径仍存在 |
| 用户字体（`storage/packaging/fonts/**`） | 原地不动 | 目录文件数与 sha256 清单一致 |
| `script_providers` / `final_edit_*` / `font_favorites` | 应用核心表，原样保留 | 升级前后逐行哈希一致（密钥只比布尔与摘要） |
| `usage_*` 账本 | 原样保留 | 行数、`sum(costMicros)`、分类与时间范围前后一致 |
| `data/live-mixcut-preferences.json` | 原地不动 | 文件仍存在 |
| 旧任务/脚本/编排/成片记录/分析缓存 | 只在 `workbench.db.pre-v2-lean.<timestamp>.bak` | 隔离目录打开 `.bak` 读旧任务 |
| `outputs/verification/05-schema-lean/*` | 新增证据 | 本单报告引用 |

## 应用核心与用量（不在上面 90 张内）

| 表 | 新位置 | 验证方法 |
| --- | --- | --- |
| `script_providers` | 原样保留 | 升级前后逐行哈希一致；密钥只比「是否为空 + 摘要」 |
| `final_edit_tts_providers` / `final_edit_bgm_tracks` / `final_edit_title_presets` / `font_favorites` | 原样保留 | 逐行哈希一致；`readFormulaProductionOptions` / `readBatchBgmPool` / `listFontFavorites` 仍可用 |
| `job_logs` | 原样保留 | 行数不变 |
| `usage_ledger` / `usage_call_events` / `usage_backfill_state` | 原样保留 | 行数、`sum(costMicros)`、分类、时间范围前后一致 |

## 证据文件

- `outputs/verification/05-schema-lean/before.json`：收敛前 105 张表的行数与资产指纹（密钥只出布尔/摘要）。
- `outputs/verification/05-schema-lean/drill.json`：真实库副本上的收敛 + 隔离恢复结果。
- `outputs/verification/05-schema-lean/inventory-tables.md`：本文件的表格源。
- `scripts/live-mixcut-schema-compaction.test.ts`：v1–v24 来源 + 备份恢复 + 失败回滚 + 重复启动。
- `scripts/live-mixcut-lean-assets.test.ts`：供应商、模板、配乐、预设、字体、自定义 LUT 迁移后可用。
- `scripts/live-mixcut-schema-backup.test.ts`：单文件 `.bak`、未合并 WAL、唯一命名、空间不足、中断清理。
- `scripts/live-mixcut-voice-pipeline.test.ts`：从 v24 旧库收敛后，用新任务跑完整流水线（真实 FFmpeg，假 ASR/AI/TTS）。
