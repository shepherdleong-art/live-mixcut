# 工单 02：辅助 AI 服务配置验收

2026-10-29，基于工单 01 的 `ec15854` 实现。原 Creative Studio 固定提交 `25bbbe25d7cce0ce1c5d0e73a4b6c6cdc2db1309` 只读；本工单没有复制原业务库、密钥、`.env.local`、`config.yaml`、虚拟环境或安装目录。

## 实现与边界

- 设置只展示文本／视觉理解、原声识别和口播配音。保留四种理解协议、公司／直连范围、视觉能力开关、火山 ASR、V-API 和豆包 TTS 的现有适配器。
- 保留公司 GPT/Luna 预设的连接与模型身份，独立空库的密钥为空。可选 LiteLLM 启停脚本只使用本项目的运行时和独立配置；配置根与状态／数据根可以不同，代理仅监听回环地址。
- 理解模型读取设置时带回连接地址，内置模型修改后的名称正确回读。ASR 设置先通过现有迁移门禁，首次使用无需先创建任务。
- 保留原有各类环境配置规则；明确停用阻止调用。编辑密钥留空保留，清除操作独立执行；读取响应不含明文密钥。
- 两条 TTS 协议的上游失败响应不再把任意正文或响应头转给界面；返回受控的 HTTP 状态／数值服务码和操作提示，避免上游回显密钥。
- 公司服务、COS、数据位置及首次配置见根目录 `README.md`。没有增加供应商协议或无关生成入口。

## 自动与生产界面验证

`node scripts/independent-ai-settings.test.ts` 通过。测试使用独立临时空库和公开设置路由，覆盖首次 ASR 读取、公司预设无密钥、理解模型创建／编辑／停用、关闭数据库后的回读、ASR 数据库优先与停用阻止环境兜底、TTS 保存／停用、响应脱敏。理解模型调用使用真实注册适配器，仅替代其外部 HTTP 响应。TTS 预览失败故意包含测试密钥，确认不会返回界面。公司健康检查使用受控回环 HTTP 服务。

TDD 曾分别复现：空库 ASR 设置返回 503、理解模型缺少已保存连接地址、停用提示为空原因、公司配置与数据根不一致、内置模型名称不回读、两条 TTS 错误正文回显测试密钥。对应公开接口检查修正后通过。

`node scripts/independent-ai-settings.playwright.test.mjs` 在真实 `.next/standalone/server.js` 上通过，未拦截应用 API。隔离临时数据根，浏览器使用本项目独立准备的固定版 Chrome：

1. 初始缺配置提示可见，页面没有图片生成、视频生成等设置入口。
2. 在界面添加理解模型，保存后编辑连接地址与名称，留空密钥不丢失，停用后状态正确。
3. 在界面保存 ASR 和 TTS 服务，停用后显示已停用；TTS 空密钥保存保留已有值。
4. 停止生产服务并用相同数据根启动新进程，三类公开设置响应与重启前完全一致；界面仍显示保存后的模型与停用状态。
5. 设置响应与服务输出不含测试密钥，无浏览器页面错误。没有触发识别、分析或试听请求。

截图与机器报告已保存：

- [理解模型重启回读](02-settings/understanding-after-restart.png)
- [TTS 保存与停用](02-settings/tts-saved-disabled.png)
- [机器报告](02-settings/report.json)

`node scripts/independent-company-startup.test.mjs` 通过。以临时健康服务可执行文件替代 LiteLLM 本体，实际执行启停脚本，验证数据根中的配置、回环绑定、重复启动、停止及状态文件清理。没有访问网关或模型。

复用的六项回归全部通过：`script-provider-sse`、`script-provider-stream-adapters`、`final-edit-tts`、`final-edit-doubao-tts`、`live-mixcut-narration`、`live-mixcut-asr-provider`。由 `scripts/live-mixcut-port/run-tests.mjs` 提供逐项隔离数据根；外部响应为替代值，配音音频文件、标准化、时长和缓存检查真实执行。测试中的旧 TTS 速度兼容导入已改为保留的 `media-core` 接口。

`npm run typecheck`、`npm run build:desktop`、`npm run build` 均通过；`npm run lint` 为 0 错误、3 条既有 unused 警告。静态与构建检查未使用真实服务。

## 验收限制

本工单证明配置、适配器连接和错误反馈的技术行为。真实公司网关、COS、付费模型与用户音色质量未调用或验收；用户在独立应用配置自己的服务后完成最终业务审片。Mac 原生应用生命周期证据沿用前置工单 01，本工单的设置界面证据为真实生产服务浏览器验证。
