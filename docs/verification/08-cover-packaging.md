# 工单 08：封面、字体与四套包装验收

日期：2026-10-30，当前 Mac arm64。分支 `ticket/08-packaging`，从已完成 01–05 的集成提交 `d306ed6` 开始。

## 实施范围与测试边界

沿用正式规格 `Testing Decisions` 已确认的公开界面、API 和真实媒体边界。01 已提取现有封面与包装能力，本项不重写包装或封面规则，新增 `scripts/independent-packaging.playwright.test.mjs` 将它们放到新应用空库和当前 V2 制作结果上验收。所有应用 API、数据库、调度器、系统字体物化、文件处理、FFmpeg、HyperFrames 与 Chrome 均真实执行；外部理解、ASR、配音和对齐仅由 05 的本机 HTTPS 替代端点返回可控响应。没有调用收费模型，没有使用用户产品素材。

当前应用使用 3:4 默认画幅，UI 规则是“封面跟随包装”，不另选封面预设。精调封面仍保留截帧、构图、包装文字和三槽字体；本项沿用这些现有行为。

## 生产服务和界面路径

- 用公开接口创建独立任务、导入两个真实 H.264 测试视频和 XLSX，经显式理解后进入“脚本与口播”。在真实页面逐次保存随机包装的四选、两选和单选，每次刷新回读；取消最后一个候选时保存按钮禁用。再切换统一 f3 保存并生成一条当前 V2 成片。设置保存和刷新没有调用模型。
- 已生成成片的 f3 结果在刷新后保持固定。公开安排视图含实际的原声与配音时间线，未使用旧项目表或私有 SQL 构造成片。
- 在“检查成片”打开包装设置，再通过封面标签进入精调抽屉。实际调整截帧到 0.5 秒、缩放到 1.2、水平位置到 0.12；打开系统字体选择器，选择支持中文的 Mac 字体。双击真实包装 iframe 中的主标题，改为“包装技术验收”。应用前检查当前成片配置没有被草稿改写，再点击“应用封面”一起保存。
- 公开回读确认封面、字体与标题保存。字体以 `user-title-<hash>` 文件物化到隔离数据根的 `storage/packaging/fonts`，预览和渲染引用同一文件。设置副标题“独立实拍应用”和时段花字“轻松擦洗”，不触发卖点模型重提取。
- 真正停止生产服务并使用同一测试根启动新进程，封面构图、包装、字体、标题与花字完全一致。重启后的界面再次显示包装。
- 依次经公开 `set_packaging` 保存四套模板；每套的公开包装预览 JSON、HTML 与当前安排配置一致。真实渲染通过保留的 `renderBatchOutputVersion` 边界读取同一新应用数据库和实际 V2 产物，不向产品代码新增测试入口，不直接写库。

## 四套真实渲染契约

新应用当前 V2 主链：每套都是 1080×1440、24 fps、152 个实际解码视频帧，即 5.5 秒正文加 20 帧封面；保持 H.264 视频与 48 kHz 音频。每套保存 MP4、包装 JPEG、封面中点截图和正片 1.5 秒截图。自动检查纯绿色封面已出现非纯色包装，正片上半区域也有花字，不能靠底部字幕满足包装检查。

另运行既有 `live-mixcut-output-packaging.test.ts --render` 的四套真实 9:16 渲染，保持 1080×1920、24 fps、68 解码帧（两秒正文加 20 帧封面），包装不能延长底片。此回归同时覆盖随机/指定/关闭、冻结候选、重试、锁定、重新分配与撤销。

真实渲染首先暴露该旧测试的两个陈旧前提，本项只修正测试资料：显式选择 9:16 并让第二个封面构图预设作用于同一画幅；恢复到已通过检查的原始 f3 包装时，已有完全相同契约的检查仍有效，只有换成其他模板才不能沿用原检查。没有改生产画幅默认值或就绪判定规则。

另外通过本机回环媒体服务在独立 Chrome 中实际播放四套 MP4，播放位置跨过原声与配音；播放器报告 1080×1440、时长约 6.33 秒且无解码错误。再分别解码原声 1.4 秒处和配音 4.1 秒处的真实音频，核对非静音 RMS 及约 660 Hz／440 Hz 测试音；包装没有错配或丢失声音。四套封面与正片截图已逐张查看，中文主副标题、字体和正片花字实际可见。

## 独立运行资源

`packaging/package.json`、锁文件与安装的 HyperFrames 均为 `0.8.134`；实际新应用内的 Chrome headless shell 返回 `152.0.7977.30`。浏览器和包装依赖均是新项目的真实路径，未引用原 Creative Studio 的安装目录或浏览器。静态字体、四套模板、GSAP 与模板图片由本项目带入；用户字体、扫描缓存、渲染目录仍在独立数据根。

01 已解除 `sync-packaging-assets.mjs` 对 `film-render/builder-hashes.ts` 的源码归档依赖；当前项目不含 `lib/film-render`。构建继续按白名单装配包装运行资源，缺资源时明确失败。准备方式仍为 `npm ci` → `npm run setup:packaging` → `npm run build`；渲染阶段禁用自动安装和遥测。

## 复现与证据

```sh
npm run build
LIVE_MIXCUT_KEEP_ACCEPTANCE_DATA=1 node scripts/independent-packaging.playwright.test.mjs
node scripts/live-mixcut-output-packaging.test.ts --render
node scripts/live-mixcut-port/run-tests.mjs scripts/packaging-runtime-tools.test.ts
npm run typecheck
npm run lint
```

本项类型检查通过，ESLint 为 0 错误、3 条既有 unused 警告。

可复核的提交内证据：[四模板封面与正片拼图](08-packaging/four-templates.jpg)、[包装界面](08-packaging/production-packaging.png)、[封面与字体草稿](08-packaging/cover-font-draft.png)、[重启回读](08-packaging/restarted-packaging.png)、[当前 V2 渲染报告](08-packaging/summary.json)、[旧 68 帧渲染报告](08-packaging/legacy-render-summary.json)、[实际播放与音频检查](08-packaging/playback.json)、[独立运行资源](08-packaging/runtime.json)。拼图从左至右为 f1、f2、f3、f4，上行为封面，下行为正片。

生产验收输出在 `outputs/verification/08-packaging/`；旧渲染回归输出在 `outputs/formula-output-packaging/`，均按项目规则忽略，不作为源码提交。前者包含真实 MP4/JPEG/帧图、每套渲染日志与报告、运行资源报告和界面截图；验收关闭时停止生产服务与替代端点。保留数据根包含临时测试设置，供本机复核，不随源码或交付包分发。

本项证明包装功能的技术行为、实际媒体契约和新应用独立资源可用；测试台词、配音音色和模型答案为可控资料，用户真实产品素材与模型质量的最终审片仍由用户完成。正式导出命名、版本归档和目录打开由工单 09 验收。
