# 01: 新增「氛围开头」并贯通素材资料

**What to build:** 剪辑师可以把普通产品展示、空间氛围和人物状态归入「氛围开头」，在八类文件夹中浏览、纠错，并让写文案和 AI 配镜看到这一用途。旧素材在显式分析后可按已有观察补归类，不需要重新抽帧或识别原声。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Execution:** resolved

依据：[实施规格](../spec.md)。

- [x] 固定用途扩展为钩子开头、痛点开头、口播开头、氛围开头、卖点过程验证、体验过程验证、促销结尾、氛围结尾；全部素材和未分类仍是查询入口，不存成用途。
- [x] 通过追加迁移支持新用途，旧七类、素材身份、用途版本、人工修订、绑定和旧快照完整保留；重复升级不重复写入或改变旧数据。
- [x] 氛围开头允许整体外观、空间氛围、人物状态和产品就位，不要求强冲突、痛点、口播或卖点动作；不新增「空镜开头」平行分类。
- [x] 同一素材可以属于多个用途，文件夹计数、素材总数和配镜权重继续按素材身份去重。
- [x] 旧 AI 用途按新词表补判断；已有画面观察时只调用必要的缓存归类，不重新抽帧、不重新上传媒体、不重新识别原声。
- [x] 已有 assigned 状态不会阻止新词表升级；归类为空、词表外、失败和人工用途仍分别记录。
- [x] 人工勾选、批量替换、撤销及人工明确清空均优先于后续 AI；重试、迟到响应和多窗口竞争不会丢人工修改。
- [x] 现有氛围结尾不被程序批量复制成氛围开头；口播、痛点、促销等没有素材证据时允许为 0，未分类仍可使用。
- [x] 写文案和 AI 排序接收氛围开头用途，但纯计算选片不新增硬过滤、固定加分或首镜独占，文件夹仍不决定镜头位置。
- [x] 原始文件名素材可从显式「分析素材」贯通到八类浏览、人工纠错及实际脚本／配镜输入；导入、刷新和浏览不隐式调用模型。
- [x] 以正式构建、临时真实数据库和可控外部服务完成端到端验收，并通过用途迁移、自动归类、人工优先、批次复制及相关回归、类型检查和静态检查。


## Comments

- 2026-11-14 实施完成，集成分支提交 `fa145f7`（含后续测试修正 `bba4116`、`76d2413`）。
- 八类词表顺序与 id 固定为 `hook_opening, pain_opening, speech_opening, atmosphere_opening, selling_process, experience_process, promo_ending, atmosphere_ending`；不新增「空镜开头」。
- v18 追加迁移重建 `live_mixcut_formula_material_folders` 并原样搬移旧行；`live_mixcut_formula_material_folder_classifications` 增加 `method`（旧行默认 `folders/1`）。
- 归类方法版本 `folders/2`：旧 `assigned/empty/unknown` 不再算完成，显式分析时只发起缓存文字归类，不重新抽帧/上传媒体；人工用途（含人工清空）优先。
- 证据：`scripts/live-mixcut-material-atmosphere-opening.test.ts` 先在 v17 库写入旧七类用途、分类与绑定，再升级 v18，断言用途/绑定保留、八类计数去重、人工优先、旧词表只缓存补归类。`PASS ... 2s`。
- 相关回归：`live-mixcut-material-bindings/details/drop/bulk-undo/auto-classify/folders/view/analysis` 均通过（`material-speech` 与 `material-analysis-concurrency` 的 `3 !== 4` 是 main 上同样存在的基线时序失败，与本票无关）。
- 仍未勾选：写文案/AI 排序在真实端到端中的氛围开头输入、原始文件名完整贯通、正式构建端到端验收，留给票 06。

- 2026-11-14 票 06 完整主线补充验证：桌面原路径登记原始文件名素材（`camera-original.mp4` → 稳定编号 M1）→ 显式分析 → 八类用途（含 atmosphere_opening）→ 文件夹浏览/人工纠错 → `readViralMaterialCatalog` 与写文案快照读到氛围开头；升级/浏览/改分类 0 模型调用。可控测试 `PASS`。真实模型质量仍待用户授权验收。
