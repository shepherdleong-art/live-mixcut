import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

import path from 'node:path';
import {
  ROUND_ORDERS, bundledFfmpegDetails, cpuInfo, diskInfo, gpuInfo, probeVideo, sha256,
} from './shared.mjs';
import { CONTROL_RECIPES, deriveAudioFree, deriveRotated, generateFixture } from './fixtures.mjs';


const argv = process.argv.slice(2);
const option = (name, fallback = null) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--') ? argv[index + 1] : fallback;
};
const rounds = Math.max(1, Number(option('rounds', '3')));
const workRoot = fs.mkdtempSync(path.resolve(option('work-root', '.bench-')));
console.log(workRoot);
const fixtureRoot = path.join(workRoot, 'fixtures');
const roundRoot = path.join(workRoot, 'rounds');
fs.mkdirSync(fixtureRoot, { recursive: true });
fs.mkdirSync(roundRoot, { recursive: true });

const camera = [
  { id: 'P1_XC2A_B0001', group: 'primary', label: 'XC2A B0001 real 4K50 H.264 High 4:2:2 10-bit, 90° rotation, PCM audio',
    source: 'H:/2026/12月实拍混剪测试/XC2A/B0001.MP4' },
  { id: 'P2_XC2A_B0133', group: 'primary', label: 'XC2A B0133 real 4K50 H.264 High 4:2:2 10-bit, 90° rotation, PCM audio',
    source: 'H:/2026/12月实拍混剪测试/XC2A/B0133.MP4' },
];
function copyInput(item) {
  assert.ok(fs.existsSync(item.source), `real source missing: ${item.source}`);
  const copy = path.join(fixtureRoot, `${item.id}${path.extname(item.source).toLowerCase()}`);
  if (!fs.existsSync(copy)) fs.copyFileSync(item.source, copy);
  return copy;
}
function prepareFixtures() {
  const items = [];
  for (const item of camera) {
    const videoCopy = copyInput(item);
    const media = probeVideo(videoCopy);
    const originalMedia = probeVideo(item.source);
    assert.equal(sha256(videoCopy), sha256(item.source), 'camera copy hash mismatch');
    items.push({
      id: item.id, group: item.group, label: item.label, path: videoCopy, audio: originalMedia.hasAudio,
      sourcePath: item.source, sourceSha256: sha256(item.source), sha256: sha256(videoCopy), bytes: fs.statSync(videoCopy).size,
      media, sourceMedia: originalMedia, sourceRotation: originalMedia.rotation, derivedFrom: null,
    });
  }
  const noAudio = path.join(fixtureRoot, 'P1b_XC2A_B0001_noaudio.mp4');
  if (!fs.existsSync(noAudio)) deriveAudioFree(items[0].path, noAudio);
  const noAudioMedia = probeVideo(noAudio);
  items.push({
    id: 'P1b_XC2A_B0001_noaudio', group: 'primary', label: 'XC2A B0001 video copy with audio removed (rotation retained)',
    path: noAudio, audio: false, sourcePath: 'H:/2026/12月实拍混剪测试/XC2A/B0001.MP4',
    sourceSha256: items[0].sourceSha256, sha256: sha256(noAudio), bytes: fs.statSync(noAudio).size,
    media: noAudioMedia, sourceMedia: items[0].sourceMedia, derivedFrom: 'P1_XC2A_B0001',
  });
  const flat = path.join(fixtureRoot, 'flat.mp4');
  deriveRotated(items[1].path, flat, 0);
  items.push({ id: 'flat', group: 'control', path: flat, media: probeVideo(flat), sha256: sha256(flat), derivedFrom: items[1].id });
  for (const recipe of CONTROL_RECIPES) {
    const file = generateFixture(recipe, path.join(fixtureRoot, `${recipe.id}.mp4`));
    const media = probeVideo(file);
    items.push({
      id: recipe.id, group: recipe.group, label: recipe.label, path: file, audio: Boolean(recipe.audio),
      sourcePath: null, sourceSha256: sha256(file), sha256: sha256(file), bytes: fs.statSync(file).size,
      media, sourceMedia: media, derivedFrom: 'generated-control',
    });
  }
  return items;
}

function runWorker(job) {
  const directory = path.join(roundRoot, `round-${job.round}-${job.mode}`);
  const dataRoot = path.join(directory, 'data');
  const evidence = path.join(directory, 'evidence');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(evidence, { recursive: true });
  job.items = job.items.map(item => {
    const file = path.join(directory, path.basename(item.path));
    fs.linkSync(item.path, file);
    return { ...item, path: file };
  });
  const jobPath = path.join(directory, 'job.json');
  fs.writeFileSync(jobPath, JSON.stringify(job), 'utf8');
  const result = spawnSync(process.execPath, ['experiments/proxy-10bit-benchmark/worker.mjs'], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 45 * 60_000, maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, BENCH_JOB: jobPath, BENCH_DATA_ROOT: dataRoot, BENCH_EVIDENCE: evidence,
      LIVE_MIXCUT_DATA_ROOT: dataRoot, CREATIVE_STUDIO_DATA_ROOT: dataRoot },
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  assert.equal(result.status, 0, `worker failed round ${job.round} mode ${job.mode}: ${result.stderr || result.stdout}`);
  return { ...JSON.parse(fs.readFileSync(path.join(evidence, 'result.json'), 'utf8')), dataRoot, evidence };
}

const environment = {
  generatedAt: new Date().toISOString(), node: process.version, platform: process.platform, arch: process.arch,
  cpu: cpuInfo(), gpu: gpuInfo(), disk: diskInfo(workRoot), bundledFfmpeg: bundledFfmpegDetails(),
  concurrency: { implementation: 'three primary jobs enqueued together', productionQueueLimit: 4 },
  cache: 'fresh isolated data root per round and no pre-existing proxies; second batch cache-hit measured separately',
  isolation: { workRoot, fixtureRoot, roundRoot, cameraOriginalsReadOnly: true },
  localTime: new Date().toString(),
};
const fixtures = prepareFixtures();
fs.writeFileSync(path.join(workRoot, 'environment.json'), JSON.stringify(environment, null, 2));
fs.writeFileSync(path.join(workRoot, 'fixtures.json'), JSON.stringify(fixtures, null, 2));

const allRounds = [];
for (let round = 0; round < rounds; round += 1) {
  for (const mode of ROUND_ORDERS[round % ROUND_ORDERS.length]) {
    console.log(`[${new Date().toISOString()}] running round ${round + 1}/${rounds} mode ${mode}`);
    const result = runWorker({ round, mode, items: fixtures.filter(i => i.group === "primary") });
    allRounds.push(result);
    fs.writeFileSync(path.join(workRoot, 'rounds.json'), JSON.stringify(allRounds, null, 2));
  }
}

for (const mode of ['B','C']) {
  allRounds.push(runWorker({ round: 'control', mode, items: fixtures.filter(i => i.group === 'control') }));
}
fs.writeFileSync(path.join(workRoot, 'all-results.json'), JSON.stringify({ environment, fixtures, rounds: allRounds }, null, 2));
console.log(workRoot);
