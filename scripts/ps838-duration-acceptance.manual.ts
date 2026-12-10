/**
 * PS838 真片：原片时长口径验收（不需要任何 AI 模型）。
 *
 * 用规格点名的 IMG_1074.MP4 复验「画面 5.485 秒、音轨约 6.044 秒」：
 * 合法取段必须通过，越界必须报出素材、入出点、实际可用范围和处理入口，
 * 脚本预估时长不参与原片越界判断。
 *
 * 用法：node scripts/ps838-duration-acceptance.manual.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

register('./typescript-extension-loader.mjs', import.meta.url);

const sourceDir = process.env.PS838_DIR ?? 'H:\\2026\\十二月AI\\20261204-PS838';
const fileName = process.env.PS838_DURATION_FILE ?? 'IMG_1074.MP4';
const filePath = path.join(sourceDir, fileName);

const { probeVideoMedia } = await import('../lib/ffmpeg.ts');
const { mediaDurationBases, pictureRangeViolation, sourceAudioRangeViolation, matchesFrozenDuration } =
  await import('../lib/live-mixcut/media-duration-basis.ts');

const media = await probeVideoMedia(filePath);
const bases = mediaDurationBases(media);
const label = { assetId: 'ps838-img-1074', fileName, logicalCode: 'IMG_1074' };

console.log(JSON.stringify({
  fileName,
  containerDurationUs: media.durationUs,
  videoDurationUs: media.videoDurationUs,
  audioDurationUs: media.audioDurationUs,
  hasAudio: media.hasAudio,
  fps: media.fps,
  bases,
}, null, 2));

const checks: Array<{ name: string; pass: boolean; detail: unknown }> = [];
function check(name: string, pass: boolean, detail: unknown): void {
  checks.push({ name, pass, detail });
}

check('画面时长按视频流读到 5.485 秒', media.videoDurationUs === 5_485_000, media.videoDurationUs);
check('画面长度按 25fps 向内对齐到 5.480 秒', bases.pictureUs === 5_480_000, bases.pictureUs);
check('音轨时长读到约 6.044 秒', Math.abs((media.audioDurationUs ?? 0) - 6_043_855) <= 1_000,
  media.audioDurationUs);
check('容器时长仍是 6.044 秒（旧字段兼容）', Math.abs(media.durationUs - 6_043_855) <= 1_000, media.durationUs);
check('画面与音轨口径不同，不能混用', media.videoDurationUs !== media.audioDurationUs,
  [media.videoDurationUs, media.audioDurationUs]);
check('两档都来自真实视频流和音轨，不是容器回退', bases.pictureFromStream && bases.audioFromStream, bases);

// 合法取段：出点落在真实画面内、原声取到音轨内 —— 必须放行。
const legalPicture = pictureRangeViolation(bases, { ...label, range: { inUs: 0, outUs: 5_400_000 } });
const legalAudio = sourceAudioRangeViolation(bases, { ...label, range: { inUs: 3_200_000, outUs: 5_480_000 } });
check('画面出点 5.4 秒合法', legalPicture === null, legalPicture);
check('原声区间落在音轨内合法', legalAudio === null, legalAudio);
// 旧口径会把 5.4 秒判成超出「画面」：容器 6.044 秒时它其实不报错，
// 真正的误报出现在 5.48–6.04 这半秒——画面已经结束，旧口径仍认为够用。
const oldBasisTraps = pictureRangeViolation(bases, { ...label, range: { inUs: 0, outUs: 5_600_000 } });
check('5.6 秒（旧口径会放行的区间）现在报越界', Boolean(oldBasisTraps), oldBasisTraps);

// 冻结依据用容器时长（旧口径）时必须跨口径匹配，不能误报。
check('冻结依据记容器时长 6.043855 秒不误报', matchesFrozenDuration(bases, 6_043_855), null);
check('冻结依据记画面时长 5.485 秒也匹配', matchesFrozenDuration(bases, 5_485_000), null);

// 真实越界：出点超过真实画面 5.485 秒。
const pictureBeyond = pictureRangeViolation(bases, { ...label, range: { inUs: 0, outUs: 5_520_000 } });
check('画面出点 5.52 秒报越界', Boolean(pictureBeyond), pictureBeyond);
check('越界提示写明素材编号或文件名', Boolean(pictureBeyond?.includes('IMG_1074') || pictureBeyond?.includes(fileName)),
  pictureBeyond);
check('越界提示写明所选入出点', Boolean(pictureBeyond?.includes('5.520')), pictureBeyond);
check('越界提示分开写画面长度与音轨长度',
  Boolean(pictureBeyond?.includes('5.480')) && Boolean(pictureBeyond?.includes('6.044')), pictureBeyond);
check('越界提示给处理入口', Boolean(pictureBeyond?.includes('重试核验')), pictureBeyond);

// 原声越界：超出音轨长度。
const audioBeyond = sourceAudioRangeViolation(bases, { ...label, range: { inUs: 5_900_000, outUs: 6_500_000 } });
check('原声区间超出音轨报越界', Boolean(audioBeyond), audioBeyond);
check('原声越界提示区分音轨与画面', Boolean(audioBeyond?.includes('音轨只有')) && Boolean(audioBeyond?.includes('画面')),
  audioBeyond);

// 脚本预估时长只作说明、不参与判定：带一个远超原片的预估，结论不变。
const withEstimate = pictureRangeViolation(bases, { ...label, estimatedDurationUs: 41_000_000,
  range: { inUs: 0, outUs: 5_400_000 } });
const withoutEstimate = pictureRangeViolation(bases, { ...label, range: { inUs: 0, outUs: 5_400_000 } });
check('脚本预估时长不改变合法判定', withEstimate === null && withoutEstimate === null, { withEstimate, withoutEstimate });
const beyondWithEstimate = pictureRangeViolation(bases, { ...label, estimatedDurationUs: 41_000_000,
  range: { inUs: 0, outUs: 5_520_000 } });
check('脚本预估时长不改变越界判定', Boolean(beyondWithEstimate) === Boolean(pictureBeyond), beyondWithEstimate);
check('越界提示里写出脚本预估时长（只作说明）', Boolean(beyondWithEstimate?.includes('脚本预估 41.000 秒')),
  beyondWithEstimate);

const failed = checks.filter(item => !item.pass);
const evidenceDir = path.join('.cache', 'ps838-live-evidence');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, 'duration-acceptance.json'),
  JSON.stringify({ fileName, media: {
    durationUs: media.durationUs, videoDurationUs: media.videoDurationUs, audioDurationUs: media.audioDurationUs,
    fps: media.fps, hasAudio: media.hasAudio,
  }, bases, checks, passed: failed.length === 0 }, null, 2));

for (const item of checks) console.log(`${item.pass ? 'PASS' : 'FAIL'} ${item.name}${item.pass ? '' : ` → ${JSON.stringify(item.detail)}`}`);
console.log(`\n${checks.length - failed.length}/${checks.length} 通过`);
process.exit(failed.length ? 1 : 0);
