# 最终集成审查

2026-10-30。十项工单全部完成并合入后，按 `code-review` 技能对实际集成分支执行规范、规格两轴独立审查。固定比较为 `23bf2541877a310d08d7536c370f09106fc52145...6d671bdbfe198f5d62ffa3cc92cc6d7f341f040c`，对应 60 个提交、769 个变更文件；已确认固定点有效、差异非空、原始目标工作区干净。[固定上下文](final-review/context.json)保留提交列表与来源。

## Standards

初审 0 项发现：硬性规范违规 0，可行动代码异味 0，最高剩余优先级无。审查依据为本项目 `AGENTS.md`、领域术语、Agent 约定及 ADR，并将既有模块复用要求置于通用代码异味启发式之前。[完整规范报告](final-review/standards-initial.md)保持原文。

## Spec

初审 1 项 P2：V2 成片已经制作、审核和导出，批次侧栏仍显示“待生成·未生成”；重开后变为“制作中·已生成”。真实 Mac 观察与代码定位一致：列表未随工作区刷新，批次聚合状态也未随完成推进。对应规格用户故事 25 和工单 06 的真实制作进度要求。[完整规格报告](final-review/spec-initial.md)保持原文。

该项由同一实施代理修复，核心提交 `076a6eb`、固定候选 `f31a57f7d45485837e306fb168b044d9e52890af`，合入集成 `212f0d91181a11139cdc2dbfffa3dbb4c81bdc0b`。当前版本的制作检查、封面就绪与所选输出形成统一聚合，worker 收尾及公开读取共用并保存状态，页面同步当前行并轮询兄弟批次。导出位置的只读 helper 拆分仅用于解除导入环，目录与命名规则不变。[修复记录及真实公开主链](final-batch-status-fix.md)保留红绿、部分失败、全失败、控制、重试、输入隔离和重启证据。

两轴独立复核固定候选后，Standards 新增／剩余 0 项，Spec 原 P2 已解决、剩余 0 项；最高剩余项均无。详见[规范复核](final-review/standards-recheck.md)与[规格复核](final-review/spec-recheck.md)。规范轴通过没有替代规格轴修复。

证据解读：修复报告 JSON 中的 `sidebar` 字段是等待最终完成断言前抓取的早期快照，可能仍含“制作中”。脚本随后实际等待“已完成”，刷新后再次断言，并执行完整边界用例；不能把这个早期字段称为最终屏幕。原始 JSON 保持不改。

统一复验随后发现正式导出衔接的回归。`212f0d9` 的正式渲染成功后，页面仍停留在渲染中，没有自动发布。精确 standalone 搬移链与原生链均复现；归档任务实际约 21 秒即成功，不能将十分钟等待失败写成编码器挂住。[搬移链原始响应](final-review/portable-auto-publication-red.json)、[失败页面](final-review/portable-auto-publication-red.png)和[原生分层观察](final-review/native-progress-and-auto-publication-red.json)保留事实。此前两轴复核只覆盖固定候选，没有豁免随后发现的实际回归。

同一实施代理以真实公开主链建立最小红绿回归，提交 `712d700`，合入当前产品提交 `0fef0edf4caee9c1a212111b5635cce2fdb0ac2a`。修复仅调整任务面板的轮询条件：当前版本正式渲染仍 queued/running 且控制状态允许运行时继续回读，不因批次制作状态已完成而中断自动发布。没有改动审核与发布门禁。[修复记录](auto-publication-fix.md)区分因果探针和正常验证，并保留 9 组真实公开回归，包括发布失败保护和 UI 重试。

两轴再次独立复核该修复后，Standards 新增／剩余 0 项，Spec 新增／剩余 0 项，最高剩余优先级均无。[规范发布复核](final-review/standards-publication-recheck.md)和[规格发布复核](final-review/spec-publication-recheck.md)保持原文。

当前产品提交的 52/52 回归、原目标主应用／桌面构建、精确 Git 归档主应用／桌面构建均通过。仅搬移最终 standalone 的完整主链也通过，包含三次 f3 实际渲染、自动发布、版本归档、失败保护、重试和播放器。最终原生复验通过新字幕修订强制新渲染，只点一次导出后自动发布成功；Finder、实际播放、取消退出、确认退出和重开回读均通过，模型调用未增加。源码与构建 ID、原生分阶段边界和实际媒体见[最终完成记录](final-completion.md)。

## 工作树处理

06、07、08、09 工作树已通过应用正式归档，所需忽略媒体先保存到原始目标项目。01–05 及交付准备树的归档被应用占用保护拒绝，原文为 `Another active task still uses this worktree.`；最终修复树已完成并保存忽略证据，但作为当前聊天主工作区被拒绝移除，原文为 `The task's primary checkout cannot be removed.`。[处理记录](final-review/worktree-cleanup.json)保留边界。这是应用的所有权保护，不是自动审批拒绝；没有强制删除或改动其他聊天。

技术验收继续使用隔离测试素材和本机可控外部 AI 响应；真实模型与产品素材的最终业务审片由用户按方案 A 完成。
