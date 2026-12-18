# 方案 C · 原型阅读顺序与验收依据

[正式规格](./spec.md) · [全流程说明](./全流程说明.md) · [完整剪辑回归清单](./editor-regression.md) · [交给 DeepSeek 的提示词](./DeepSeek实施提示词.md)

## 先看哪一版

1. [全流程演示](../../outputs/selling-point-summary-c/方案C-全流程演示.html) 是最新的流程参考。从已有任务的空批次开始，依次体验两类文件导入、人群建议依据、写稿、审稿、生成进度、修改、通过和导出。
2. [选题策划与审脚本表](../../outputs/selling-point-summary-c/方案C-消费人群与痛点选题.html) 直接进入第二步。查看人群、场景、痛点、解法与切入角度。准备脚本只排选题，点击「AI 写脚本」完成后才进入审脚本表查看正文。
3. [准备素材与卖点库](../../outputs/selling-point-summary-c/方案C-准备素材与卖点库.html) 是早期演示，仅用于补看第一步的素材、全局归纳、异常恢复和明细勾选。旧版的写稿布局和按钮已由前两份替代。

**不要把任何一份原型当成正式剪辑或导出界面的设计稿。** 以 [spec.md](./spec.md) 和正式代码中已有能力为准。第三步必须保留正式四区、可调分区、完整时间轴、检查器和所有快捷键。第四步保留服务端审核版本及真实文件交付。不能将原型中的假进度、极简示例、跳过按钮、示例条数限制、模拟写稿或样片带进生产。

## 建议走一遍

- 点击「选择文件夹」「选择详情页图片」，载入两类示例，点「开始准备」。查看向前排一条代理、卖点先就绪、分析按条接续。原型可加速，正式版由真实进度驱动。
- 完成后看卖点库的展开、部分勾选、缺镜和回看素材。从「查看推导示例」核对 M84 放书和 M85 取书如何支撑亲子共读场景，进入「生成选题建议」。
- 切换自动和指定人群。用床头置物分别试亲子共读、小卧室及睡前阅读，修改一条策划，确认其他条与候选画面保持。打开卖点库调整勾选后返回。
- 点击「AI 写脚本」，审全文、改单条、重写与撤销、勾选、返回策划。进入生成设置，检查逐条进度。第一条就绪时即可先审。
- 演示中试换掉方向相反的镜头，撤销、改字幕、通过、导出、返回修改。确认旧审核无法放行新修订。另走只加视频、手动脚本和脚本表路径。

## 原型验证记录

此前已用本机无头 Chrome 和 Playwright 在 1280×720、1440×900 检查主要页面。以下证据只表示离线模拟走通，全部正式实现从 02 开始验收。

| 演示范围 | 操作证据 |
|---|---|
| 导入、逐条队列、查看已就绪状态 | [空批次](../../output/playwright/selling-point-c/flow-01.png) · [运行中](../../output/playwright/selling-point-c/running.png) · [卖点库](../../output/playwright/selling-point-c/library.png) |
| 人群来源、修改、换人群不重排其他条 | [人群依据](../../output/playwright/selling-point-c/flow-02.png) · [选题策划](../../output/playwright/selling-point-c/planning-1440.png) |
| 写稿后转审、单条重写、撤销、选择回读 | [审脚本表](../../output/playwright/selling-point-c/review-1440.png) |
| 参数、进度与首条就绪 | [设置](../../output/playwright/selling-point-c/flow-03.png) · [逐条进度](../../output/playwright/selling-point-c/flow-04.png) |
| 简化示意，仅检查步骤衔接 | [换镜示意](../../output/playwright/selling-point-c/flow-05.png) · [导出示意](../../output/playwright/selling-point-c/flow-06.png) |

## 文件和运行

HTML 为独立离线文件，含本地产品示例。未上传或写入正式工作台。进入新工作树后，被 Git 忽略的 outputs/ 和 output/ 可能不可见，可以从主工作区只读查看；没有媒体时按文字规格、基线与合成测试实施。不要把真实媒体加入 Git。

原型源位于 prototype/。在原仓库根目录具备本机 XQ15A 示例资产时，可用 `node .scratch/selling-point-summary-c/prototype/build.cjs --journey` 构建全流程演示，使用 `--audience` 构建策划和审稿版，无参数构建早期版。check.js、verify-audience.js 与 verify-journey.js 分别检查三版原型，使用 Playwright CLI run-code，测试入口是本机 18463 端口。原型仅模拟，不能替代正式测试。
