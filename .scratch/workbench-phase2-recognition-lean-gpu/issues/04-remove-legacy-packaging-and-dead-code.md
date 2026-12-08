Status: ready-for-agent
Execution: open
Blocked by: 无（可立即开始）

# 04 · 清理废弃包装残余与死代码

执行者先保存后续 GPU 对照所需的基准，再清理旧包装脚本、模板和依赖。

## 验收条件

- [ ] **删除前保存导出基准。** 在隔离数据根冻结一条约 30 秒、1080×1920、25 fps 的真实成片，按[工单 06](./06-gpu-zero-copy-compositor-poc.md)的镜头、变速、字幕、LUT、动效和混音要求选样。保存可回放的编排、原片指纹与路径、音轨、字体、LUT、模板和编码设置。分别记录改造前旧版（单条参考）与现行单遍管线（冷、热完整落盘）的耗时和参考 MP4，供 06、07 复用对照（不要求为 07 保留整套 50 条旧版重跑环境）。在 Comments 给出基准位置和复跑命令。
- [ ] 先替换 `checkBatchFormulaExecution`（`lib/live-mixcut/batch-renderer.ts`）和 `resolvePackagingDir` 中对 `package-video.mjs` 的文件检查。用实际参与渲染的模板和资源继续执行正式导出预检及文件一致性复查。
- [ ] 将 `puppeteer-core` 声明为包装模块的直接依赖，更新锁文件、运行时契约、安装和资源复制脚本。保留常驻浏览器及现行模板读取包装变量的接口。
- [ ] 删除 `packaging/package-video.mjs`、`packaging/_t-verify.mjs`、`packaging/templates/overlay-basic/` 和已脱离生产的 HyperFrames 依赖。保留旧任务的模板名回退。其他旧模块和测试夹具逐项核实引用后再删，记录净删除文件数、行数和依赖变化。
- [ ] 执行者从干净依赖安装并构建桌面包，冷启动后让 journal、poster、minimal、variety 四套模板逐一通过「执行检查 → 正式导出」，核对静态封面、包装预览与成片，验证停机。执行 `npm test`、`npm run typecheck`、`npm run lint`、`npm run build && npm run test:built`。

[所属规格](../spec.md)

## Comments
