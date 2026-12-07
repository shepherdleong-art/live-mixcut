# 公司侧边车（LiteLLM）启停的 Windows 已知缺口

2026-12-07，分支 `t06-fix/rev-r3`（基线 `integration/workbench-lean-and-100x` tip）。

## 缺口是什么

仓库里 4 条曾因 Windows 被整体跳过的独立验收中，媒体子进程回收与探测子进程回收两条
（`scripts/independent-media-shutdown.test.mjs`、`scripts/independent-probe-shutdown.test.mjs`）
已经改成在 Windows 真跑。剩下两条公司侧边车用例仍只覆盖 POSIX，在 Windows 上直接
`SKIP` 退出，**没有任何断言被执行**：

- `scripts/independent-company-startup.test.mjs`：数据根隔离、侧边车启动/重复启动、
  公开健康接口 `ready`、停止脚本清理 `stack.json` 和端口。
- `scripts/independent-npm-company-launcher.test.mjs`：真实 `npm start` / `npm run dev`
  启动器下的项目级配置回退、数据根配置优先级、显式应用根保留，以及 sidecar 停止。

这两条在 Windows 上**未覆盖**，不能把它们当成已通过，也不能用别的用例声称等价覆盖。

## 为什么在 Windows 上不适用

两条用例都直接依赖 POSIX 的启动约定：

1. 用 `/bin/bash` 执行 `scripts/start-litellm.sh` / `scripts/stop-litellm.sh`；
   Windows 没有 `/bin/bash`。
2. 可执行文件固定在 POSIX 虚拟环境布局 `.venv-litellm/bin/litellm`（带 shebang 的
   Node 脚本、依赖可执行位）；Windows 虚拟环境的入口是
   `.venv-litellm/Scripts/litellm.exe`，由 `scripts/windows/litellm.mjs` 启停。
3. 停止依赖可捕获的 `SIGTERM` 和进程组语义；Windows 的 `SIGTERM` 等价
   `TerminateProcess`，没有可捕获的优雅停止，必须改走 `stop-litellm.cmd` /
   `scripts/windows/litellm.mjs stop` 的真实契约。

因此把这两条原样搬上 Windows 不是「补个分支」的问题，而是另一套启动入口和另一套
停止契约。

## 现在有没有任何间接覆盖

**没有覆盖侧边车启停本身。** 具体边界：

- `scripts/independent-inflight-shutdown.test.mjs` 在 Windows 上跑 `/api/shutdown`，
  验证的是「服务退出前把在途任务落账为 interrupted」；它不启动、不停止 LiteLLM
  侧边车，也不检查 `stack.json`、侧边车端口关闭或侧边车进程回收。二者不是等价覆盖。
- `scripts/windows/litellm.mjs` 是 Windows 侧边车的真实实现入口，但目前**没有任何**
  自动化验收测试引用它（全仓库检索 `litellm.mjs` 只命中启动脚本和说明文档）。
- `app/api/company-provider/health` 与 `lib/company-provider-runtime.ts` 的健康检查只
  在别的用例里被顺带调用，不验证侧边车生命周期。

结论：Windows 上公司侧边车的启停、配置发现、状态文件和停止清理全部是已知缺口。

## 后续怎么补

1. 新增 Windows 验收用例（例如 `scripts/independent-windows-company-sidecar.test.mjs`）：
   在隔离数据根里放置 `.venv-litellm/Scripts/litellm.exe` 的健康端点夹具和
   `config.yaml`，通过 `node scripts/windows/litellm.mjs start|stop|status` 验证：
   - 启动后 `storage/run/stack.json` 记录真实 `litellmPid` / `litellmPort`；
   - 公开健康接口返回 `ready`，且启动幂等；
   - 停止后端口关闭、`stack.json` 清理、侧边车进程确实退出；
   - 数据根配置优先于项目根配置，显式 `CREATIVE_STUDIO_APPLICATION_ROOT` 在
     `npm run dev` 下仍被保留。
2. 再补一条 `start-litellm.cmd` / `start-desktop.cmd` 级别的入口测试，确认它们调用
   的是 `scripts/windows/litellm.mjs` 而不是 POSIX 脚本。
3. 在通过之前，这 4 条独立验收在 Windows 上的真实覆盖数应记为 **2/4**；本文件是
   剩余 2 条的已知缺口登记，不能作为通过证据。
