Status: ready-for-agent
Execution: resolved
Blocked by: 02 为一条素材生成并播放 720p 代理

# 03 · 跨批次复用代理，重新导入不串片

同一原片被多个批次使用时，共享已生成的代理。剪辑师可以重新扫描整个素材文件夹，并继续按原片编号、分析和选片。

## 验收条件

- [x] 两个批次同时为同一原片申请代理，只执行一次生成，两个批次均能打开同一成品。再次打开或重试时沿用已有登记的素材身份和对应关系。
- [x] 同一目录中放入同名异扩展原片，分别生成并播放，核对各自画面；预先放入重名的无关文件，生成后其内容保持完整。
- [x] 重新导入含原片、代理和未完成文件的目录，核对编号、分析和正式候选清单：工作台产出的代理及未完成文件均被跳过，原片仍可选用。

[所属规格](../spec.md)

## Comments

2026-11-20 实施完成。

- 代理身份 = 素材 + 原片指纹 + 规格版本，登记表按 `UNIQUE(projectId, assetId, profileVersion)` 只保留一份；批次开关只控制准备任务。`generate` 遇到已 `ready`/`not_needed` 直接复用，不再编码。
- 同名异扩展：`resolvePreviewProxyTarget` 先试 `<基名>_proxy.mp4`，被其他素材占用或存在无关同名文件时追加指纹短码，分别定位；预置的无关同名文件保持原样。
- 重新导入：桌面目录扫描跳过 `proxy/` 与 `*_proxy*.mp4`；浏览器上传与 `/assets/import` 服务端用 `isPreviewProxyUpload` 静默跳过代理和 `.part.mp4`；`parseMaterialFilename` 继续把 `PROXY/预览/代理` 标为 `preview` 排除。
- 证据：`scripts/live-mixcut-preview-proxy.test.ts` 覆盖两批次共用同一成品（mtime 不变）、同名异扩展不串片、无关同名文件内容不变、`groupFormulaVideoUploads` 只保留原片。