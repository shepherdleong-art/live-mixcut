Status: ready-for-agent
Execution: resolved
Blocked by: 无

- [x] 生成进度与脚本表单分开显示，审片区与导航不重叠。
- [x] 验证公式原片时长报错，保留对无效取段的检查。
- [x] 验证材质文案与细节镜头的对应，核对约束和无匹配时的行为。

## Comments

2026-12-13 在当前工作区复用本地 ad11e48 和 085617a 的进度与时长修复。生成后保留设置页，明细默认收起，审片导航常驻。新 AI 稿的生成入口把已选模型传给逐句配镜，按勾选的稿件调用，复用有效排序。旧 AI 稿只在新一轮生成时对无候选的自动细节镜头补选。明确导入、人工指定及此前成片不改。

- 在 PS838 批次 2 的只读记录中查到 17 个非口播镜头全部没有候选。数据库内存副本复测脚本 1 的「这皮面谁懂啊」从 M1 改选 M27，脚本 2 的「这张先摸皮面」从 M7 改选 M62，「面料用头层牛皮」从 M9 改选 M27，「皮纹近看清晰」从 M10 改选 M23。逐一核对原片抽帧，见 outputs/verification/ps838-shot-match/PS838-逐句选镜对照.html。没有提交真实生成或导出。
- 脚本 1 的 IMG_1074.MP4 画面 5.485 秒，音轨和容器 6.043855 秒。内存副本上原保存版本调用 resolveFormulaRenderAudio 通过。保持对越界、受保护台词和内容指纹的检查。
- npm run typecheck、npm run build、git diff --check 通过。运行 scripts/live-mixcut-port/run-tests.mjs，覆盖 viral-planner、viral-schedule、viral-review-confirm、viral-review-edit、live-mixcut-automatic-detail-shots、live-mixcut-generation、generation-boundary-snapshot-v2、generation-progress、media-duration-basis、execution、renderer、scheduling、scheduling-hard-range、voice-pipeline、duration、media-duration-fallback。
- 正式构建上的 independent-batch-status、independent-single-output、viral-review-confirm、viral-review-edit 四个浏览器用例通过。模型答复采用测试数据。验证 1280×620 明细展开和设置可达性，1417×620 及 1417×900 审片时两层导航和编辑区无重叠。
