# 成片质量整改 · 代码审查修复记录

日期：2026-11-12。审查范围：`020e6de...07d30e4` 的 Standards 与 Spec 两轴结果。

## 规格缺口

- **坏配乐没有进入自检** → `output-self-check-facts` 读入 `music.loudnessStatus`，纯计算模块新增黄色 `unleveled_music`；测得出不报，`unmeasured`、`too_short` 或自动音量到上限时提示。测试覆盖 arrangement 事实、unmeasured、too_short 和 measured。
- **短句没有按当前取用区间消失** → `shortEdgeSentences` 只看成片当前 `sourceInUs/sourceOutUs` 内的词；剪掉结尾短句后黄项消失。新增回归用例。
- **提示没有明确镜头或字幕位置** → 自检 finding 增加判别式 `location`（clip / cue / music / body），review context 详情格式化为“第 X 秒；镜头 N”或“字幕 N「...」”，保留原 clipId/cueId/soundId 以兼容跳转和旧界面。

## 维护性问题

- **阈值重复** → 自检改用 `AUTO_GAIN_LIMIT_DB`；导出页用 `RENDER_LOUDNESS_TOLERANCE_LUFS` 生成提示。
- **渲染响度字段重复校验** → `parseRenderedLoudnessFact` 下沉到 `audio-contract`，batch workspace 与 phase E 共用。
- **BGM 持久化重复且跨层依赖** → 新建 `media-core/bgm-loudness.ts`，曲库写入集中到 `persistBgmLoudnessTrack`；导入和扫描共用，无响度列的旧测试库仍兼容。底层音频测量移入 `media-core/audio-loudness.ts`，live-mixcut 只保留响度缓存和业务策略。
- **自检入口过长** → 拆为配乐、声音/口令/短句、静音空档、动作、字幕五个纯计算检查函数，入口只负责组合。
- **浏览器回归发现的派生标记误判** → 排时间渲染在结束重检时不再比较整个 `arrangementJson`；改用正式渲染契约哈希确认音画内容未变，执行检查补写 `productionReady` / `formulaExecution` 不再被误判成人工编辑。
- **25fps 后过期的浏览器断言** → 审片测试按默认 −8 dB、自动调平后的实际混音计算振幅；导出/包装测试按真实 5.68 秒正文、20 帧封面核对总帧数和源区间。

## 验证

- `live-mixcut-output-self-check.test.ts`
- `live-mixcut-voice-pipeline.test.ts`
- `live-mixcut-bgm-loudness.test.ts`
- `live-mixcut-audio-loudness.test.ts`
- `live-mixcut-renderer.test.ts`
- `live-mixcut-export-quality.test.ts`
- `live-mixcut-export-identity.test.ts`
- `live-mixcut-output-edit.test.ts`
- `live-mixcut-settings.test.ts`
- `npx tsc --noEmit`
- `npm test`
- 改动文件 ESLint
- 生产构建后的 `independent-review-editing`、`independent-export-versioning`、`independent-packaging` 浏览器主链
