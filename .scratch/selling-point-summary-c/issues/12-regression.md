Status: ready-for-agent
Execution: claimed
Blocked by: 11

# 桌面联调、旧批次兼容与交付验收

[实施规格](../spec.md) · [交互基线](../prototype.md)

用隔离数据根与固定响应重放关键路径。提交按场景分列的结果和截图；不运行真实生产批次，不把用户的原片、供应商信息或路径带进版本库。

优先检查 `scripts/ 下素材、卖点、脚本、批次流程与桌面回归，docs/verification/ 下的实施证据`。文件位置用于导航，实施前核对当前分支。

## 验收

- [ ] 新批次、旧批次、多人共享素材、停止续跑、单项重试和改版后重新对照可复现。保留人工修正、既有脚本冻结与正式原片输出。
- [ ] 按[全流程说明](../全流程说明.md)验收新建／复制批次、双导入、代理与提取并行、按条分析、自动对照、生成建议、调整选题、写稿、自动转审、勾选、设置、逐句配镜、首条先审、返修、通过和导出。另跑无详情页的脚本表、手动脚本路径。
- [ ] 用 02 改前的同一输入逐行复测[完整剪辑回归清单](../editor-regression.md)，包含键盘焦点、拖拽和时间轴、四区布局、人工锁定、换镜及撤销、字幕、包装、原声、音频、封面、审核版本和旧正式版。不得用分镜卡片、原型 HTML 或按钮存在性替代真实操作。
- [ ] 同一床头置物卖点分别面向亲子共读、小卧室和睡前阅读，检查场景、顾虑和解法真实不同，模板风格及原配镜规则保留。验证错误方向不采用，未勾选事实不进入文案，修改一条不串改其他条。
- [ ] 逐项举证模型请求范围、手动停止、失败续跑、双窗口和刷新恢复，确认没有隐式重写、重复调用或无关重算。正式版无原型演示开关或模拟结果。
- [ ] 给出准确的运行条件与分段时间，至少含提取、代理、分析、对照、重试数与命中统计。并行耗时按实际等待计算，无法核对的能力单列。
- [ ] 核查所有部署相关改动对桌面启动、备份还原和旧库读取的影响。记录未测项，不把原型交互测试当作生产功能已实现。

回归重点为 scripts/live-mixcut-material-flow-acceptance.test.ts、相关 Playwright 套件及[验收清单](../editor-regression.md)中的构建检查。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。集成分支最终审查和修复后复测受影响路径，证据不足不得关闭。

## Comments

- 2026-12-18 · 实现提交：见 `summary-c/t12` 最新提交（领取 `0965d61`，起点 `c91e4da`）。**保持 `Execution: claimed`，不设 resolved**：核心链路与多数回归已真实通过，但 R01–R15 仍有未实测子项（见下），验收清单不勾完成。
- 新证据：`docs/verification/selling-point-summary-c/t12.md`（主报告）、`acceptance.md`（R01–R15 逐行矩阵 + 全链路/三路径）、`after-t12/`（日志/JSON/合成截图/CSV；无视频/真实素材/密钥/数据库）。
- 真实通过（隔离数据根、合成素材、回环假模型、真实 SQLite/FFmpeg/Chromium/Electron；未调用收费模型/生产库）：
  - 新增 `scripts/live-mixcut-scheme-c-delivery.playwright.test.mjs`：方案 C 写稿→生成设置→正式生成→原四区编辑/通过→真实原片渲染正式导出 v1→返修→v2 导出归档旧版/清单更新（最终构建 38.2s PASS；ffprobe 1080×1440/25fps/239 帧/48kHz；调用 vision4/draft1/ranking1/line_matching1/judgment1/tts4/alignment4，无重复/隐式重写）。
  - 新增 `scripts/live-mixcut-t12-editor-gaps.playwright.test.mjs`（16.1s PASS）：R01 1280×720/1440×900 四区可见、三处分隔线键盘可调并复位；R06 真实 V/B/N、→1 帧、Shift+→10 帧、Space 播放暂停，分隔线/输入框/快捷键 modal 焦点守卫；R05 Ctrl+B 分割、Ctrl+Z 撤销、Ctrl+Shift+Z 重做、Delete 删除、Ctrl+Z 恢复；R10 真实双窗口 B 页保存后 A 页过期提交被 409 拒绝并提示、B 修订保留、刷新读回。
  - 修复 2 个真实产品缺陷：① `FormulaGenerationSettings` 从审稿表/只选可生成返回时未同步服务端已保存的新勾选（`live-mixcut-gap-roundtrip` 复现失败→修复后 14.6s PASS）；② `BatchReviewInspectorDock` 配音增益草稿不随刷新/导出后版本回读（方案 C 返修复现→修复后通过）。
  - 夹具/旧断言修正：`live-mixcut-gap-preview` 补 `requiresLineMatching` 与平台选择，真实造出缺口后 16.5s PASS（进度待补入口/跨占位播放/批量排除/刷新读回）；`live-mixcut-script-handoff` 旧「不调用 ranking/`review.model=null`」断言更新为 02–11 规格（显式生成前 0 次、生成后 1 次、M1 公式不变）后 16.5s PASS。
  - 最终构建复测通过：`independent-review-editing`(37.9s)、`independent-review-recheck`(21.6s)、`independent-export-versioning`(54s)、`independent-batch-status`(51.6s)、`independent-packaging`(88.5s)、`live-mixcut-manual-shot-recovery`(32.9s)、`live-mixcut-preview-proxy`(26.4s)、`live-mixcut-export-progress`(6.5s)、`viral-selling-points`(22.9s，t02 基线失败现通过)、`viral-review-edit/confirm`、`topic-planning-ui`、`topic-writing-review`（三人群 payload/手改保护/重写撤销/失败重试/共享声音方式）；32/32 相关单测 PASS（含 schema-backup/compaction、material-flow-acceptance、output-self-check、review-guidance、voice/narration pipeline、export identity/quality 等；`unit-focused.txt` 唯一 FAIL 为命令里不存在的测试文件名）。
  - 构建/静态：`typecheck` 0（5.3s）、改动文件 eslint 0、`npm run lint` 全仓既有 31 errors/39 warnings（未改动旧文件、无新增）、`build` 0（80–90.6s）、`build:desktop` 0（2.5s）、schema check「精简结构已是最新」。
  - 真实 Electron（`after-t12/desktop/`）：清宿主 `ELECTRON_RUN_AS_NODE=1` 后以隔离数据根启动，窗口标题「实拍混剪」、HTTP 200、SQLite 创建、API 建项目、优雅关机 `stopped=true pending=0`；同根重启后项目/批次读回一致、再次优雅退出无残留。
- 仍未实测/未完成（导致不 resolved；详见 acceptance.md 每行遗留）：R01 分隔线鼠标拖动；R02 平台筛选/多选/看原片/退出推荐真实 UI；R03 编辑器内代理偏好与三类声音逐项试听；R04 轨道显隐/波形/多选/行筛选/区间重复/包装贴纸轨；R05 鼠标缩放/相邻冲突/Alt 临时关闭磁吸；R06 缩放键/Alt/跨平台差异/Escape 手势；R07 配镜提示定位→预演→取消→采用→刷新完整真实 UI；R08 替代镜头 UI；R09 字幕样式完整字段/贴纸/LUT/整批单条覆盖/锁定恢复/改字不改发声直接断言；R10 背景进度更新期间继续编辑；R11 红色自检不随批量全选通过的 UI 场景；R12 缺产品名/原片离线拦截、真实多选>1 正式渲染（仍为组件 mock）、导出目标文件夹 UI、硬件编码回退；R14 原生文件选择器人工点击/历史托管副本/完整旧库备份→恢复演练（脚本对已是最新库按设计退出 1，仅单测覆盖备份/收敛）/大规模真实旧库桌面复测；R15 无详情页手动稿单条 UI e2e 到正式导出、统一配音显式回退最终构建复测。
- 未运行全量 `npm test --all` / `npm run test:built`（约 50 套件）；方案 C 链前置提取/归纳/对照/建议仍为 03–09 分段套件 + 合成策划种子，未与正式导出串同一浏览器 e2e；六态/候选命中统计本轮未新增采集；所有耗时为合成夹具+回环假模型，不代表生产速度承诺。

