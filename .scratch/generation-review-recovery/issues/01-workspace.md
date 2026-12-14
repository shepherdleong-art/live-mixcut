Status: ready-for-agent
Execution: resolved
Blocked by: 无

# 处理生成及审片问题

- [x] 生成后进度、设置和导航可达。
- [x] 回放 XC1A 逐句候选，持续镜头不因没有离散完成时点全被过滤。
- [x] 真实片段不被占位遮住，原有草稿可处理，保留补镜校验及撤销。
- [x] 精简审片顶栏，核验预览和时间轴。

## Comments

2026-12-14

- 只读 XC1A 批次 2，脚本 1 第 3 句 6.08–9.32 秒旧占位与 C1001、C1002 相交。读取按输出帧减去实际片段，保留原始缺口供核对、撤销，采用当前画面时按当前版本重算。只改时间轴显示不直接解除审核限制。
- 冻结判断回放。旧逻辑把候选 moment 当成文案要求的动作，还要求持续动作存在 doneUs。修改后脚本 2 各句合格数从 0/0/0/0/0 变成 8/8/8/8/8，脚本 3 从 7/0/0/0/7 变成 7/3/5/5/7。脚本 1 要求翻过床架，仍不能把横移镜头判成翻转。旧稿 8 处实缺有本句推荐，未改写正式批次。
- 对照 [creative-studio 的音频优先匹配](https://github.com/shepherdleong-art/creative-studio/blob/b1906b04fdc5b866b0ae6bf6f9a60515d839978b/lib/final-edit/audio-first-matcher.ts#L493-L604)。该工作台按句匹配，在时长与复用上限内拼接场景，仍无可用场景才报告缺口。本工作台保留 ADR-0002 的同句合格范围，没有引入跨句凑数。
- 本地模拟模型通过逐句配镜、进度归并、缺口草稿、手动补镜及真实临时媒体导出测试。覆盖旧判断推荐、两个镜头相接、部分覆盖、确认时版本冲突、仅消费已补部分，剩余缺口继续阻止出片。
- 隔离生产构建、TypeScript 与改动文件 ESLint 通过。构建仍提示已有的 FFmpeg 文件路径追踪警告。未触发真实模型或重新生成正式批次。
- 最终独立浏览器验收通过 `scripts/independent-batch-status.playwright.test.mjs`、`scripts/live-mixcut-gap-preview.playwright.test.mjs`、`scripts/live-mixcut-manual-shot-recovery.playwright.test.mjs`。验证生成按钮与进度可同时看到、620/900 像素高窗口导航不遮挡、拖入只预选不挤动时间轴、手工补齐后续做、重新打开旧占位时实际预览帧非黑且采用画面前后镜头一致。证据位于 `.cache/review-evidence-jHx4qD/`。
