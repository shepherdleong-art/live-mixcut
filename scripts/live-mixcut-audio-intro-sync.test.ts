// 片头静音音画同步回归：非公式路径（统一配音／静音占位）必须保留 0.8 秒片头。
//
// 背景：`adelay` 插入的静音帧 PTS 是 NOPTS。旧的非公式链把 `asetpts=PTS-STARTPTS`
// 放在 atrim 之后，对 NOPTS 帧做「本帧 − 首帧」减法会失败，FFmpeg 直接丢掉整段
// 片头静音。上游只要带非零起始 PTS 就会触发——最现实的情况是配乐为 MP3，
// 其 encoder delay 让 start_time ≈ 0.023 s。此时音轨比画面短 0.8 秒，全片音画不同步。
//
// 本用例既断言滤镜图结构，也用真实 FFmpeg 跑时长，并把旧链作为反例一起跑，
// 保证测试本身能复现缺陷（否则就是测了个空壳）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register('./typescript-extension-loader.mjs', import.meta.url);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-intro-sync-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';

const { buildBatchIntroDelayFilter } = await import('../lib/live-mixcut/batch-renderer.ts');
const { probeDurationSec, runFfmpeg } = await import('../lib/ffmpeg.ts');

const INTRO_MS = '800.000';
const INTRO_SAMPLES = 38_400;
const BODY_SEC = 1;
const TOTAL_SEC = 1.8;
const TOLERANCE_SEC = 0.05;

try {
  // ── 1. 滤镜图结构：两条路径都必须在 adelay 后立刻重编时间戳 ──
  const formula = buildBatchIntroDelayFilter({
    formula: true, introDelayMs: INTRO_MS, introSamples: INTRO_SAMPLES, totalDurationSec: TOTAL_SEC,
  });
  const narration = buildBatchIntroDelayFilter({
    formula: false, introDelayMs: INTRO_MS, introSamples: INTRO_SAMPLES, totalDurationSec: TOTAL_SEC,
  });

  assert.match(formula, /adelay=38400S:all=1,asetpts=N\/SR\/TB,apad,atrim=/, '公式路径按样本数延迟并立刻重编时间戳');
  assert.match(narration, /adelay=800\.000\|800\.000,asetpts=N\/SR\/TB,apad,atrim=/, '非公式路径按毫秒延迟并立刻重编时间戳');
  for (const [label, chain] of [['公式路径', formula], ['非公式路径', narration]] as const) {
    assert.ok(!chain.includes('PTS-STARTPTS'), `${label}不得在 adelay 之后使用 PTS-STARTPTS（会丢弃 NOPTS 静音帧）`);
    assert.ok(chain.startsWith('[abody]') && chain.endsWith('[aout]'), `${label}输入输出标签保持 abody→aout`);
  }
  // 非公式路径不加软限幅，保持既有响度行为；公式路径必须保留。
  assert.ok(!narration.includes('aeval'), '非公式路径不引入混音软限幅');
  assert.ok(formula.includes('aeval'), '公式路径保留混音软限幅');

  // ── 2. 真实 FFmpeg：MP3 配乐（非零起始 PTS）走非公式链，片头必须保留 ──
  const voice = path.join(root, 'voice.wav');
  const musicWav = path.join(root, 'music.wav');
  const musicMp3 = path.join(root, 'music.mp3');
  await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1:sample_rate=48000', '-ac', '2', voice]);
  await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=220:duration=1:sample_rate=48000', '-ac', '2', musicWav]);
  await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', musicWav,
    '-c:a', 'libmp3lame', '-b:a', '128k', musicMp3]);

  // 触发条件自检：MP3 必须真的带非零起始 PTS，否则本用例测不到缺陷。
  const { execFileSync } = await import('node:child_process');
  const { resolveFfprobePath } = await import('../lib/ffmpeg.ts');
  const mp3Start = Number(execFileSync(resolveFfprobePath(), [
    '-v', 'error', '-show_entries', 'format=start_time', '-of', 'default=nw=1:nk=1', musicMp3,
  ], { encoding: 'utf8' }).trim());
  assert.ok(mp3Start > 0, `MP3 配乐应带非零起始 PTS（实测 ${mp3Start}），否则用例无法覆盖该缺陷`);

  // 1372 行上游：voice + music → amix → 正文 1 秒的 abody
  const abody = '[0:a][1:a]amix=inputs=2:normalize=0:duration=longest:dropout_transition=0,'
    + `apad,atrim=duration=${BODY_SEC.toFixed(6)},asetpts=PTS-STARTPTS[abody]`;
  const fixedTail = buildBatchIntroDelayFilter({
    formula: false, introDelayMs: INTRO_MS, introSamples: INTRO_SAMPLES, totalDurationSec: TOTAL_SEC,
  });
  // 修复前的链，作为反例：同一份输入必须能复现「丢掉 0.8 秒」。
  const legacyTail = `[abody]adelay=${INTRO_MS}|${INTRO_MS},apad,atrim=duration=${TOTAL_SEC.toFixed(6)},asetpts=PTS-STARTPTS[aout]`;

  const renderTail = async (label: string, tail: string): Promise<number> => {
    const out = path.join(root, `${label}.m4a`);
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', voice, '-i', musicMp3,
      '-filter_complex', `${abody};${tail}`, '-map', '[aout]',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', out]);
    return probeDurationSec(out);
  };

  const legacySec = await renderTail('legacy', legacyTail);
  assert.ok(
    Math.abs(legacySec - TOTAL_SEC) > 0.5,
    `反例链应复现缺陷（期望丢掉约 0.8 秒，实际 ${legacySec.toFixed(3)} 秒）；若这里失败说明触发条件变了，需重新确认缺陷前提`,
  );

  const fixedSec = await renderTail('fixed', fixedTail);
  assert.ok(
    Math.abs(fixedSec - TOTAL_SEC) <= TOLERANCE_SEC,
    `非公式路径必须保留片头静音：期望 ${TOTAL_SEC.toFixed(3)} 秒，实际 ${fixedSec.toFixed(3)} 秒`,
  );

  // WAV 配乐（起始 PTS 为 0）两条链都应正常，确认修复不改变原本正确的场景。
  const wavOut = path.join(root, 'wav.m4a');
  await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', voice, '-i', musicWav,
    '-filter_complex', `${abody};${fixedTail}`, '-map', '[aout]',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2', wavOut]);
  const wavSec = await probeDurationSec(wavOut);
  assert.ok(Math.abs(wavSec - TOTAL_SEC) <= TOLERANCE_SEC, `WAV 配乐同样保留片头静音（实际 ${wavSec.toFixed(3)} 秒）`);

  console.log(`片头同步用例通过：反例 ${legacySec.toFixed(3)}s（复现缺陷）／修复后 ${fixedSec.toFixed(3)}s／WAV ${wavSec.toFixed(3)}s`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
