# Issue tracker: Local Markdown

本项目的任务和规格保存在 `.scratch/`，不发布到远程任务系统。

## 文件约定

- 每个功能一个目录：`.scratch/<feature-slug>/`。
- 规格：`spec.md`。
- 实施任务：`issues/<NN>-<slug>.md`，从 01 编号，每项任务一个文件。
- 分诊状态写在任务文件顶部的 `Status:` 行；
  可用值见 `triage-labels.md`。
- 评论与讨论追加到文件末尾的 `## Comments` 下。

## Skill 操作映射

- “发布到任务系统”：在上述目录创建对应 Markdown 文件。
- “获取任务”：读取用户提供的路径或编号对应的任务文件。

## Wayfinder 探索任务

此类任务使用独立目录 `.scratch/<effort>/`：

- 总览：`map.md`，记录 Notes、Decisions-so-far、Fog。
- 子任务：`issues/NN-<slug>.md`，从 01 编号。
- `Type:` 使用 research、prototype、grilling 或 task。
- `Status:` 使用 open、claimed 或 resolved，区别于分诊标签。
- `Blocked by: NN, NN` 记录依赖；依赖全部 resolved 后才能领取。
- 按编号领取最早的 open、无阻塞任务，工作前保存为 claimed。
- 完成后追加 `## Answer`，设为 resolved，并在总览记录结论与链接。
