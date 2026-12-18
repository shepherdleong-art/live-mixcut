Status: ready-for-agent
Execution: pending
Blocked by: 05

# 准备素材页的双导入入口与进度反馈

[实施规格](../spec.md) · [交互基线](../prototype.md)

把详情页管理和提取控制从准备脚本的条件分支中拆出。准备素材保留原素材库、筛选、检查器和模型选择。复用单一运行状态，切回脚本页不重复挂载提取控制器。

优先检查 `components/live-mixcut/formula/{FormulaImportPanel,FormulaVideoImportPanel,PreviewProxyDialog}.tsx、components/live-mixcut/viral/{DetailPageSection,SellingPointPanel,ViralScriptPanel}.tsx`。文件位置用于导航，实施前核对当前分支。

## 验收

- [ ] 首页保留店铺、型号、剪辑师、新建或复制批次。实拍使用「选择视频／选择文件夹」，详情页使用「选择详情页图片」，支持顺序、增删及已有库复用；展示任务共享和本批专属的边界。
- [ ] 就绪后展示产品概括、可查看的卖点库及到准备脚本的入口。保留原脚本来源切换，无详情页可进入自备稿路径。09 负责把入口接到真实人群与策划服务，不得在本工单用模拟结果占位。

- [ ] 可先导入任一侧、追加和管理。主动作与当前输入相符，一次开始即可运行。没有详情页仍可分析和手动录入，已有版本可复用。不会因选择图片或切页开始付费调用。
- [ ] 三项进度能看出谁在工作、谁在等待，含已复用、失败、待处理、当前代理及下一条。对照中不提前显示完成或缺镜。展开明细可单独重试与继续。
- [ ] 保留原生选择器、原路径登记、只读、追加去重、重连、停止、代理开关和分析范围。挂载及轮询不重置筛选、输入焦点和滚动。
- [ ] 1280×720、1440×900 下主操作可见，可用键盘打开与关闭弹窗。进度有文字和可访问名称，不靠颜色单独表达。

回归重点为 scripts/material-analysis-feedback.playwright.test.mjs、scripts/live-mixcut-preview-proxy.playwright.test.mjs、scripts/viral-selling-points.playwright.test.mjs。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。

## Comments

