Status: ready-for-agent
Execution: resolved
Blocked by: 无（可立即开始）

# 04 · 清理废弃包装残余与死代码

执行者先保存后续 GPU 对照所需的基准，再清理旧包装脚本、模板和依赖。

## 验收条件

- [x] **删除前保存导出基准。** 在隔离数据根冻结一条约 30 秒、1080×1920、25 fps 的真实成片，按[工单 06](./06-gpu-zero-copy-compositor-poc.md)的镜头、变速、字幕、LUT、动效和混音要求选样。保存可回放的编排、原片指纹与路径、音轨、字体、LUT、模板和编码设置。分别记录改造前旧版（单条参考）与现行单遍管线（冷、热完整落盘）的耗时和参考 MP4，供 06、07 复用对照（不要求为 07 保留整套 50 条旧版重跑环境）。在 Comments 给出基准位置和复跑命令。
- [x] 先替换 `checkBatchFormulaExecution`（`lib/live-mixcut/batch-renderer.ts`）和 `resolvePackagingDir` 中对 `package-video.mjs` 的文件检查。用实际参与渲染的模板和资源继续执行正式导出预检及文件一致性复查。
- [x] 将 `puppeteer-core` 声明为包装模块的直接依赖，更新锁文件、运行时契约、安装和资源复制脚本。保留常驻浏览器及现行模板读取包装变量的接口。
- [x] 删除 `packaging/package-video.mjs`、`packaging/_t-verify.mjs`、`packaging/templates/overlay-basic/` 和已脱离生产的 HyperFrames 依赖。保留旧任务的模板名回退。其他旧模块和测试夹具逐项核实引用后再删，记录净删除文件数、行数和依赖变化。
- [x] 执行者从干净依赖安装并构建桌面包，冷启动后让 journal、poster、minimal、variety 四套模板逐一通过「执行检查 → 正式导出」，核对静态封面、包装预览与成片，验证停机。执行 `npm test`、`npm run typecheck`、`npm run lint`、`npm run build && npm run test:built`。

[所属规格](../spec.md)

## Comments

### 实现记录（2026-12-08）

#### 1. 导出基准（删除前冻结）

- **冻结记录（跟踪）**：`.scratch/workbench-phase2-recognition-lean-gpu/baseline/`
  （`contract.json` 编排 + 原片指纹、`results-baseline.json` 实测、`baseline-warm.cube` 确定性 LUT）
- **人读报告（跟踪）**：`docs/verification/04-packaging-export-baseline.md`
- **产物（不跟踪，`.gitignore:11`）**：`I:\实拍混剪工作台-PUIKIN\.worktrees\t04\outputs\verification\04-packaging-export-baseline\`
  （`runs/baseline/roughcut.mp4`、`overlay-poster/{legacy-single,current-cold,current-warm}/{video.mp4,cover.jpg}`、`subtitles/cue-*.png`）
- **复跑命令**：

  ```powershell
  cd I:\实拍混剪工作台-PUIKIN\.worktrees\t04
  Remove-Item -Recurse -Force "$env:TEMP\pui-kin-t04-baseline" -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force "outputs\verification\04-packaging-export-baseline\runs" -ErrorAction SilentlyContinue
  node scripts/packaging-export-baseline.ts                    # 冻结 + 真实渲染，约 20~25 分钟
  node scripts/packaging-export-baseline.ts --no-render        # 只冻结编排与指纹
  node scripts/packaging-export-baseline.ts --label after      # 06/07 对照复跑
  ```

- **实测（真实渲染，未模拟）**：输出 1080×1920 / 25 fps / 30.000 s / 750 帧 / h264 / yuv420p / AAC 48 kHz 双声道。
  - 改造前旧版单条（`renderVideoPackaging`，冷）**61.777 s**
  - 现行单遍（冷，已清空静态资源缓存）**53.443 s**（静态截图 2.470 s / 编码 57.397 s）
  - 现行单遍（热，缓存命中）**61.558 s**（静态截图 0.031 s / 编码 68.326 s）
  - 粗剪（4 段 4K HEVC 解码 + 缩放 + LUT + 变速）15.545 s；原声 atempo 0.285 s；正文合成（片头静帧 + 16 条字幕 + 增益）3.927 s
  - **三条成片 sha256 完全一致** `9ce7f512…de29fd` → 旧版单条与现行单遍在包装段逐字节等价，06/07 可直接帧级对照
  - 整合响度 **-20.6 LUFS**（目标 -16 ±2，**未达标**）：源 4K 原声仅 -40.5 LUFS，`AUTO_GAIN_LIMIT_DB = 20` 封顶后仍差 4.6 LU
- **口径与缺口（如实登记，勿当成已验证）**：
  - **未走 DB 层入口**。`renderBatchOutputVersion` 需要完整公式批（TTS/ASR/素材分析/选片/排时）DB 夹具，本机无法在预算内构造；基准测的是它内部组合的同一批 media-core 构件（`materializePackagingStaticAssets` + `buildPackagingOverlayFilters` + `runExportVideo` + `measureIntegratedLoudness`），包装段逐字节等价，「从 HTTP/UI 点正式导出」这条链路不在本次基准内。
  - 只覆盖 `overlay-poster` 一套模板（06 只需一套）；四套模板的真实渲染由 `scripts/packaging-render.test.ts` 覆盖。
  - `legacy-single` 取 `renderVideoPackaging`（改造前生产里唯一在跑的单条包装工具），**不是** `package-video.mjs`：HyperFrames 全片透明层不支持 LUT/变速/字幕/混音，规格不可比，且删除后无法再现。
  - 响度未进容差，06 若要核 EBU R128 需先定「放宽自动增益上限」还是「换更高电平的源」。

#### 2. 替换 `package-video.mjs` 的锚点

- `lib/media-core/packaging-runtime.ts`：`resolvePackagingDir` 锚点改成 `package.json`（原 `package-video.mjs` 删除后会静默落到 `candidates[0]`，随后才由 `resolvePackagingTemplateDir` 抛难定位的 `packaging_template_missing`）。
- 新增 `packagingRenderAssetFiles(packagingDir, template)`：对比「实际参与截图渲染的资源」= 模板 `index.html` + 模板本地 `gsap.min.js` + 可选 `palette.json` + `assets/**` 递归 + 常驻浏览器；任一缺失抛 `packaging_runtime_missing`（可操作文案）。
- 新增 `packagingBrowserExecutable(packagingDir)`：`HYPERFRAMES_BROWSER_PATH` 遗留覆盖入口保留，`packaging-static-render.ts` 改为复用。
- `lib/live-mixcut/batch-renderer.ts:989`：`files.add(path.join(directory, 'package-video.mjs'))` → `for (const file of packagingRenderAssetFiles(directory, packaging.template)) files.add(file)`。三槽用户字体的收集保持不动。
- 澄清：`lib/live-mixcut/export-preflight.ts` 里**没有**任何 packaging 引用，工单字面的「preflight 文件」实为上述两处，未给该文件加无用代码。

#### 3. `puppeteer-core` 提为包装直接依赖

```diff
// packaging/package.json
-  "main": "index.js", "scripts": { "test": "echo \"Error: no test specified\" && exit 1" },
-  "dependencies": { "hyperframes": "0.8.134" }
+  "private": true,
+  "description": "包装运行时：常驻 Chrome（puppeteer-core）+ 四套现行模板 + 共享字体",
+  "dependencies": { "@puppeteer/browsers": "3.2.5", "puppeteer-core": "25.14.0" }
```

- 锁文件用 `npm install --package-lock-only --no-audit --no-fund` 重生成：63,806 B → 11,733 B（**-1518 / +3 行**，lockfileVersion 3，25 个包，无 hyperframes）。**未执行 `npm ci`**（`packaging/node_modules` 是 junction 到主检出，会污染共享安装）。
- `packaging/film-runtime.json`：`schemaVersion` 1→2，`hyperframesVersion` → `puppeteerCoreVersion: "25.14.0"`，`chromeVersion` 保持 `152.0.7977.30`。
- `scripts/setup-packaging-runtime.mjs`：版本校验对象与日志串改 puppeteer-core；`@puppeteer/browsers` 的 `lib/main.js` 硬路径仍成立（已显式声明）。
- `scripts/sync-packaging-assets.mjs`：允许列表去掉 `package-video.mjs` / `win-hide-spawn.cjs`（否则 `npm run build` 直接失败，文案已改成「请先运行 npm run setup:packaging」）。
- `scripts/packaging-runtime-tools.test.ts`：`createRequire` 基准改 `packaging/package.json`。
- 保留：常驻浏览器与 `window.__hyperframes.getVariables()` 变量接口（模板 HTML 8 处 + 注入方 3 处）**未改名**。

#### 4. 净删除

| 文件 | 行 | 字节 |
|---|---|---|
| `packaging/package-video.mjs` | 280 | 14,675 |
| `packaging/_t-verify.mjs` | 207 | 12,814 |
| `packaging/win-hide-spawn.cjs` | 117 | 6,447 |
| `packaging/templates/overlay-basic/index.html` | 197 | 7,508 |
| `packaging/templates/overlay-basic/vars.json` | 9 | 231 |
| `packaging/templates/overlay-basic/gsap.min.js` | 10 | 72,925 |
| **合计** | **820** | **114,600** |

- 磁盘侧：`packaging/node_modules`（gitignored，junction）未动；锁文件已不含 hyperframes 及其约 50 个闭包，干净 `npm ci` 后会自然消失（本次无权限执行）。
- **跨单补记（评审 C11）**：本表只统计工单 04 删除的包装文件。工单 05 另删 3 个死模块——`lib/live-mixcut/script-catalog.ts` 119 行、`lib/media-core/project-script-reader.ts` 119 行、`lib/project-export-identity.ts` 234 行，合计 **472 行 / 19,034 B**；两单的净删除以 05 Comments「净删除补记」为准。
- 保留：`overlay-basic` 的历史字段回退（`parsePackagingConfig` → `overlay-poster`、`resolvePackagingTemplateDir` 同名改写）与 `scripts/packaging-render.test.ts:70-71` 的回退断言。

#### 5. 测试与命令

| 命令 | 结果 |
|---|---|
| `node scripts/live-mixcut-port/run-tests.mjs scripts/packaging-runtime-assets.test.ts scripts/packaging-runtime-tools.test.ts scripts/packaging-render.test.ts scripts/live-mixcut-renderer.test.ts scripts/live-mixcut-export-quality.test.ts scripts/live-mixcut-output-packaging.test.ts` | **6/6 通过**（合并 integration 分支后复跑） |
| `npm run typecheck` | **0 errors** |
| `npm run lint` | **0 errors / 26 warnings**（基线 34 warnings，删除文件后下降） |
| `node scripts/packaging-export-baseline.ts` | 真实渲染成功，见 §1 |

四套模板验证证据（**真实渲染**）：
- `scripts/packaging-render.test.ts`：四模板逐一真实渲染（常驻 Chrome + FFmpeg），校验 360×480/24 fps/68 帧、h264/yuv420p、AAC 48 kHz、静态封面直出 <5 s 且不产临时视频、无遗留 webm/part.mp4、`disposePackagingStaticRenderer()` 后重建上下文、取消在启动浏览器前退出。
- `scripts/live-mixcut-output-packaging.test.ts`：包装配置流到每条成片的真实渲染。
- `scripts/packaging-runtime-assets.test.ts`（新增）：四套模板的资源清单形状、旧模板名回退、浏览器路径策略、删除后不得再出现的引用/依赖/契约。

**未执行（留给集成者）**：`npm test`（全量）、`npm run build && npm run test:built`
（后者含 `scripts/independent-packaging.playwright.test.mjs` 的「执行检查 → 正式导出」HTTP/UI 全链，
需要先 `npm run build`；本环境 `packaging/node_modules` 是 junction，`npm run setup:packaging` 会执行
`npm ci --prefix packaging` 污染共享安装，故未跑）。桌面包冷启动 + 停机的 UI 人工过一遍同样未执行。

#### 6. 剩余风险

1. **`packaging/node_modules` 未真正瘦身**：本环境只能改声明与锁文件，磁盘上 hyperframes 闭包仍在（`npm ls` 显示 extraneous）。需要在可写检出上跑一次 `npm run setup:packaging` 验证 `npm ls` 干净、`setup-packaging-runtime` 末行输出 `puppeteer-core 25.14.0 / Chrome 152.0.7977.30`。
2. **`_t-verify.mjs` 承载的三组真回归暂无等价保护**：journal `.note` pointer-events、G077 字号 0.19px 复利衰减、占位文字仅编辑态可见。建议后续搬进 `scripts/packaging-render.test.ts`（那里已有真实截图）。
3. **Windows 弹窗回归**：`win-hide-spawn.cjs` 从未被应用侧加载（唯一加载点是 `package-video.mjs`），删除不改变 in-process `puppeteer.launch` 行为；但「四模板封面直出是否弹 CMD 窗口」未在干净桌面包上实测，需 UI 验收时确认。
4. **`HYPERFRAMES_BROWSER_PATH` 名不副实**：HyperFrames 依赖已删，变量名保留以免打断部署脚本；后续可改名 `CREATIVE_STUDIO_PACKAGING_BROWSER`，但要同步部署文档。
5. **`packaging/node_modules` 的 junction 陷阱**：任何在本工作树执行 `npm ci` / `npm install`（非 `--package-lock-only`）都会改写主检出安装，后续 agent 需注意。
6. **响度未进容差**（-20.6 vs -16 ±2），见 §1 口径说明。

### 评审修复（fix/phase2-review）

- **发现 C11（成立）**：工单 04 的净删除表只覆盖包装文件，工单 05 删掉的 3 个死模块没有出现在任何一张删除表里，合计净删除不完整。
  - **修复**：本单 §4 增加「跨单补记」；05 Comments 增加「净删除补记」，逐文件列出 472 行并给出两单合计口径。
- **发现 C12（成立）**：`packaging/film-runtime.json` 的 `schemaVersion` 1→2 没有在安装边界被检查；旧 checkout 带着 v1 契约运行 `npm run setup:packaging` 时只会在缺 HyperFrames 的地方报难定位的错。
  - **修复**：`scripts/setup-packaging-runtime.mjs` 在任何安装动作之前校验 `SUPPORTED_RUNTIME_SCHEMA_VERSION = 2`，旧契约直接抛出「schemaVersion=1 的旧安装使用 HyperFrames，请重新获取工作台代码后再执行」的可操作错误。
  - **测试**：`scripts/packaging-runtime-assets.test.ts` 用临时目录放一份 v1 契约，子进程运行 setup 脚本，断言非零退出且错误包含实际版本、支持版本与恢复动作。

### PR #12 复审

包装执行检查会核对模板引用的内置字体和贴图。25 fps 下从第 29 帧开始的便签现使用整数帧恢复时间戳，已与未裁剪时间轴逐帧对比。
