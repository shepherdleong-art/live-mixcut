Status: ready-for-agent
Execution: resolved
Blocked by: 无

# 01 · 准备素材移除桌面复制与网页上传

桌面端保留原生“选择视频”和“选择文件夹”，网页版保留素材管理和分析。同步更正两端入口说明与领域约定。

## 验收条件

- [x] 桌面端“导入与分析”不再渲染“托管复制”、两个复制按钮、隐藏上传输入框和容量说明。只提供原生选择器，选择取消不改动素材。
- [x] 网页版不提供实拍视频文件、文件夹选择、上传重试或大小限制。无素材时指向桌面端，已有素材的浏览、分析、分类、有效片段编辑和预览仍可操作。桥接未就绪时不闪现上传入口。
- [x] 用桌面文件和文件夹分别导入，验证子目录、排除代理和半成品、大文件、重复素材、同大小不同内容、进度、单条失败、停止后重试、首次代理提示及冻结批次限制。没有新增托管副本，原片未被写入。
- [x] 清理该面板专属的上传逻辑和无效状态，保留共享的筛选及历史来源读取能力。更新预览代理对话框、离线提示和空状态，避免引导用户点击不存在的按钮。
- [x] 以用户本次决定补记 ADR-0006 修订并同步术语表，明确网页版新增原片、历史托管副本和其他文件上传的边界。附两端截图和自动化验证结果。

[所属规格](../spec.md)

## Comments

### 2026-12-16 · 工单 01 验收

在 t01/prepare-materials 接手 67c1948 上的未提交实现，快进合入 spec/linked-import-and-proxy-gpu 的 5c2052b。构建与测试显式设置 LIVE_MIXCUT_DATA_ROOT 和 CREATIVE_STUDIO_DATA_ROOT，测试服务使用同一个独立临时目录，未使用工作台现有数据。缺少包装依赖时先运行 npm run setup:packaging，随后 npm run build 通过。

- node scripts/live-mixcut-desktop-picker.test.ts 和 node scripts/live-mixcut-desktop-linked-import.test.ts 通过。替代系统文件选择对话框，执行桌面 IPC、真实登记路由和临时数据库。覆盖两种取消、子目录、排除代理及半成品、超过 256 MiB、去重与碰撞、进度、坏文件、停止和冻结拒绝。检查来源、文件内容、修改时间和目录，未产生托管副本。
- node scripts/live-mixcut-prepare-materials.playwright.test.mjs 通过。生产构建中先以无桥接页面验证空状态，再注入测试桥接走真实登记路由，最后用全新无桥接页面浏览、预览、分类并保存使用全片。覆盖同大小不同内容、单条失败后继续、停止重试和首次代理提示。最终 7 条，浏览器托管上传请求 0 次。[结果](../evidence/01/result.json) · [桌面入口](../evidence/01/desktop-empty.png) · [首次代理提示](../evidence/01/desktop-folder-first-run.png) · [网页空状态](../evidence/01/web-empty-no-upload.png) · [网页已有素材](../evidence/01/web-existing-material.png)
- node scripts/live-mixcut-material-model.playwright.test.mjs 初跑因页面拦截不到 Node 桥接请求，模拟批次一直为空。改为网页版重新打开已有素材批次后通过，验证选模型、显式分析、停止和刷新不自动重跑，模型请求使用替身。node scripts/live-mixcut-material-range.playwright.test.mjs 通过，验证拖动、选段播放和保存回读。
- 移除准备素材面板的上传控件及分组、重试、限额状态，保留历史来源读取和共享筛选。已同步空状态、离线指引、代理说明、GLOSSARY 与 ADR-0006。变更的 20 个脚本均通过 node --check，其他迁移脚本未逐项运行。跨审片流程与历史混合来源完整回归归工单 03。
