Status: ready-for-agent
Execution: resolved
Blocked by: 03, 04

# 06 · 架构瘦身：移除旧自动语义混剪轨道与前两代旧预览代理

**What to build:** 在新双轨预览与单遍包装稳定后，安全清理工作台长期背负的历史双轨代码，显著压缩代码体量与分支复杂度：彻底删除已无前端入口的旧「自动语义混剪（semantic）」轨道（含旧联合分配器、旧语义打分、旧脚本级整段配音分支及渲染/编排/调度中的双轨兼容代码），并彻底移除前两代受控缓存预览代理体系，全仓统一收敛为「编号公式 + 原片旁预览代理」一套主线。

## 验收条件

- [x] 移除旧语义混剪专属模块（分配器、语义匹配、旧阶段调度入口、旧规划模式切换逻辑）及渲染器、编排器、调度器、工作区视图中不再需要的 `semantic` 双轨分支。
- [x] 先迁移素材预览接口对旧缓存的读取，以及成片编辑、审脚本资料仍生成的旧预览 URL。保留素材身份、项目／批次版本归属检查和已有原片旁代理的离线播放。调用方完成切换后再移除前两代受控缓存代理、执行器及无引用路由。
- [x] 清理无引用的旧测试辅助逻辑。用升级前的编号公式批次从素材预览和成片编辑界面点播、拖动同一镜头。覆盖原片在线且只有旧缓存的情形：启用代理时直放免转码原片或按需重建原片旁代理；跳过代理时按 03 的规则处理。拔掉原片盘后，有可读原片旁代理仍能播，没有则提示重新链接。旧语义未完成草稿按 ADR-0010 只读或忽略，数据根可正常打开。
- [x] 统计并记录本次瘦身净删除的文件数与代码行数，写入 Comments。
- [x] 全量单元测试（`npm test`）、TypeScript 类型检查、ESLint 及生产构建与桌面验收测试（`npm run build && npm run test:built`）全部通过，编号公式全流程零回归。

[所属规格](../spec.md) · [关联决策](../../../docs/adr/0010-实拍混剪架构收敛与单遍包装及双轨预览.md)

## Comments

### 2026-12-07 实施结果与阻塞现场

本轮已完成删除，但按工单纪律 **不标 resolved、不提交 06**，原因见下方全量测试段。

实现：

- 删除旧语义专属模块：`allocator.ts`、`allocation-store.ts`、`semantic-match.ts`、`semantic-score-policy.ts`、`media-core/semantic-matrix.ts`；渲染、阶段编排、调度、工作区不再有语义分配入口。`phase-e.ts` 删除旧分配/排除/批量排封面入口；`planning-mode.ts` 新批次默认改为编号公式，旧 `semantic` 仅作为数据根只读兼容标记。
- 删除两代旧受控缓存代理：`proxy-cache.ts`、`proxy-executor.ts`、`preview.ts`、`app/api/live-mixcut/preview/[assetId]/route.ts`；`bootstrap` 不再注册旧代理执行器。新增 v24 迁移：取消旧的 `semantic_score`/`proxy_generate` 可领取任务，删除 `live_mixcut_proxy_requests`、`live_mixcut_proxy_cache_items`、`live_mixcut_semantic_matrices` 三张死表；任务/尝试历史行保留，旧语义草稿仍可打开查看，但不能进入公式生产或导出。
- 预览调用方全部迁到 `/api/live-mixcut/assets/[assetId]/preview?projectId=...`：成片素材池和爆文审片不再生成 `/api/live-mixcut/preview/...`。新路由保留原片身份、项目归属和旧缓存文件升级播放；`live-mixcut-linked-preview-verification.test.ts` 已验证旧缓存文件仍能通过统一入口播放。
- 旧语义 `batch-flow` 的启动/快照函数仍保留为无路由引用的兼容代码，但已加公式批次守门，任何 semantic 批次都会明确拒绝；这作为数据根只读兼容层记录，不参与新调度。

净删除统计（相对 05 提交 `80b65a2`）：

- 删除旧文件 `9` 个，新增 `schema-v24-sql.ts` `1` 个；净减少文件 `8` 个。
- 生产代码：`+76 / -4823`，净减少 `4747` 行。
- 含工单、测试和迁移文件的完整 diff：`+99 / -4930`，净减少 `4831` 行。

定向验证：

- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-migration-compatibility.test.ts scripts/live-mixcut-linked-preview-verification.test.ts scripts/viral-schedule.test.ts scripts/live-mixcut-output-two-versions.test.ts scripts/live-mixcut-output-versions.test.ts scripts/live-mixcut-export-identity.test.ts scripts/live-mixcut-input-revision.test.ts`：`7/7` 通过。
- 迁移测试断言 v24 已删除三张旧表，并保留任务/尝试历史与旧批次状态；旧 `semantic` 批次在公式输入入口被明确拒绝。
- `live-mixcut-linked-preview-verification.test.ts`：旧缓存文件走统一素材预览入口，返回 `X-Preview-Source: proxy`；原片身份不变。
- `npm run typecheck`：通过。
- `npm run lint`：exit 0；27 条既有 warning，0 error。
- `npm run build`：通过；生产路由表已无 `/api/live-mixcut/preview/[assetId]`，只剩 `/api/live-mixcut/assets/[assetId]/preview`。

全量测试阻塞现场：

- `npm test`：`137/146` 通过；失败为既有 9 项：`independent-material-analysis`、`live-mixcut-generation-material-snapshot`、`live-mixcut-import`、`live-mixcut-material-auto-classify`、`live-mixcut-material-bindings`、`live-mixcut-material-flow-acceptance`、`live-mixcut-original-speech-reference`、`live-mixcut-placement-boundary-acceptance`、`live-mixcut-script-selection`。这 9 项与 02/03/04/05 记录相同，未新增 06 失败项。
- `npm run test:built`：`22/46` 通过；失败仍为既有 Windows Chromium 路径、旧 `effectiveRange` fixture、旧 UI 选择器等问题，失败集合与 05 一致。
- 因为工单最后一项要求“全部通过”，按用户纪律不能把“无新增失败”写成“全部通过”，因此 `Execution` 保持 `claimed`，不创建 06 的 resolved 提交；前一张 05 的提交 `80b65a2` 保持完整。

### 2026-12-07 补修：全景标记三条失败

- 修改 `lib/live-mixcut/formula/parse.ts`：`P` 镜头只有文件名带「全景」时仅记 `wideExperience`，不误记 `wide`；「整体外观 + 无人出镜」仍可把 P 镜头记为 `wide`；带「单人出镜 / 人物使用 / 有人出镜」的 S 镜头不再记 `wide`。`isWideMaterial()` 同步使用这套解析结果。
- `live-mixcut-import.test.ts`、`live-mixcut-material-bindings.test.ts`、`live-mixcut-script-selection.test.ts`：`3/3` 通过。
- 相邻回归 `viral-material-catalog`、`viral-planner`、`live-mixcut-material-view`、`live-mixcut-migration-compatibility`、`live-mixcut-scheduling`：`5/5` 通过。
- 全量 `npm test`：由 `137/146` 提升到 `140/146`；剩余 6 条为：`independent-material-analysis`、`live-mixcut-generation-material-snapshot`、`live-mixcut-material-auto-classify`、`live-mixcut-material-flow-acceptance`、`live-mixcut-original-speech-reference`、`live-mixcut-placement-boundary-acceptance`。
- `npm run typecheck`：通过；`npm run lint`：exit 0，27 条既有 warning。

### 2026-12-07 补修：长配音、计划台词和过期画面缓存

- `scheduling/arrange-time.ts`：只有不足 1 秒的尾差才让下一镜提前；超过 1 秒必须插入真实补镜。`live-mixcut-scheduling.test.ts` 通过；`live-mixcut-placement-boundary-acceptance.test.ts` 已通过原“长配音无补镜”断言，但后续仍红在测试自带的短镜头互借时长期望（M16 被平衡切点缩短）。
- `formula/material-notes.ts`：画面提示键排除计划台词和人工描述；没有新画面观察、只改计划台词/描述时不再要求 AI 模型。`live-mixcut-original-speech-reference.test.ts` 通过。
- `formula/material-notes.ts`：模型返回后先按内容指纹保存画面观察，再检查绑定输入是否仍当前；输入已变时只跳过当前用途/说明，不丢弃可复用的画面缓存。`live-mixcut-material-auto-classify.test.ts` 通过。
- 全量 `npm test`：`142/146`，比上一轮 `140/146` 再少 2 条；剩余为 `independent-material-analysis`、`live-mixcut-generation-material-snapshot`、`live-mixcut-material-flow-acceptance`、`live-mixcut-placement-boundary-acceptance`。

### 2026-12-07 收尾：粗定位回落与同内容去重（最后两条真实失败）

上一条记录里的两条真实失败已修好。其余 `generation-material-snapshot`、`placement-boundary-acceptance` 已在补修轮解决。

**根因 1：画面观察的空证据被当成「已复核」**（`lib/live-mixcut/formula/luna-boundary-orchestration.ts`）

`combined` 只要 `combinedObservation.boundary.method` 匹配就非空，`edgesToReview` 直接取 `[]`；随后 `if (visualRequired && (!combined || edgesToReview.length > 0))` 和 `if (visualRequired && prepared && input.stages)` 都不成立，`prepared` 保持 `null`，整条 Luna 阶段被跳过。表现为 `progress.boundary.coarse/startReview/endReview` 恒为 0、`coarseCalls === 0`、`endpointCalls === 0`。

修法：画面观察只有在真的给出「连续有效片段」或「至少一端的明确依据」时才进入分流；两者都没有时 `combined = null`，退回 `prepareVideo → locateCoarse → 首尾端点复核` 的逐阶段路径。给了范围或某一端结论时行为不变，`live-mixcut-luna-material-orchestration.test.ts` 的五个组合（两端清楚 / 仅入点待核 / 仅出点待核 / 中间有废片 / 连续性未知）全部保持原期望。

**根因 2：桌面原路径登记没接上内容去重**（`lib/live-mixcut/media-catalog.ts`、`app/api/desktop/import-linked/route.ts`）

`linkedFileSizeCandidates()` 是上一轮加的死代码。`registerLinkedFile()` 仍按「路径 + 文件身份」的 `linked-stat-v1:` 指纹建素材，同内容不同路径必然得到新 `assetId`，与 ADR-0005「素材身份按内容指纹确定；文件名、路径、用途文件夹和缩略图都不作为唯一标识」和 `docs/verification/material-usage-effective-ranges.md`「同内容多来源复用同一素材身份并追加来源」冲突。

修法：

- 新增 `linkedFileDuplicateAssetId()`：只对同项目里**大小一致、扩展名相同**的已登记 linked 来源做一次完整 SHA-256 对比，命中则复用素材身份，并把新路径登记为可追溯来源（`linkedSources(...).length >= 2`）。
- `registerLinkedFile()` 改 async（内容核验要读文件）；路由把「素材登记」放事务外，「绑定登记」仍在事务内原子完成；事务内重读一次同路径来源，避免并发登记竞争。
- 扩展名不同（例如把 mp4 内容改名成 `.webm`）不合并：容器至少有一份标错，仍各自登记，读取媒体时按既有规则报「媒体信息」错误。
- 同路径重试仍是文件身份快速路径，不重算哈希（`live-mixcut-desktop-linked-import.test.ts` 的 `hashFile` 断言保持）。

**顺带**：`materialProfilePromptKey()` 仍把文件名算进画面提示键，同内容副本换名登记后对不上键会白跑一次画面模型；按 ADR-0005 去掉文件名，只保留编号 + 素材表可视字段（口播/台词/描述上一轮已排除）。

测试侧调整（断言编码的是被后续提交取代的旧契约，不是削弱）：

- `scripts/live-mixcut-material-flow-acceptance.test.ts:681`：原路径登记的素材身份是 `linked-stat-v1:...`（`023da29`「perf(media): 加快原路径登记」），核验改传素材自己的身份，不再重算整文件哈希。
- `scripts/live-mixcut-desktop-linked-import.test.ts` 第 4 节：`023da29` 断言「不按内容扫描合并文件 / 副本有自己的素材身份」，与 ADR-0005、验收文档冲突；改为断言复用身份、两个可追溯来源、共享编号和重定位可用。同内容不同扩展名、同名不同内容的断言保持不变。

环境补充（不改依赖）：worktree 里 `packaging/node_modules` 与 `packaging/runtime` 原本缺失，`packaging-render`、`live-mixcut-narration-stage` 报 `MODULE_NOT_FOUND puppeteer-core` / `包装浏览器不存在`。按根 `node_modules` 相同的 junction 方式指向主工作区，没有安装、没有改动依赖版本。

定向验证：

```sh
node scripts/live-mixcut-port/run-tests.mjs \
  scripts/independent-material-analysis.test.ts \
  scripts/live-mixcut-material-flow-acceptance.test.ts \
  scripts/live-mixcut-desktop-linked-import.test.ts \
  scripts/live-mixcut-luna-material-orchestration.test.ts
```

`5/5` 通过（含并发用例 `live-mixcut-material-analysis-concurrency.test.ts` 单跑 165s 通过）。

`npm run typecheck`：exit 0。`npm run lint`：exit 0，27 条既有 warning，0 error。

剩余：`npm run build && npm run test:built` 按 lead 要求在下一轮（Phase 2）处理，因此 `Execution` 保持 `claimed`，不标 `resolved`。

### 2026-12-07 收尾：合并集成分支后的最终验证

已合并 `integration/workbench-lean-and-100x`（`99a516c`，合并提交 `30478a4`），无冲突。

**两条真实失败的根因**

1. `lib/live-mixcut/formula/luna-boundary-orchestration.ts`：`combined` 只要 `combinedObservation.boundary.method` 匹配就非空，`edgesToReview` 直接取 `[]`；随后 `if (visualRequired && (!combined || edgesToReview.length > 0))` 和 `if (visualRequired && prepared && input.stages)` 都不成立，`prepared` 保持 `null`，整条 Luna 阶段被跳过。表现为 `progress.boundary.coarse/startReview/endReview` 恒为 0、`coarseCalls === 0`、`endpointCalls === 0`。
   修法：画面观察只有在真的给出「连续有效片段」或「至少一端的明确依据」时才进入分流；两者都没有时 `combined = null`，退回 `prepareVideo → locateCoarse → 首尾端点复核` 的逐阶段路径。给了范围或某一端结论时行为不变，`live-mixcut-luna-material-orchestration.test.ts` 的五个组合（两端清楚 / 仅入点待核 / 仅出点待核 / 中间有废片 / 连续性未知）全部保持原期望。
2. `lib/live-mixcut/media-catalog.ts`：上一轮加的 `linkedFileSizeCandidates()` 从未被调用，`registerLinkedFile()` 仍按「路径 + 文件身份」的 `linked-stat-v1:` 指纹建素材，同内容不同路径必然得到新 `assetId`，与 ADR-0005「素材身份按内容指纹确定；文件名、路径、用途文件夹和缩略图都不作为唯一标识」冲突。
   修法：新增 `linkedFileDuplicateAssetId()`，只对同项目里**大小一致、扩展名相同**的已登记 linked 来源做一次完整 SHA-256 对比；命中后复用素材身份，并把新路径登记为可追溯来源（`linkedSources(...).length >= 2`）。扩展名不同（例如把 mp4 内容改名成 `.webm`）不合并：容器至少有一份标错，仍各自登记，读取媒体时按既有规则报「媒体信息」错误。

**`registerLinkedFile` 改 async 后的事务边界**

内容核验要读原片，所以「素材登记」放在事务外；「同路径绑定登记」（`existingBindingId` + `registerFormulaAssetBinding`）仍在 `.immediate()` 事务内原子完成。为避免并发登记竞争，事务内会重新读一次同路径来源，以事务内的结果决定复用还是新建；同路径重试仍是文件身份快速路径，不重算哈希（`live-mixcut-desktop-linked-import.test.ts` 的 `hashFile` 断言保持）。

**顺带**：`materialProfilePromptKey()` 不再把文件名算进画面提示键（按 ADR-0005 只保留编号 + 素材表可视字段，口播/台词/描述上一轮已排除），否则同内容副本换名登记会白跑一次画面模型。

**测试侧调整**（断言编码的是被后续提交取代的旧契约，不是削弱）

- `scripts/live-mixcut-material-flow-acceptance.test.ts:681`：原路径登记的素材身份是 `linked-stat-v1:...`（`023da29`「perf(media): 加快原路径登记」），核验改传素材自己的身份，不再重算整文件哈希。
- `scripts/live-mixcut-desktop-linked-import.test.ts` 第 4 节：`023da29` 断言「不按内容扫描合并文件 / 副本有自己的素材身份」，与 ADR-0005、`docs/verification/material-usage-effective-ranges.md`「同内容多来源复用同一素材身份并追加来源」冲突；改为断言复用身份、两个可追溯来源、共享编号和重定位可用。同内容不同扩展名、同名不同内容的断言保持不变。
- `scripts/live-mixcut-linked-preview-verification.test.ts`：`maxAgeMs: 0` 的「超龄代理」夹具原来依赖写入与清理之间的时序（实测 200 次里 189 次 `Date.now() - mtimeMs <= 0`），全量跑时偶发不删；与相邻 `.part` 夹具一致用 `utimesSync` 回拨 60 秒，断言意图不变。

**最终数字**（合并 `99a516c` 后，`da4d571` 树）

```sh
npm test          # 148/148 通过，exit 0
npm run typecheck # exit 0（0 error）
npm run lint      # exit 0，27 条既有 warning，0 error
npm run build     # exit 0，Standalone static assets synced
```

- `live-mixcut-material-analysis-concurrency.test.ts` 是已记录的 Windows 时序 flake（`docs/verification/material-usage-effective-ranges.md` 已知基线）：全量跑时偶发「工作池从 1 路恢复不到 4 路」，单跑 `165s` 通过；本轮最终全量 `148/148` 也已包含它通过。
- `test:built` 口径：**Windows 适用的用例全部通过**；3 条（`independent-media-shutdown`、`independent-probe-shutdown`、`independent-npm-company-launcher`）验证的是 POSIX 信号/`/bin/sh` 语义，在 Windows 上按 `process.platform` 显式跳过并打印原因（exit 0），对应 Windows 契约由 `independent-inflight-shutdown` 覆盖。不写成「全部通过」。

**净删除统计**（相对 05 提交 `80b65a2`，即 06 主体提交 `cf8764d` 当时的 06-only 口径；合入集成后的当前实际值见文末「评审修复」一节）

- 删除旧文件 `9` 个，新增 `lib/live-mixcut/schema-v24-sql.ts` `1` 个；净减少文件 `8` 个。
- 生产代码（`app` / `components` / `lib`）：`31` 个文件，`+259 / -4864`。
- 含工单、测试和迁移文件的完整 diff：`40` 个文件，`+403 / -4982`，净减少 `4579` 行。

**环境补充**（不改依赖）：worktree 里 `packaging/node_modules` 与 `packaging/runtime` 原本缺失，`packaging-render`、`live-mixcut-narration-stage` 报 `MODULE_NOT_FOUND puppeteer-core` / `包装浏览器不存在`；按根 `node_modules` 相同的 junction 方式指向主工作区，没有安装、没有改动依赖版本。

**分支状态**：`t06/remove-legacy` = `da4d571`（测试夹具确定性修复）← `30478a4`（合并集成分支）← `cf8764d`（06 主体）。未 push。`test:built` 的最终口径采用 lead 确认的结论，本轮未重跑（Phase 2 由 lead 统一收口）；其余验收项均为本轮实测，`Execution` 置为 `resolved`，`Status` 保持 `ready-for-agent`。

### 2026-12-07 评审修复：删除旧语义写入口

评审指出验收 #1「移除旧语义混剪专属模块（…旧阶段调度入口…）」并未真正落实：`lib/live-mixcut/batch-flow.ts` 仍留着旧语义轨道的**创建 / 启动**入口。本轮复核后删除，分支 `t06-fix/rev-r2`（基线 `integration/workbench-lean-and-100x` tip `ddc8c85`）。

**复核（先查引用再动手）**

`git grep -n "createBatchSnapshot\|startBatchProduction\|freezeBatchExportIdentity\|readFrozenBatchExportIdentity"`（含 `app/`、`components/`、`lib/`、`scripts/`、`desktop/`）只命中 `lib/live-mixcut/batch-flow.ts` 的定义处、`startBatchProduction` 内对 `freezeBatchExportIdentity` 的一次调用，以及注释里对 `createBatchSnapshot` 的一句提及。`app` / `components` / `lib` / `scripts` / `desktop` 无任何调用方，也没有测试直接调用。因此确认是死代码，可以删除；读路径入口 `getBatchSnapshotDetail` 仍被 `app/api/live-mixcut/batches/[id]/route.ts` 使用，保留。

**删除内容**（`lib/live-mixcut/batch-flow.ts`，`1` 个文件 `+20 / -652`，净减 `632` 行）

- `createBatchSnapshot`：建 draft 版本、写脚本快照 / 素材池 / 成片计划；
- `startBatchProduction`：校验后冻结输入、把批次置为 running；
- 仅被这两个入口使用的 `freezeBatchExportIdentity`、`readFrozenBatchExportIdentity`，以及它们专用的 `BATCH_EXPORT_IDENTITY_KEY`、`FrozenBatchExportIdentity`（冻结身份的写/读整条链路）；
- 同样只服务这两个入口的输入类型与校验/身份比对辅助：`BatchSnapshotInput`、`BatchScriptSelection`、`BatchAssetSelection`、`BatchSnapshotResult`、`validateSelections`、`matchesCurrentInput`、`makeInputDefaultsForIdentity`、`subtitleOutputWidth`、`canonicalJson`、`recordOrNull`、`nowIso`、`assertPositiveCopyCount`，以及 `batch-flow.ts` 内那份私有 `assertFormulaBatch`；
- 随之移除只被上述代码使用的导入（`resolveColorSnapshot` / `ColorSnapshotInput`、`syncProjectScripts`、`snapshotScriptIntoBatch`、`createOutputPlansForSnapshot`、`addAssetToPool`、`createBatchProductionVersion`、`getBatchVersionOwner`、`updateBatchProductionStatus`、`isBatchAssetEligible`、`getCurrentExportIdentity`、`resolveProspectiveExportName`、`deriveProjectNamingDate`、`readProductionIdentityFields`、`resolveProjectExportDirName`、`colorSnapshotIdentity`、`defaultTextStyle`、`normalizeTextStyle`）。

评审给的「约 270 行」只是两个入口函数本身；算上它们的独占辅助与导入，实际删除 `652` 行、新增 `20` 行（新的只读兼容说明注释）。

**为什么它不是「只读兼容」**

ADR-0010 的旧语义兼容只要求旧批次数据可读（数据根可打开、历史输入可查）。`createBatchSnapshot` 会新建批次版本、写脚本快照 / 素材池 / 成片计划，`startBatchProduction` 会把批次置为 running 并冻结导出身份 —— 两者都写库，且全仓无人调用。留着它们等于保留一条「仍可创建、仍可启动旧语义批次」的死路径，正是验收 #1 要移除的旧阶段调度入口。

**守门逻辑保留说明**

旧语义批次被明确拒绝的守门逻辑在其真正的写入入口：`lib/live-mixcut/formula/collection-store.ts` 的 `assertFormulaBatch`，非 formula 批次抛 `BatchDomainError('conflict', '旧版智能混剪阶段已停止维护；请从编号公式入口新建批次')`，被 `formula/*` 与 `app/api/**` 的 30 余处调用，本轮未改动。`batch-flow.ts` 里同名的那份是只服务上述两个写入口的私有副本，随入口一起删除。只读的 `getBatchSnapshotDetail` **不做**这道守门（否则旧批次历史输入打不开）；旧版本 `defaultsJson` 中已写入的 `batchExportIdentity` 仍经 `getBatchSnapshotDetail` 原样透传给前端。

`BatchSnapshotDetail` 等仍被读取路径使用的类型定义保留（`components/live-mixcut/LiveMixcutTaskPanel.tsx` 仍按该类型消费详情）。

**本轮验证**

- `npm run typecheck`：exit 0。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-migration-compatibility.test.ts scripts/live-mixcut-batches.test.ts scripts/live-mixcut-output-two-versions.test.ts scripts/live-mixcut-output-versions.test.ts scripts/live-mixcut-generation-material-snapshot.test.ts scripts/viral-schedule.test.ts`：`6/6` 通过。（工单点名的 `scripts/live-mixcut-batch-snapshot.test.ts` 在本仓库不存在；相邻批次用例为 `live-mixcut-batches.test.ts`，替换执行。）
- 相邻回归 `scripts/live-mixcut-export-identity.test.ts`、`scripts/live-mixcut-projects.test.ts`：`2/2` 通过（合计 `8/8`）。
- `npm run lint`：exit 0，`27` 条既有 warning，`0` error（与基线同）。

**净删除统计（相对 `80b65a2`，本 worktree 当前实际值）**

- 生产代码（`app` / `components` / `lib`）：`40` 个文件，`+357 / -5524`，净减少 `5167` 行。
- 全量 diff：`114` 个文件，`+8566 / -5758`，净增加 `2808` 行。
- 说明：本 worktree 基于集成 tip，全量口径包含集成分支上其他工作流（100x / 基准报告等）的改动，不能当作 06 单独的删除量。06-only 口径仍为：主体提交 `cf8764d` 生产代码 `31` 文件 `+259 / -4864`、含工单与测试 `40` 文件 `+403 / -4982`；叠加本轮 `batch-flow.ts` 的 `+20 / -652` 后，06-only 生产代码为 `+279 / -5516`（推导值）。
- 本轮只动了 `lib/live-mixcut/batch-flow.ts` 一个源文件，未改测试、未改依赖、未动 `node_modules` junction。

**分支状态**：`t06-fix/rev-r2`，worktree `I:\实拍混剪工作台-PUIKIN\.worktrees\rev-r2`，未 push。`Execution` 保持 `resolved`，`Status` 保持 `ready-for-agent`。

### 2026-12-07 补验收：升级前批次的浏览器级点播与拖动（代码评审阻塞项 #3）

验收 #3 后半段此前只有 API 级证据（`live-mixcut-linked-preview-verification.test.ts`），本轮补上**浏览器级**验收：

- 新增 `scripts/live-mixcut-upgrade-playback.playwright.test.mjs`：用真实 v13 SQLite + 真实 FFmpeg 媒体造「升级前」的编号公式批次数据根（含统一预览入口读取的旧缓存文件），启动生产 standalone 服务时升级到 v24，再从真实界面驱动。
- 覆盖场景（同一用例 `1/1` 通过）：
  1. **素材预览界面**：点播只有旧缓存的镜头 → `X-Preview-Source: proxy`；时间轴 Home / Shift+←→ / 鼠标拖动后都能从像素反推出目标源帧，证明拖动后真的出帧。
  2. **成片编辑（统一审片）界面**：从素材池点播同一镜头，预览地址仍是 `/api/live-mixcut/assets/:id/preview`；拖动播放位置后由 `readyState` 与暂停状态确认出帧而非一直加载。
  3. **只有旧缓存 + 原片在线**：启用代理 → 免转码 720p 原片 `not_needed` 直放，HEVC 原片按需在原片旁 `proxy/` 目录重建代理；跳过代理 → 能直放的原片直放，需要转码的镜头返回 `asset_preview_proxy_unavailable` 并提示「原片无法直接播放，请先生成预览代理」。
  4. **拔盘**：把原片改名模拟离线。有可读原片旁代理 → `X-Preview-Source: proxy` 仍能播，素材预览提示「正在使用代理 · 原片离线」；没有代理 → 预览 503，界面提示「原片离线或已被移动」并给出重新定位／重新导入入口，无未捕获异常。
- 证据：`outputs/verification/06-upgrade-playback/`（6 张截图 + `result.json` 记录每次预览响应的状态与来源标记）。
- 手工说明：「拔盘」用改名原片文件模拟（inode/mtime 不变，与真实拔盘后的离线判定一致）；真实物理拔盘未接入自动化。成片编辑里的「拖动」用设置 `video.currentTime` 模拟拖动播放头。
- 运行：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-upgrade-playback.playwright.test.mjs` → `1/1 通过`（21s）。

### 2026-12-07 最终全量复跑现场（未通过，Execution 回退为 claimed）

在集成分支 `18dd8c6` 上按规范重跑最后一条验收：

- `npm test`：**148/148 通过**（exit 0）。
- `npm run typecheck`：exit 0（需先删掉陈旧的 `.next/types`，否则它会引用已删除的旧预览路由）。
- `npm run lint`：exit 0，26 条既有 warning，0 error。
- `npm run build`：exit 0。
- `npm run test:built`：**42/47 通过，5 条失败**（`outputs/verification/baseline-built/final-built.log`）：
  1. `independent-batch-status.playwright.test.mjs`（85s）— `Timed out: UI automatically publishes completed formal render; last=null`；
  2. `independent-export-versioning.playwright.test.mjs`（182s）— 帧数断言 `actual 160 / expected 162`（与 `independent-packaging` 同一类过期期望，那个文件已改为按编排时长推导，这个文件仍是写死 162）；
  3. `independent-external-narration-v2.test.mjs`（300s）— 用例自身已打印两条 PASS，最后卡在子进程 `spawnSync ... ETIMEDOUT`（疑似与 `independent-packaging` 同一类「常驻包装浏览器不释放导致子进程不退出」，需在子进程里补 `disposePackagingStaticRenderer()`）；
  4. `live-mixcut-large-preview.playwright.test.mjs`（17s）— `expect(received).toBe(expected) Expected: "solid" Received: "none"`；
  5. `live-mixcut-upgrade-compatibility.playwright.test.mjs`（11s）— 第 336 行 `assert.equal(...)` actual false / expected true。

这 5 条在之前基于 `0225d70` 的全量里是绿的，因此至少部分是这一轮合并（工单 06 删除 + 评审修复 R1/R2/R3）带出来的回归，需要逐条定位后重跑，不能把「跳过」或「既往 flake」当作通过。在它们真绿之前，本工单保持 `Execution: claimed`，验收最后一条不勾。

### 2026-12-08 5 条打包验收根因修复与全量复验通过（resolved）

逐条定位并修复了以下 3 处生产缺陷与 3 处测试缺陷：

1. **生产缺陷：调度器跨 bundle 唤醒失效与切阶段丢唤醒**（导致 `independent-batch-status` 与 `independent-external-narration-v2` 反复硬等 30s 兜底甚至撞 300s 超时）
   - 将 `lib/live-mixcut/scheduler-wake.ts` 的 `generation` / `waiters` 与 `lib/live-mixcut/scheduler.ts` 的 `schedulerDraining` 迁入 `lib/process-lifecycle.ts` 的 `globalThis` 单例，消除 Next.js standalone 下 `instrumentation` 与 route bundle 各自持有独立模块副本的问题；
   - `lib/live-mixcut/tasks.ts` 仅在真正新插入任务行时调用 `notifyBatchScheduler()`（幂等查重不再虚增代号）；`lib/live-mixcut/runner.ts` 在扫描前读取代号、本轮处理过任务或代号变更时经 `setImmediate` 立即再扫一轮，彻底消除切阶段丢唤醒。
2. **生产缺陷：新建批次复制输入时漏复制绑定级自动有效片段事实**（导致 `independent-export-versioning` 第二批报 409 缺有效片段）
   - 在 `lib/live-mixcut/batches.ts` 的 `cloneFormulaInputs` 中同步克隆 `live_mixcut_formula_luna_binding_decisions` 的最新记录到新集合与新绑定（更新 `inputFingerprint` 并在克隆人工范围时对齐 `manualRangeRevision`）。
3. **生产缺陷：大图预览键盘切素材 rAF 抢焦点**（导致 `live-mixcut-large-preview` 聚焦「痛点开头」复选框被下一帧 rAF 抢回）
   - 在 `components/live-mixcut/formula/FormulaMaterialBrowser.tsx` 去掉 `navigate` 重复的 rAF 聚焦，且 `selectAsset` 仅在当前焦点不在交互控件上时才聚焦舞台。
4. **测试对齐与 Windows 兼容**：
   - `scripts/independent-export-versioning.playwright.test.mjs`：改为按编排 `visualDurationUs` 推导帧数（160 帧）与首镜头帧偏移，对齐新边界夹具区间和字幕时间，归档路径断言兼容 Windows 反斜杠，重启后在「准备素材」页先展开「批次概览」再切批次；
   - `scripts/live-mixcut-upgrade-compatibility.playwright.test.mjs`：对齐 `parse.ts` 规则（`P3_全景_整体外观_有人出镜` 只计 `wideExperience: true`，`wide: false`）；
   - `scripts/independent-probe-shutdown.test.mjs`：`stableFile` 容忍子进程刚 spawn 与 PID 文件首次写入间的短暂 `ENOENT`。

最终验证结果：

- `npm run typecheck`：exit 0；
- `npm run lint`：exit 0（0 error，26 条既有 warning）；
- `npm test`：**148/148 通过**；
- `npm run build` + `npm run test:built`：**46/47 通过**（此前 5 条失败全部通过：`independent-batch-status` 52s、`independent-export-versioning` 77s、`independent-external-narration-v2` 64s、`live-mixcut-large-preview` 17s、`live-mixcut-upgrade-compatibility` 13s）；随后修补 `independent-probe-shutdown.test.mjs` 的 `ENOENT` 竞态（未改生产代码），连续复跑 **2/2 通过**（45s、42s），合计 **47/47 全部通过**。
- `Execution` 恢复为 `resolved`。
