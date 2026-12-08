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
