# Issue tracker: Local Markdown

本项目的任务和规格保存在 `.scratch/`，不发布到远程任务系统。

## 文件约定

- 每个功能一个目录：`.scratch/<feature-slug>/`。
- 规格：`spec.md`。
- 实施任务：`issues/<NN>-<slug>.md`，从 01 编号，每项任务一个文件。
- 分诊状态写在任务文件顶部的 `Status:` 行；
  可用值见 `triage-labels.md`。
- 依赖写在 `Blocked by:` 行；中文任务写作“要先做完：”，含义相同。
- 评论与讨论追加到文件末尾的 `## Comments` 下。

## Skill 操作映射

- “发布到任务系统”：在上述目录创建对应 Markdown 文件。
- “获取任务”：读取用户提供的路径或编号对应的任务文件。
- “关闭任务”（close work）：见下节“实施进度”。

## 实施进度

- 进度写在 `Status:` 下一行的 `Execution:`，
  不改 `Status:` 的分诊含义。
- 依赖任务全部 `Execution: resolved` 后才能领取；
  开始前设为 `Execution: claimed` 并保存。
- 验收全部勾选、证据写入 `## Comments` 后，
  设为 `Execution: resolved`。
- 没做完的验收项不能勾选。

## Wayfinding operations

Wayfinder 探索任务使用独立目录 `.scratch/<effort>/`：

- 总览：`map.md`，记录 Notes、Decisions-so-far、Fog。
- 子任务：`issues/NN-<slug>.md`，从 01 编号。
- `Type:` 使用 research、prototype、grilling 或 task。
- `Status:` 使用 open、claimed 或 resolved，区别于分诊标签。
- `Blocked by: NN, NN` 记录依赖；依赖全部 resolved 后才能领取。
- 按编号领取最早的 open、无阻塞任务，工作前保存为 claimed。
- 完成后追加 `## Answer`，设为 resolved，
  再在 `map.md` 的 Decisions-so-far 追加结论摘要和链接。
