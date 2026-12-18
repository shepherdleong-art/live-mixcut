Status: ready-for-agent
Execution: claimed
Blocked by: 10

# 生成设置、逐条进度与正式检查成片交接

[实施规格](../spec.md) · [流程说明](../全流程说明.md) · [正式剪辑保护](../editor-regression.md)

沿用正式生成、检查成片和导出体系。把已审稿及计划依据接入现有设置、进度和定位，检查页仍由现有编辑器渲染。进度状态可从当前批次找回，不能新建一条只支持原型动作的制作链路。

优先检查 FormulaGenerationSettings.tsx、FormulaProductionSettingsPanel.tsx、FormulaGenerationProgressPanel.tsx、LiveMixcutTaskPanel.tsx、BatchStepReview.tsx、BatchUnifiedReviewWorkspace.tsx、BatchStepExport.tsx 及已有制作队列。根据当前分支核对实际位置，原型只用来理解用户操作。

## 验收

- [ ] 保存后进入生成设置，脚本与勾选修订一致。修改选择、回素材处理和返回后，平台、份数、外部录音、语速音色试听、BGM、画幅、字幕、包装、贴纸、封面、锁定、LUT 及手工设置不丢失。
- [ ] 策划与设置共用声音方式，后改声音时解释受影响口播和重算范围。最终配镜读已审文字与现行硬约束，人工编号公式与手工锁定继续有效，不能用策划候选直接替代最终取段。
- [ ] 制作进度显示就绪、等待、配镜、配音、排时间、待补镜和失败，支持已有暂停、继续、停止、单项重试和原声核对。首条就绪即可进入现有完整时间轴，其他条继续制作；切页可回看进度，不抢焦点。
- [ ] 在现有工作台定位 M84/M85 方向冲突、比较、换镜和撤销，未明确采用不覆盖。只改当前条；修改后旧审核结果不能放行新版本。不得删减四区和任一原有入口。
- [ ] 只导出已通过的当前版。正式渲染使用原片，导出进度与制作进度分开。失败可重试、旧正式版可访问、返修标未导出、新版成功后更新。按完整剪辑清单逐项验证。

在 scripts/ 下优先扩展 live-mixcut-generation-progress.test.ts、independent-review-editing.playwright.test.mjs、live-mixcut-export-progress.playwright.test.mjs、independent-export-versioning.playwright.test.mjs。记录命令、使用的隔离数据和未覆盖范围。

## Comments
