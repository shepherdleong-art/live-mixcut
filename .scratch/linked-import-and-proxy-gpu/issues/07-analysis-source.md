Status: ready-for-agent
Execution: resolved
Blocked by: 无

# 07 · 素材分析按条取得可用代理

让已生成的代理立即参与分析，缺代理时等待对应原片，避免整批阻塞。独立于 GPU 转码加速实施。

## 验收条件

- [x] 已有结果先复用。需要新证据时核验原片身份、版本、代理关联及可读性，拒绝错误、损坏或半成品。兼容历史托管来源和符合条件的低分辨率直放素材。
- [x] 显式分析和已有代理队列共用准备任务。一条就绪即可开始分析，重复请求不会生成两份代理，等待时不占用模型额度。
- [x] 准备中、等待用户开启、失败和模型调用中可区分。代理关闭或缺失时给出明确操作，不能静默解码 4K 原片或修改批次偏好。
- [x] 覆盖停止、单条失败、重试、重新链接及分析过程中更换文件。其他素材继续，已成功结果保留，停止后不再发起新模型调用。
- [x] 通过隔离的真实批次和可控分析服务验证以上行为。按新用途更新术语表及 ADR-0006 的相关限制，保留正式选片与导出边界。

[所属规格](../spec.md)

## Comments

### 2026-12-16 · t07/analysis-source

- 从集成分支同步领取状态，已合入集成 tip `a17b424`。分步提交 `876dd9f`、`886906c`、`da17992`。store 已有 probeVideoMedia 导入，轻量直放复用已核验的原片探测结果。
- 在真实 SQLite 批次通过 organizeFormulaMaterialNotes 与可控服务验收。红灯复现未开启代理仍把 MOV 原片送入模型、损坏成品仍标为 ready。修复后未开启时零调用，有已登记成品时即使关闭也复用。队列暂停期间轻量素材先完成，停止后放行不新增调用，继续只补缺项，同一素材只编码一次。
- 覆盖托管来源、原路径来源、代理损坏和模型调用中换原片或换代理。拒绝迟到结果，同批成功项保留。真实重命名、重新链接及单条重试后读取按新文件名登记的成品。准备、等待开启、失败和模型调用状态见进度与分析面板。
- 双根 LIVE_MIXCUT_DATA_ROOT、CREATIVE_STUDIO_DATA_ROOT 指向临时目录并核验数据库位置。通过 scripts 目录下五组 live-mixcut- 测试：material-analysis、material-analysis-concurrency（300 条 79.2 秒，峰值 7 路）、material-speech、luna-material-orchestration、preview-proxy。桌面构建后全量 tsc --noEmit 与 git diff --check 通过。
- 更新 GLOSSARY 和 ADR-0006。正式选片、渲染、导出与保留原声继续读取原片。跨时间轴映射、完整证据及成片精度验收留给 08、09。

### 2026-12-16 · codex/linkedreview 评审修复

在真实 SQLite 批次暂停代理队列，限制并发为 1，有声 MOV 的画面和语音共用代理。修复前后续直放素材没有进入模型。现在每个等待任务都让出调度名额，代理仍只入队一次。live-mixcut-material-speech 使用独立模拟识别端点，新用例及原四路并发、429 降速通过。live-mixcut-material-analysis 停止、继续及换源回归通过。

基于集成 2e5306f。加载应用前将 LIVE_MIXCUT_DATA_ROOT 和 CREATIVE_STUDIO_DATA_ROOT 指向工作树内临时目录，数据库用例核对临时库路径。桌面构建及全量 TypeScript 检查通过。

live-mixcut-material-analysis-concurrency 首轮 429 重试峰值实测 1，断言要求 2。未改测试或代码，独立复跑通过，300 条耗时 58.613 秒，峰值 6 路。
