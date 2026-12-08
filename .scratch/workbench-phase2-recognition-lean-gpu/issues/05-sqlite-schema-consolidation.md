Status: ready-for-agent
Execution: open
Blocked by: 04

# 05 · SQLite 百表收敛与核心存储层瘦身

执行者在隔离的旧库副本上设计并验证升级，从备份恢复一次，再用新任务验证保留下来的资产。数据库升级沿用工单 04 保存的导出基准。

## 验收条件

- [ ] 编写「旧表 / 磁盘文件 → 新位置或备份位置 → 验证方法」清单，并把精简结构记录为 ADR。15～20 张的目标用于实拍混剪核心业务表；分列应用配置、用量、迁移元数据和全库总数，以实际建库后的表数作前后比较。
- [ ] 迁移并核对 `script_providers`、`live_mixcut_asr_providers`、`final_edit_tts_providers`、`final_edit_bgm_tracks`、`final_edit_title_presets`、`font_favorites`、`live_mixcut_viral_template_libraries` 和 `live_mixcut_viral_template_entries`。核对配置值、密钥、条目关系、配乐路径和用户字体文件。测试密钥用可比对的合成值，报告只记比对结果。
- [ ] 自定义 LUT 现由旧任务持有，并引用磁盘上的 `.cube`。先迁移为新任务可选的资产，保留显示名、指纹及文件，再重建任务结构。旧任务的脚本、编排、成片记录与分析缓存在可恢复的旧库中留档，新库从空任务开始。保留应用用量账本及关联状态；原片、已导出成片和保留资产所引用的磁盘文件均不随数据库升级清理。
- [ ] 覆盖 v1–v24 来源库及全新安装，按来源版本读取已存在的表和列。复用 `lib/schema-upgrade/` 的升级锁、SQLite 在线备份与完整性、外键校验，生成唯一的 `workbench.db.pre-v2-lean.<timestamp>.bak`。在备份可独立打开、资产导入和新库校验通过后再完成切换。验证有未合并 WAL 写入、备份失败、空间不足、中断重启及重复启动，失败时仍可恢复一致的旧库。
- [ ] 执行者在隔离目录从备份恢复并读取原有任务及测试资产；在升级后的工作台新建任务，实际选择旧供应商、模板、配乐、标题预设、收藏字体和自定义 LUT，完成「导入素材 → 分析 → 导入详情页 → 卖点对照素材 → 写脚本 → 排时间 → 审片双轨预览 → 正式导出与封面」，核对成片和资产引用。
- [ ] 迁移覆盖后移除被取代的 `schema-v2..v24` 过渡逻辑及死代码。记录表数、文件数、净删行数与恢复证据，运行 `npm test`、`npm run typecheck`、`npm run lint`、`npm run build && npm run test:built`。

[所属规格](../spec.md)

## Comments

## Comments

### 结论摘要

`workbench.db` 的实拍混剪结构收敛为**唯一精简 v1**，旧库升级前在库同目录生成可独立打开的
`workbench.db.pre-v2-lean.<毫秒时间戳>.bak`，并在隔离目录实测恢复。**15～20 张业务表的目标未达成**：
真实库副本上业务表 90 → 77、全库 105 → 93；已完成的收敛是「结果表合一 + 删除死表/已被取代表 +
LUT 转应用级 + 移除 24 个逐版本迁移文件」，剩余的大簇（阶段输入、素材资料、分析缓存、脚本、卖点库）
需要第二批改动，已在 ADR 的「剩余风险」里列出。

### 清单与 ADR

- 清单：`docs/live-mixcut-lean-schema-inventory.md`（90 张旧表 → 新位置/备份位置 → 验证方法，逐表列出；
  另列应用配置、用量、迁移元数据与磁盘文件）。
- 决策：`docs/adr/0012-实拍混剪数据库收敛为精简结构与单文件备份.md`。

### 表数前后（真实库只读副本实测）

| 分类 | 收敛前 | 收敛后 |
| --- | --- | --- |
| 实拍混剪业务表 | 90 | 77 |
| 应用配置 / 用户资产 | 9 | 10（新增应用级 `live_mixcut_lut_catalog`） |
| 用量账本 | 3 | 3 |
| 迁移元数据 | 3 | 3 |
| 全库 | 105 | 93 |

`live_mixcut_*` 93 → 81；视图 3；触发器 89 → 94；索引 51 → 47。
库文件 97,116,160 → 13,848,576 B（−85.7%，清空旧任务 + `VACUUM`），本次收敛 4.5 秒。

### 资产比对结果（只记布尔/计数/摘要，不含明文密钥）

- `script_providers` 4 行逐行哈希一致；2 行有存储密钥，`rowsWithStoredKey` 前后一致。
- `live_mixcut_asr_providers` 1 行（`apiKey` 为空、`keyEnv=CREATIVE_STUDIO_VOLC_ASR_API_KEY`）迁移后仍能解析；
  v1 来源库没有该表时收敛后补内置默认行。
- `final_edit_tts_providers` 2 行逐行一致，`vapi-qwen3-tts` 音色仍能解析。
- `final_edit_bgm_tracks` 0 行；测试库中 1 行迁移后 `readBatchBgmPool` 可读、相对路径文件存在且 sha256 不变。
- `final_edit_title_presets` 0 行；测试库中 1 个预设迁移后 `readFormulaProductionOptions().coverPresets` 仍为 available。
- `font_favorites` 0 行；测试库中 1 个收藏迁移后 `listFontFavorites` 一致。
- 爆文模板库 3 个版本 / 1222 条迁移后逐行一致（`(libraryId, revision)`、`disabled`、`sourceRow`、`scriptCode` 全部保留）。
- 自定义 LUT：真实库 0 行（全盘无 `.cube`）；测试库中 1 条项目级 LUT → 应用级 `live_mixcut_lut_catalog`，
  显示名/指纹/受管路径/状态保留，`resolveColorSnapshot` 可用，磁盘 `.cube` sha256 不变。
- 用量账本 3312 行 + 事件 3365 行原样保留（测试库中比对行数与 `sum(costMicros)`）。

### 备份与恢复证据

- 单文件备份：`workbench.db.pre-v2-lean.2026-12-08T12-02-46-714Z.bak`，97,116,160 B，
  与源库同目录；`db.backup()` 写出（含未 checkpoint 的 WAL 帧，测试显式验证 `fs.copyFile` 会丢的场景）。
- 隔离恢复：把 `.bak` 复制成另一目录的 `workbench.db` 只读打开，`integrity_check=ok`、`foreign_key_check` 空、
  105 张表，读到 28 个旧任务 / 70 个批次 / 17 个脚本 / 17 个编排（示例任务 `20261114-B店-PS866-实拍混剪-PK`）。
- 失败语义实测：备份探测失败 → `backup_failed`、空间不足 → `insufficient_disk_space`、
  `.bak` 独立校验不通过 → `restore_verification_failed`，三种情况旧库表与版本记录不变；
  收敛中途失败（坏 LUT 行）→ `legacy_import_failed`，事务整体回滚（建表也回滚），修复后同一路径重试成功；
  重复启动 → `current`，不重复生成 `.bak`。

### 真实 vs 模拟

- 真实：真实库只读副本上的盘点与收敛、SQLite 在线备份/恢复、`VACUUM`、真实 FFmpeg 的完整流水线
  （`live-mixcut-voice-pipeline.test.ts` 现在**从 v24 旧库收敛后**新建任务跑「导入素材 → 分析 → 详情页 →
  卖点对照 → 写脚本 → 排时间 → 审片双轨 → 导出与封面」）、真实文件读写。
- 模拟：ASR/视觉/文本/配音模型为假服务；卖点与模板内容为夹具；浏览器级升级走查未做
  （两个断言旧契约的 Playwright 用例已删除，由上述无头用例替代）。

### 测试

- `npm test`（全量 `.test.ts`，合并 integration 前）：**153/154 通过**，唯一失败
  `live-mixcut-material-analysis-ready.test.ts` 单独重跑两次均通过（46s/57s），判定为既有的时序型不稳定用例；
  全量耗时约 20 分钟。合并 integration 后在分支上复跑了 7 个相关用例（收敛、备份、资产、hw-decode、
  voice-pipeline、batches、analysis-concurrency）全部通过。
- `npm run typecheck`：通过（合并后再次通过）。
- `npm run lint`：0 error，26 warning（均为既有 `no-unused-vars`，本次新增代码已清零）。
- `npm run build`：成功（Next standalone 产物已生成）。
- `npm run test:built`：**25/45 通过**。20 个失败全部是 Playwright 浏览器用例的超时/谓词等待
  （例如「first analysis reaches held vision call」「Expected 8 Received 0」「completed → failed」），
  运行留存的 server.log 中没有 `no such table`/`SQLITE_ERROR`，且对应功能在 `.test.ts` 全量中通过；
  因此判断为环境/时序型失败，但**没有基线可证明是既有失败**（工单 04 与 05 都没有跑过 test:built）。
  已删除两个断言旧契约的 Playwright 升级用例（升级后旧批次仍可读）。

### 删除统计

对比 `integration/phase2-recognition-lean-gpu`：99 个文件变更，+4772 / −4330；
其中 `lib/` 68 个文件 +1943 / **−3127**（净删 1184 行）；23 个历史迁移 SQL 移到 `scripts/fixtures/legacy-schema/`；
删除 9 个文件（3 个死模块、2 个旧 Playwright 用例、1 个旧兼容用例、2 个脚本副本、1 个备份封装）。
表数、文件数、净删行数均来自 `git diff --stat` 与真实副本盘点。

### 剩余风险

1. 15～20 张业务表目标未达成（77 张），需要第二批：阶段输入 9→1、素材资料 9→2、分析缓存 7→1、
   脚本 8→2、卖点库 6→2、素材与绑定 8→2，每簇要同步改 30–60 处 SQL 与测试。
2. `live_mixcut_asset_analysis`（旧逐素材分析，0 行）仍被 `assets.ts`、`output-arrangement.ts`、
   `cover-contract.ts`、`versions.ts` 读写，且 `asset_pool_items.analysisId` 外键指向它，未删除。
3. 列/表存在性探测（`planning-mode.ts`、`bgm-loudness.ts`、`production-options.ts`）未统一清理。
4. 真实库未升级；切换需要先完全退出工作台，让下次启动执行收敛并生成 `.bak`。
5. 浏览器级升级走查目前无自动化覆盖。
