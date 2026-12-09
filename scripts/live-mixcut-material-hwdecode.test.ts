/**
 * 工单 02：宫格硬解抽帧、回退与冷却。
 *
 * 全部用例都靠注入 `run`，无 GPU 机器同样通过：探测/生产都是模拟的，
 * 只有"实机硬解对照"一节会在探测到硬解时跑真实 ffmpeg。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isQuarterTurnDisplayMatrix, resolveFfmpegPath, runFfmpeg } from '../lib/ffmpeg.ts';
import {
  CPU_MATERIAL_DECODE_PLAN, classifyMaterialDecodeFault, createMaterialDecodeAccelerator,
  materialDecodeCandidates, materialDecodeOrientationFilter, materialDecodePlan, materialDecodeProbeArgs,
  readMaterialDecodeApplied,
} from '../lib/media-core/hw-decode.ts';
import {
  materialDecodeInputArgs, materialGridCellCount, materialGridCellSize, materialImageFilter,
  materialSteadyFilter, prepareMaterialVisionGrid,
} from '../lib/media-core/adapters/material-vision-grid.ts';

const sha = (buffer: Buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

// ---- 1. 平台候选与环境开关 ----
assert.deepEqual(materialDecodeCandidates('win32', {}), ['cuda', 'd3d11va', 'cpu']);
assert.deepEqual(materialDecodeCandidates('darwin', {}), ['videotoolbox', 'cpu']);
assert.deepEqual(materialDecodeCandidates('linux', {}), ['cpu']);
assert.deepEqual(materialDecodeCandidates('win32', { CREATIVE_STUDIO_MATERIAL_DECODER: 'cpu' }), ['cpu'],
  '排障开关强制软解');
assert.deepEqual(materialDecodeCandidates('win32', { CREATIVE_STUDIO_MATERIAL_DECODER: 'd3d11va' }),
  ['d3d11va', 'cuda', 'cpu'], '显式指定解码器时排在最前');
assert.deepEqual(materialDecodeCandidates('linux', { CREATIVE_STUDIO_MATERIAL_DECODER: 'cuda' }), ['cuda', 'cpu'],
  'Linux 允许显式指定（排查自定义 FFmpeg 构建）');

// ---- 2. 解码方案的参数与滤镜顺序（硬解最大的坑） ----
const cudaPlan = materialDecodePlan('cuda');
const d3dPlan = materialDecodePlan('d3d11va');
const macPlan = materialDecodePlan('videotoolbox');
assert.deepEqual(cudaPlan, { decoder: 'cuda', hwaccel: 'cuda', hwOutputFormat: 'cuda', needsDownload: true });
assert.deepEqual(d3dPlan, { decoder: 'd3d11va', hwaccel: 'd3d11va', hwOutputFormat: 'd3d11', needsDownload: true });
assert.equal(macPlan.hwOutputFormat, undefined, 'VideoToolbox 先不传 -hwaccel_output_format');
assert.equal(macPlan.needsDownload, false);
assert.deepEqual(materialDecodeInputArgs(cudaPlan), ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda']);
assert.deepEqual(materialDecodeInputArgs(CPU_MATERIAL_DECODE_PLAN), [], '软解不带任何 hwaccel 参数');
// 探测必须用真实原片：合成 lavfi 源上 -hwaccel 不生效，hwdownload 会直接报错。
const probeArgs = materialDecodeProbeArgs('cuda', 'clip.mp4');
assert(probeArgs.includes('clip.mp4'), '探测输入必须是这次的原片');
assert.equal(probeArgs.includes('lavfi'), false, '合成源探测在本机实测会失败');
assert(probeArgs.indexOf('-hwaccel') < probeArgs.indexOf('-i'), '探测命令的 -hwaccel 必须在输入之前');
assert(probeArgs.includes('verbose'), '只有 verbose 日志才有 pixfmt 实际解码标记');
const cell = materialGridCellSize({ cells: 12, kind: 'overview' });
const hwImage = materialImageFilter("select='eq(n,0)'", '', cell, cudaPlan);
assert(hwImage.indexOf('select') < hwImage.indexOf('hwdownload'), 'hwdownload 必须在 select 之后');
assert(hwImage.indexOf('hwdownload') < hwImage.indexOf('scale'), 'hwdownload 必须在 scale 之前');
assert.equal(materialImageFilter("select='eq(n,0)'", '', cell, CPU_MATERIAL_DECODE_PLAN).includes('hwdownload'), false,
  '软解滤镜图不带 hwdownload');
const hwSteady = materialSteadyFilter(cudaPlan);
assert(hwSteady.indexOf('fps=') < hwSteady.indexOf('hwdownload'), 'fps 必须在 hwdownload 之前');
assert.equal(materialSteadyFilter(CPU_MATERIAL_DECODE_PLAN).includes('hwdownload'), false);

// 显示方向：软解由 autorotate 处理；硬解把帧留在显存里必须自己补 transpose。
assert.equal(materialDecodeOrientationFilter(0), '');
assert.equal(materialDecodeOrientationFilter(null), '');
assert.equal(materialDecodeOrientationFilter(90), 'transpose=cclock');
assert.equal(materialDecodeOrientationFilter(270), 'transpose=clock');
assert.equal(materialDecodeOrientationFilter(180), 'hflip,vflip');
const rotated = materialImageFilter("select='eq(n,0)'", '', cell, cudaPlan, 90);
assert(rotated.indexOf('hwdownload') < rotated.indexOf('transpose=cclock')
  && rotated.indexOf('transpose=cclock') < rotated.indexOf('scale='), '先下载再旋转再缩放');
assert(materialSteadyFilter(cudaPlan, 270).includes('transpose=clock'));
assert.equal(materialImageFilter("select='eq(n,0)'", '', cell, CPU_MATERIAL_DECODE_PLAN, 90).includes('transpose'), false,
  '软解不能重复旋转：autorotate 已经转过了');
assert.equal(isQuarterTurnDisplayMatrix('0 65536 0 -65536 0 0 0 0 1073741824'), true);
assert.equal(isQuarterTurnDisplayMatrix('65536 0 0 0 -65536 0 0 0 1073741824'), false, '镜像矩阵不能只用一个角度还原');

// ---- 3. 失败分类与"实际解码器"取证 ----
assert.equal(classifyMaterialDecodeFault(new Error('Failed setup for format cuda: hwaccel initialisation returned error.')), 'hw-input');
assert.equal(classifyMaterialDecodeFault(new Error('Impossible to convert between the formats supported by the filter')), 'hw-input');
assert.equal(classifyMaterialDecodeFault(new Error('No space left on device')), 'disk');
assert.equal(classifyMaterialDecodeFault(new Error('Permission denied')), 'permissions');
assert.equal(classifyMaterialDecodeFault(new Error('Error opening input: No such file or directory')), 'source');
assert.equal(classifyMaterialDecodeFault(new Error('完全没见过的错误')), 'unknown');
assert.equal(readMaterialDecodeApplied('[h264 @ 0x1] pixfmt: cuda', cudaPlan), 'CUDA');
assert.equal(readMaterialDecodeApplied('[h264 @ 0x1] pixfmt: d3d11', d3dPlan), 'D3D11VA');
assert.equal(readMaterialDecodeApplied('', cudaPlan), '未确认');
assert.equal(readMaterialDecodeApplied('任意输出', CPU_MATERIAL_DECODE_PLAN), 'CPU');

// ---- 4. 探测失败 → 直接 CPU，不抛错 ----
{
  const clock = { now: 1_000 };
  const failed = createMaterialDecodeAccelerator({
    platform: 'win32', env: {}, resolvePath: () => 'fixture-ffmpeg', now: () => clock.now,
    run: async () => { throw new Error('Cannot load libcuda.so.1'); },
  });
  const selection = await failed.select({ filePath: 'x.mp4' });
  assert.equal(selection.plan.decoder, 'cpu', '探测失败必须回退 CPU');
  assert.equal(selection.requested, 'cuda');
  assert(selection.fallbacks.length >= 2, `每个候选都要记录回退原因：${JSON.stringify(selection.fallbacks)}`);
  assert.match(selection.fallbacks[0], /cuda 探测失败/);
  assert.equal(failed.isCoolingDown('cuda'), false, '探测失败不算运行失败，不进冷却');
}

// ---- 5. 探测成功 → 用硬解；运行失败只回退一次并冷却 ----
{
  const clock = { now: 1_000 };
  const runs: string[][] = [];
  const accelerator = createMaterialDecodeAccelerator({
    platform: 'win32', env: {}, resolvePath: () => 'fixture-ffmpeg', now: () => clock.now,
    run: async args => { runs.push(args); },
  });
  const selection = await accelerator.select({ filePath: 'x.mp4' });
  assert.equal(selection.plan.decoder, 'cuda');
  assert.equal(selection.plan.hwaccel, 'cuda');
  assert.equal(selection.plan.hwOutputFormat, 'cuda');
  assert(selection.plan.needsDownload);
  assert.deepEqual(runs[0], materialDecodeProbeArgs('cuda', 'x.mp4'), '探测用真实原片与生产同形的滤镜链');

  const failure = accelerator.noteFailure(selection.plan, new Error(
    'ffmpeg exited with code 1: Failed setup for format cuda: hwaccel initialisation returned error.'));
  assert.equal(failure.retryWithCpu, true, '硬解不兼容时用 CPU 再跑一次');
  assert.equal(failure.kind, 'hw-input');
  assert.equal(accelerator.isCoolingDown('cuda'), true, '失败的硬解路径要冷却');
  const cooled = await accelerator.select({ filePath: 'y.mp4' });
  assert.notEqual(cooled.plan.decoder, 'cuda', '冷却期内不选 cuda');
  assert(cooled.fallbacks.some(reason => /cuda 冷却中/.test(reason)), JSON.stringify(cooled.fallbacks));
  // 冷却结束后可以重新使用 cuda（能力缓存也过期了）。
  clock.now += 61_000;
  const recovered = await accelerator.select({ filePath: 'z.mp4' });
  assert.equal(recovered.plan.decoder, 'cuda', '冷却 60 秒后重新尝试硬解');
}

// ---- 6. 素材本身的问题不回退、不冷却；中止不写负缓存 ----
{
  const clock = { now: 0 };
  const accelerator = createMaterialDecodeAccelerator({
    platform: 'win32', env: {}, resolvePath: () => 'fixture-ffmpeg', now: () => clock.now,
    run: async () => {},
  });
  const selection = await accelerator.select({ filePath: 'x.mp4' });
  const sourceFailure = accelerator.noteFailure(selection.plan, new Error('Error opening input: Invalid data found'));
  assert.equal(sourceFailure.retryWithCpu, false, '素材坏了换解码器也没用');
  assert.equal(accelerator.isCoolingDown('cuda'), false, '一条坏素材不能把 GPU 封一分钟');

  // 探测期间中止：错误要抛出，且不写"硬件不可用"的负缓存。
  let abortProbe = true;
  const abortable = createMaterialDecodeAccelerator({
    platform: 'win32', env: {}, resolvePath: () => 'fixture-ffmpeg', now: () => clock.now,
    run: async () => {
      if (abortProbe) {
        const error = new Error('ffmpeg aborted');
        error.name = 'AbortError';
        throw error;
      }
    },
  });
  const controller = new AbortController();
  await assert.rejects(abortable.select({ filePath: 'x.mp4', signal: controller.signal }), /aborted/);
  abortProbe = false;
  const retried = await abortable.select({ filePath: 'x.mp4' });
  assert.equal(retried.plan.decoder, 'cuda', '中止不写负缓存，下一次仍然探测硬解');
}

// ---- 7. 宫格清晰度按格数分档，且整张像素/宽度受控 ----
assert.equal(materialGridCellCount(5_000_000), 6);
assert.equal(materialGridCellCount(10_000_000), 9);
assert.equal(materialGridCellCount(20_000_000), 12);
const row = (cells: number, kind: 'overview' | 'denseTail' | 'action') => {
  const value = materialGridCellSize({ cells, kind });
  const columns = Math.min(3, cells);
  const rows = Math.ceil(cells / columns);
  return { ...value, columns, width: columns * value.width, height: rows * (value.height + value.labelHeight) };
};
for (const [cells, kind] of [[6, 'overview'], [9, 'overview'], [12, 'overview'], [12, 'denseTail'], [12, 'action']] as const) {
  const value = row(cells, kind);
  assert(value.width <= 1560, `${kind}/${cells} 格整张宽度超限：${value.width}`);
  assert(value.width * value.height <= 2_700_000, `${kind}/${cells} 格整张像素超限：${value.width * value.height}`);
  assert(value.labelHeight === 32);
}
const six = materialGridCellSize({ cells: 6, kind: 'overview' });
const nine = materialGridCellSize({ cells: 9, kind: 'overview' });
const twelve = materialGridCellSize({ cells: 12, kind: 'overview' });
assert(six.width * six.height > nine.width * nine.height, '6 格（短视频特写/验证镜头）单格要更大');
assert(nine.width * nine.height > twelve.width * twelve.height, '9 格单格大于 12 格');
const denseTail = materialGridCellSize({ cells: 12, kind: 'denseTail' });
assert(denseTail.width * denseTail.height > twelve.width * twelve.height, '末秒验证镜头单格要更清晰');

// ---- 8. 端到端：生产硬解失败 → 只回退一次 CPU，PTS 与纯 CPU 完全一致 ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'material-hwdecode-'));
try {
  const video = path.join(dir, 'action.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=25:d=6.2', '-c:v', 'libx264', '-preset', 'ultrafast', '-y', video]);
  const binaryPath = resolveFfmpegPath();
  const clock = { now: 1_000 };
  const calls: string[][] = [];
  const fakeRun: typeof runFfmpeg = async (args, runOptions) => {
    calls.push(args);
    // 探测命令以 `-f null -` 结尾：模拟"探测通过、生产解码失败"的现场。
    if (args.at(-1) === '-') return;
    if (args.includes('-hwaccel')) {
      throw new Error('ffmpeg exited with code 1: Failed setup for format cuda: hwaccel initialisation returned error.');
    }
    return await runFfmpeg(args, runOptions);
  };
  const accelerator = createMaterialDecodeAccelerator({
    run: fakeRun, resolvePath: () => binaryPath, platform: 'win32', env: {}, now: () => clock.now,
  });
  const cacheDir = path.join(dir, 'cache');
  const fallback = await prepareMaterialVisionGrid({ filePath: video, cacheDir }, {
    includeDenseTail: true, decoder: accelerator, run: fakeRun,
  });
  assert.equal(fallback.decoders.requested, 'cuda');
  assert.equal(fallback.decoders.requestedPlan, 'cuda');
  assert.equal(fallback.decoders.actual, 'CPU', '回退后实际是软解');
  assert(fallback.decoders.fallbacks.some(reason => /回退 CPU/.test(reason)), JSON.stringify(fallback.decoders.fallbacks));
  assert.equal(accelerator.isCoolingDown('cuda'), true);
  const hwAttempts = calls.filter(args => args.includes('-hwaccel') && args.at(-1) !== '-');
  const cpuAttempts = calls.filter(args => !args.includes('-hwaccel') && args.at(-1) !== '-');
  assert.equal(hwAttempts.length, 1, '硬解只尝试一次，绝不循环');
  assert.equal(cpuAttempts.length, 1, '回退后 CPU 只跑一次');

  // 同一条素材用纯 CPU 再跑一次：抽帧时刻、时长与产物字节必须一致。
  const pureCpu = await prepareMaterialVisionGrid({ filePath: video, cacheDir: path.join(dir, 'cpu') }, {
    includeDenseTail: true, decoder: CPU_MATERIAL_DECODE_PLAN,
  });
  assert.deepEqual(fallback.frames, pureCpu.frames, '回退路径与纯 CPU 的抽帧时刻逐帧一致');
  assert.equal(fallback.timing.durationUs, pureCpu.timing.durationUs);
  assert.equal(fallback.timing.lastFrameSourcePtsUs, pureCpu.timing.lastFrameSourcePtsUs);
  assert.equal(fallback.identity.size, pureCpu.identity.size);
  assert.equal(sha(fallback.jpeg), sha(pureCpu.jpeg), '回退路径的宫格图与纯 CPU 逐字节一致');
  assert.equal(sha(fallback.denseTail!.jpeg), sha(pureCpu.denseTail!.jpeg));
  assert.equal(fallback.capture, pureCpu.capture);
  assert.deepEqual(fallback.images, pureCpu.images, '像素/字节报告也一致');

  // ---- 9. 实机对照：探测到硬解时才算；无 GPU / 强制软解时跳过 ----
  const real = createMaterialDecodeAccelerator({ env: {} });
  const realSelection = await real.select({ filePath: video });
  if (realSelection.plan.decoder === 'cpu') {
    console.log(`hardware decode: 本机无可用硬解（${realSelection.fallbacks.join('；') || '未探测'}），已用 CPU 路径覆盖`);
  } else {
    // 缓存不参与计时；各跑一次并计时。
    const cpuStarted = Date.now();
    const cpu = await prepareMaterialVisionGrid({ filePath: video, cacheDir: path.join(dir, 'measure-cpu') }, {
      decoder: CPU_MATERIAL_DECODE_PLAN,
    });
    const cpuMs = Date.now() - cpuStarted;
    const hwStarted = Date.now();
    const hw = await prepareMaterialVisionGrid({ filePath: video, cacheDir: path.join(dir, 'measure-hw') }, {
      decoder: real,
    });
    const hwMs = Date.now() - hwStarted;
    assert.deepEqual(hw.frames, cpu.frames, '硬解与软解的首末帧与逐格时刻一致');
    assert.equal(hw.timing.durationUs, cpu.timing.durationUs, '视频流时长一致');
    assert.equal(hw.timing.sourceStartUs, cpu.timing.sourceStartUs, '首帧 PTS 一致');
    assert.equal(hw.timing.lastFrameSourcePtsUs, cpu.timing.lastFrameSourcePtsUs, '末帧 PTS 一致');
    assert.equal(hw.identity.size, cpu.identity.size, '原片只读契约保持不变');
    assert.equal(hw.identity.mtimeMs, cpu.identity.mtimeMs);
    assert.equal(sha(hw.jpeg), sha(cpu.jpeg), '硬解与软解的宫格图逐字节一致');
    // 探测命令用 verbose 日志确认实际解码标记；生产命令保持 info 级，沿用探测结论。
    assert(['CUDA', 'D3D11VA', 'VIDEOTOOLBOX'].includes(realSelection.applied),
      `探测要能确认实际解码器：${realSelection.applied}`);
    assert.equal(hw.decoders.actual, realSelection.applied, '生产报告沿用探测确认的结果');
    const ratio = (hwMs / Math.max(1, cpuMs)).toFixed(2);
    console.log(`hardware decode: ${realSelection.plan.decoder}/${realSelection.applied} 可用；同一素材 CPU ${cpuMs}ms / ${realSelection.plan.decoder} ${hwMs}ms（${ratio}×，合成 6.2s 320×240 H.264，不代表 4K 实拍收益）`);
  }
  console.log('material hw decode: 候选/参数顺序/探测回退/冷却/PTS 等价与实机对照通过');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
