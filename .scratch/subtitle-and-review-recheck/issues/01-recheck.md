Status: ready-for-agent
Execution: resolved
Blocked by: 无

- [x] 用实际排时间输入复现字幕越界，验证修复后声音、字幕、镜头同步。
- [x] 说明旧报错并支持单条重试。
- [x] 多条成片中，手动修改后的复检能自动更新，成功可确认，失败可理解。

## Comments

仅在内存副本和测试数据上操作。

2026-12-13 PS838 批次 3。脚本 2 的 M73 有效片段到 4.60 秒，下一句的“下”在 4.44–4.72 秒。旧版排时间生成越界字幕。修复后在数据库内存副本重试原任务，音画取到 4.00 秒，保留“沙发”后的 0.20 秒，字幕到“沙发”为止，制作检查通过，封面进入队列。脚本 1 当前制作检查和封面均成功，重试前后编辑内容不变。

脚本 3 两段画面分别从 2.52–4.76、2.00–4.52 秒前移到 2.28–4.52、1.76–4.28 秒。不主动剪原声。剪辑师已去掉的孤立重复起音仅在首字不超过 0.4 秒、停顿至少 1 秒、同字重说且紧接下文、原片身份相符、保留整句原声时按重说核对。内存副本复检通过，其他台词被截断仍拦截。

旧版运行 node scripts/independent-review-recheck.playwright.test.mjs，复检结束后页面停在 partially_completed / running，10 秒内未找到确认按钮。独立生产构建复测通过，覆盖历史错误弹窗单条重试、不重新配音、手动平移、自动恢复确认、单条确认以及旧镜头画面越界的修复按钮。测试数据由临时库和模拟外部模型提供。

类型检查、git diff --check 通过。运行 scripts/live-mixcut-port/run-tests.mjs 覆盖 scheduling-hard-range、scheduling、generation-progress、execution、media-duration-basis、voice-pipeline、speech-stage、output-edit、manual-media、manual-tts-replacement 和 renderer。补测单口播收尾后再次运行 scheduling-hard-range、scheduling 及类型检查通过。
