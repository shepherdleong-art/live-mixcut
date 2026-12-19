// 票 14：生产构建 + 临时数据根 + 真实 SQLite/文件/探测/抽帧/FFmpeg。
// 外部画面、文本、ASR、TTS 和字幕对齐只使用本机可控 HTTP 替身。
// 媒体由 ffmpeg 合成；其中口播音轨由本机中文语音生成，便于本机真实播放核对。
// 这不是用户真实拍摄素材，也不证明真实模型归类质量或人工观感。
import { skipFirstPreviewProxyPrompt, closeSavedMaterialDetails } from './live-mixcut-material-dialogs.playwright.mjs';
import { desktopImportEnv, installDesktopImportBridge } from './live-mixcut-desktop-bridge.playwright.mjs';
import assert from 'node:assert/strict';
import { packagedChromium, stopTestServer, lunaBoundaryFixture } from './live-mixcut-playwright-runtime.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';
import ffprobe from '@ffprobe-installer/ffprobe';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import { chromium, expect } from '@playwright/test';
import { FINAL_EDIT_INTRO_DURATION_US } from '../lib/media-core/render-contract.ts';

const buildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-material-folders-e2e-'));
const keepRoot = process.env.LIVE_MIXCUT_E2E_KEEP_TMP === '1';
const evidence = path.resolve(process.env.LIVE_MIXCUT_E2E_EVIDENCE || 'outputs/verification/14-acceptance');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png', 'result.json', 'server.log']) {
  fs.rmSync(path.join(evidence, name), { force: true });
}

const INPUTS = path.join(root, 'test-inputs');
fs.mkdirSync(INPUTS, { recursive: true });
const SPEECH_TEXT = '坐下去就不想起来';
const PLANNED_LINE = '到手就知道值不值';
const REF_TEXT = '开头先问：你家客厅是不是也不大？\n中间说：挑沙发那阵子，我跑了很多家店。\n结尾给理由：喜欢就早点下手。';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function withTimeout(promise, ms, description) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(
      `Timed out ${ms}ms: ${description}; fixtureErrors=${JSON.stringify(fixtureErrors)}; calls=${JSON.stringify(calls.map(call => call.kind))}`)), ms)),
  ]);
}

const calls = [];
const fixtureErrors = [];
const holds = [];
const gateEvents = [];
const visionFailures = new Map();
const state = {
  failFolderSaves: 0,
  holdFolderSave: false,
  releaseFolderSave: null,
  folderSaveHeld: false,
  notifyFolderSaveHeld: null,
};

const cert = path.join(root, 'fixture-cert.pem');
const key = path.join(root, 'fixture-key.pem');
const gitOpenSsl = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'usr', 'bin', 'openssl.exe');
const openssl = process.platform === 'win32' && fs.existsSync(gitOpenSsl) ? gitOpenSsl : 'openssl';
const generatedCert = spawnSync(openssl, [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
  '-keyout', key, '-out', cert, '-subj', '/CN=127.0.0.1',
  '-addext', 'subjectAltName=IP:127.0.0.1',
], { encoding: 'utf8', timeout: 20_000 });
assert.equal(generatedCert.status, 0, generatedCert.stderr);
fs.chmodSync(key, 0o600);

function holdVision(sourcePart) {
  const entered = deferred();
  const released = deferred();
  entered.promise.then(() => gateEvents.push({ sourcePart, event: 'entered', at: Date.now() }));
  released.promise.then(() => gateEvents.push({ sourcePart, event: 'released', at: Date.now() }));
  const gate = {
    used: false,
    match: call => call.kind === 'vision' && call.sourceName.includes(sourcePart),
    entered: entered.promise,
    released: released.promise,
    notifyEntered: entered.resolve,
    release: released.resolve,
  };
  holds.push(gate);
  return gate;
}

function normalized(value) {
  return String(value).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function logicalCodeOf(item) {
  return item.codes.find(code => /^M\d+$/i.test(code.logicalCode))?.logicalCode
    ?? item.sources.find(source => /^M\d+$/i.test(source.logicalCode ?? ''))?.logicalCode
    ?? null;
}

function effectiveCodeOf(item) {
  return logicalCodeOf(item)
    ?? item.codes[0]?.logicalCode
    ?? item.sources.find(source => source.logicalCode)?.logicalCode
    ?? null;
}

function sourcePartOf(prompt) {
  return prompt.match(/^素材文件名：(.*)$/m)?.[1] ?? '';
}

function visionBehavior(sourceName) {
  const key = sourceName.includes('094501') ? 'speech'
    : sourceName.includes('094502') ? 'hook'
      : sourceName.includes('VO2') ? 'planned'
        : sourceName.includes('G2') ? 'old'
          : sourceName.includes('094504') ? 'multi'
            : sourceName.includes('094507') ? 'uncategorized'
              : sourceName.includes('gap') ? 'gap'
                : sourceName.includes('094506') ? 'same_name'
                  : sourceName.includes('094508') ? 'late_import'
                    : 'same_content';
  const behavior = {
    speech: { folders: ['speech_opening', 'hook_opening'], onCamera: 'yes', summary: '人物坐在沙发上对镜头说话' },
    hook: { folders: ['hook_opening'], onCamera: 'no', summary: '沙发承重演示，人物坐入画面' },
    planned: { folders: ['speech_opening'], onCamera: 'yes', summary: '人物面对镜头介绍沙发的实际使用感受' },
    old: { folders: ['hook_opening'], onCamera: 'no', summary: '旧钩子素材展示沙发回弹' },
    multi: { folders: ['selling_process', 'experience_process'], onCamera: 'no', summary: '手指划过扶手后再坐下体验' },
    uncategorized: { folders: [], onCamera: 'no', summary: '只看到局部纹理，无法判断用途' },
    gap: { folders: ['atmosphere_ending'], onCamera: 'no', summary: '客厅整体氛围缓慢推镜' },
    same_name: { folders: ['pain_opening'], onCamera: 'no', summary: '两个拍摄版本，客厅角落里的使用困扰' },
    same_content: { folders: ['promo_ending'], onCamera: 'no', summary: '促销结尾用的整套沙发展示' },
    late_import: { folders: ['promo_ending'], onCamera: 'no', summary: '后导入的结尾展示素材' },
  }[key];
  return { ...behavior, key };
}

function draftAnswer() {
  return {
    title: '坐得舒服也省心的沙发',
    coverTitleParts: { primary: '挑沙发先坐一坐', secondary: '看皮面' },
    note: '',
    segments: [
      { label: '钩子', text: SPEECH_TEXT, refs: [] },
      { label: '痛点', text: '怕猫抓，又怕不好打理，很多人挑沙发卡在这一步。', refs: [1] },
      { label: '卖点', text: '这张沙发用半青皮，坐上去踏实，打理也省心。', refs: [2] },
      { label: '逼单', text: '点下方链接看看。', refs: [] },
    ],
  };
}

const fixture = https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    if (request.url === '/asr') {
      const payload = JSON.parse(bytes.toString('utf8'));
      assert.equal(payload.request.model_name, 'bigmodel');
      const audio = Buffer.from(payload.audio.data, 'base64');
      assert.equal(audio.subarray(0, 4).toString(), 'RIFF');
      calls.push({ kind: 'asr', at: new Date().toISOString(), bytes: audio.length });
      response.writeHead(200, { 'X-Api-Status-Code': '20000000', 'Content-Type': 'application/json' }).end(JSON.stringify({
        result: {
          text: `三二一开始。${SPEECH_TEXT}。OK。`,
          utterances: [{ words: [
            { text: '三二一开始', start_time: 0, end_time: 300 },
            { text: '坐下去', start_time: 700, end_time: 1_100 },
            { text: '就不想起来', start_time: 1_100, end_time: 1_800 },
            { text: 'OK', start_time: 2_000, end_time: 2_100 },
          ] }],
        },
      }));
      return;
    }
    if (request.url === '/v1/audio/speech') {
      const payload = JSON.parse(bytes.toString('utf8'));
      assert.equal(payload.model, 'qwen3-tts-flash');
      assert.equal(payload.voice, 'Cherry');
      calls.push({ kind: 'tts', at: new Date().toISOString(), text: payload.input, voice: payload.voice });
      const audio = fs.readFileSync(path.join(INPUTS, 'fixture-tts.wav'));
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        output: { audio: { data: audio.toString('base64') } },
      }));
      return;
    }
    if (request.url === '/v1/audio/transcriptions') {
      const form = await new Request('https://127.0.0.1/transcription', {
        method: 'POST', headers: request.headers, body: bytes,
      }).formData();
      const prompt = String(form.get('prompt') || '');
      const file = form.get('file');
      assert(file && file.size > 44, '字幕对齐收到真实音频');
      assert(prompt.length > 0, '字幕对齐收到待对齐文案');
      calls.push({ kind: 'alignment', at: new Date().toISOString(), text: prompt, bytes: file.size });
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        text: prompt, words: [{ word: prompt, start: 0.1, end: 1.8 }],
      }));
      return;
    }
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(bytes.toString('utf8'));
    const content = payload.messages.find(message => message.role === 'user').content;
    const textContent = Array.isArray(content) ? content.find(part => part.type === 'text').text : content;
    const sourceName = sourcePartOf(textContent);
    const call = { kind: '', model: payload.model, sourceName, at: new Date().toISOString() };
    let answer;
    if (Array.isArray(content)) {
      const images = content.filter(part => part.type === 'image_url');
      const boundary = lunaBoundaryFixture(textContent, content);
      if (boundary) {
        call.kind = boundary.kind;
        call.images = images.length;
        calls.push(call);
        answer = boundary.answer;
      } else if (textContent.includes('这次不是看整套全片图片')) {
        // 票 03：整段初判后的首尾局部复核，只回局部图片和复核结构。
        call.kind = 'review';
        call.images = images.length;
        calls.push(call);
        assert(images.length > 0 && images.length <= 50, '复核只发首尾局部图片且不超上限');
        answer = { kind: 'entire', startFrame: 1, endFrame: images.length,
          startEvidence: ['首尾仍是正式内容'], endEvidence: ['首尾仍是正式内容'],
          startReason: '首帧已进入正式状态', endReason: '尾帧仍属正式内容', reason: '复核确认整段', audioUsed: false };
      } else {
        call.kind = 'vision';
        call.images = images.length;
        assert(images.length > 0, '真实抽帧必须上传图片');
        for (const image of images) {
          assert(image.image_url.url.startsWith('data:image/jpeg;base64,'));
          assert.equal((await sharp(Buffer.from(image.image_url.url.split(',')[1], 'base64')).metadata()).format, 'jpeg');
        }
        calls.push(call);
        const gate = holds.find(item => !item.used && item.match(call));
        if (gate) {
          gate.used = true;
          gate.notifyEntered();
          await gate.released.promise;
        }
        const failures = visionFailures.get(visionBehavior(sourceName).key) ?? 0;
        if (failures > 0) {
          visionFailures.set(visionBehavior(sourceName).key, failures - 1);
          call.status = 500;
          if (!response.destroyed) {
            response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: '注入必要分析缺口' } }));
          }
          return;
        }
        const behavior = visionBehavior(sourceName);
        answer = {
          summary: behavior.summary,
          sellingPoints: behavior.key === 'multi' ? ['半青皮耐刮'] : [],
          semanticTags: ['实拍合成', behavior.key],
          qualityIssues: [],
          coverFrames: [1],
          effectiveRange: { continuous: true,
            start: { frame: 2, certainty: 'clear', reason: '第二帧开始正式展示' },
            end: { frame: images.length, certainty: 'clear', reason: '最后一帧仍在展示' } },
          action: {
            description: behavior.summary, seen: true, kind: 'continuous',
            startFrame: 2, doneFrame: null, endFrame: images.length,
            prepFrames: [1, 1], reason: '第一帧是铺垫，第二帧开始展示',
          },
          speech: { onCamera: behavior.onCamera, reason: behavior.onCamera === 'yes' ? '人物明确对镜头说话' : '没有对镜说话' },
          folders: behavior.folders,
        };
        call.status = 200;
      }
    } else if (textContent.includes('这段素材没有重新抽帧')) {
      call.kind = 'classify';
      calls.push(call);
      const behavior = visionBehavior(sourceName);
      answer = { folders: behavior.folders, reason: '根据已有画面观察补归类' };
    } else {
      const prompt = JSON.parse(textContent);
      const kind = String(prompt.kind ?? '').replace(/^viral_/, '');
      call.kind = kind || 'unknown';
      call.prompt = prompt;
      calls.push(call);
      if (kind === 'point_filter') answer = { keep: [1, 2] };
      else if (kind === 'template_analysis') {
        answer = { 说话感觉: '像朋友聊天', 开头词: ['你家'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给理由', 禁用词: ['绝了'] };
      } else if (kind === 'draft') answer = draftAnswer();
      else if (kind === 'repair') {
        answer = prompt.currentDraft ?? {
          title: '坐得舒服也省心的沙发',
          coverTitleParts: { primary: '挑沙发先坐一坐', secondary: '看皮面' },
          note: '',
          segments: (prompt.currentSegments ?? []).map(segment => ({
            label: segment.label, text: segment.text, refs: segment.refs ?? [],
          })),
        };
      } else if (kind === 'ranking') {
        const materialCodes = prompt.materials.map(item => item.code);
        let materialIndex = 0;
        answer = {
          lines: prompt.lines.map(line => {
            const voiceIndex = prompt.voiceLines.findIndex(item => normalized(item.text) === normalized(line.text));
            if (voiceIndex >= 0) return { lineIndex: line.lineIndex, candidates: [], voiceOverIndex: voiceIndex };
            const first = materialCodes[materialIndex++ % materialCodes.length];
            const second = materialCodes[materialIndex++ % materialCodes.length];
            return {
              lineIndex: line.lineIndex,
              candidates: [...new Set([first, second].filter(Boolean))].map((code, index) => ({ code, score: 10 - index })),
              voiceOverIndex: null,
            };
          }),
        };
      } else if (kind === 'compare_selling_points_with_materials') {
        answer = { matches: [{ pointId: prompt.points?.[0]?.pointId ?? 'handoff-sp1', materialCodes: prompt.materials?.map(item => item.code).slice(0, 2) ?? [] }] };
      } else if (kind === 'formula_line_matching') {
        // 生成时先逐句配镜：这条验收只关心最终成片能跑通，给每句排上本平台全部可用素材。
        calls.push({ kind: 'line_matching', prompt });
        const materials = prompt.materials ?? [];
        answer = {
          lines: prompt.script.lines.map(line => ({
            lineIndex: line.lineIndex,
            candidates: materials.map(item => ({ code: item.code, score: 8, subject: null, detail: null,
              action: null, moment: null })),
          })),
        };
      } else if (kind === 'formula_judgment') {
        const similar = [];
        for (const [lineIndex, line] of prompt.script.lines.entries()) {
          const voice = prompt.voiceOvers.find(item => normalized(item.speechText) === normalized(line.text));
          if (voice) similar.push({ lineIndex, logicalCode: voice.logicalCode });
        }
        answer = {
          similar,
          bestVo: null,
          related: prompt.script.lines.map(line => ({
            lineIndex: line.lineIndex,
            assetIds: prompt.materials.map(item => item.assetId),
          })),
        };
      } else if (kind === 'formula_replacement') {
        answer = { matches: [] };
      } else {
        throw new Error(`未知文本任务：${prompt.kind}`);
      }
      call.status = 200;
    }
    if (!response.destroyed) {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        model: payload.model, choices: [{ message: { content: JSON.stringify(answer) } }],
      }));
    }
  } catch (error) {
    fixtureErrors.push(error instanceof Error ? error.stack ?? error.message : String(error));
    if (!response.headersSent && !response.destroyed) response.writeHead(500, { 'Content-Type': 'application/json' });
    if (!response.writableEnded && !response.destroyed) response.end(JSON.stringify({ error: { message: String(error) } }));
  }
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const fixtureOrigin = `https://127.0.0.1:${fixture.address().port}`;

const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;

let server;
let browser;
let page;
let logs = '';
let bridge;

async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: {
      ...process.env,
      ...desktopImportEnv(),
      LIVE_MIXCUT_DATA_ROOT: root,
      CREATIVE_STUDIO_DATA_ROOT: root,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1',
      CREATIVE_STUDIO_VOLC_ASR_URL: `${fixtureOrigin}/asr`,
      CREATIVE_STUDIO_VOLC_ASR_API_KEY: 'fixture-asr',
      CREATIVE_STUDIO_VOLC_ASR_RESOURCE_ID: 'volc.seedasr.auc',
      CREATIVE_STUDIO_VOLC_ASR_MODEL: 'bigmodel',
      FINAL_EDIT_ALIGNMENT_BASE_URL: fixtureOrigin,
      FINAL_EDIT_ALIGNMENT_API_KEY: 'fixture-only',
      FINAL_EDIT_ALIGNMENT_MODEL: 'whisper-1',
      NODE_EXTRA_CA_CERTS: cert,
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
      NEXT_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`production server exited ${server.exitCode}: ${logs}`);
    try {
      if ((await fetch(origin)).ok) return;
    } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`production server startup timed out: ${logs}`);
}

async function stop() {
  await stopTestServer(server, origin);
  server = null;
}

async function api(url, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? { headers: { Connection: 'close' } } : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json().catch(() => ({}));
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function rawPost(url, bytes, contentType) {
  const response = await fetch(`${origin}${url}`, {
    method: 'POST', headers: { 'Content-Type': contentType }, body: bytes,
  });
  const value = await response.json().catch(() => ({}));
  assert(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function poll(check, description, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let latest;
  while (Date.now() < deadline) {
    latest = await check();
    if (latest) return latest;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out: ${description}; last=${JSON.stringify(latest)}`);
}

function mediaCommand(args) {
  const result = spawnSync(ffmpeg, ['-y', ...args], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
}

const speechFixtureSource = process.platform === 'win32' ? 'Windows 中文语音' : 'macOS say';
function makeSayAudio(text, filename) {
  if (process.platform === 'win32') {
    const wav = path.join(INPUTS, `${filename}-spoken.wav`);
    const speech = [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName System.Speech',
      '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      "try { $voice = $synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'zh-CN' } | Select-Object -First 1",
      "if (-not $voice) { throw '本机未安装中文语音' }",
      '$synth.SelectVoice($voice.VoiceInfo.Name)',
      '$synth.SetOutputToWaveFile($env:MIXCUT_TEST_SPEECH_WAV)',
      '$synth.Speak($env:MIXCUT_TEST_SPEECH_TEXT) } finally { $synth.Dispose() }',
    ].join('\n');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', speech], {
      windowsHide: true, env: { ...process.env, MIXCUT_TEST_SPEECH_WAV: wav, MIXCUT_TEST_SPEECH_TEXT: text },
      encoding: 'utf8', timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    return wav;
  }
  const aiff = path.join(INPUTS, `${filename}.aiff`);
  const said = spawnSync('/usr/bin/say', ['-v', 'Tingting', '-o', aiff, text], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(said.status, 0, said.stderr);
  return aiff;
}

async function makeVideo({ name, dir = INPUTS, color, duration = 4, audio = null, testsrc = false }) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const visual = testsrc ? 'testsrc2=s=192x320:r=25:d=4' : `color=${color}:s=192x320:r=25:d=4`;
  if (audio) {
    mediaCommand([
      '-f', 'lavfi', '-i', visual, '-i', audio,
      '-af', `apad=pad_dur=${duration}`, '-t', String(duration),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '1', '-ar', '48000', file,
    ]);
  } else {
    mediaCommand([
      '-f', 'lavfi', '-i', visual, '-t', String(duration),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file,
    ]);
  }
  return file;
}

function writeSellingPoints(projectId) {
  return import('better-sqlite3').then(({ default: Database }) => {
    const db = new Database(path.join(root, 'data', 'workbench.db'));
    try {
      db.pragma('foreign_keys=ON');
      const now = new Date().toISOString();
      const libraryId = 'e2e-material-folders-lib';
      db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
        (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
        VALUES (?,?,1,'fp','{}','ready',?,?)`).run(libraryId, projectId,
        JSON.stringify({ pages: [{
          pageIndex: 0, filename: '详情.jpg', width: 1200, height: 4000, tileCount: 1,
          productName: '云朵沙发', category: '沙发', subCategory: '真皮沙发', brand: '',
        }] }), now);
      const insert = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
        (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
        VALUES (?,?,?,?,?,?,?,?,1,?)`);
      insert.run('e2e-sp1', libraryId, 0, '半青皮', '采用半青皮，皮面厚 1.2 毫米', '半青皮耐刮', '详情页原文一', '[]', now);
      insert.run('e2e-sp2', libraryId, 1, '高靠背', '靠背高 97 厘米', '靠背 97 厘米', '详情页原文二', '[]', now);
    } finally {
      db.close();
    }
  });
}

async function seedTemplate() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('沙发');
  sheet.addRow(['脚本编号', '类目', '子类目', '模板名称', '标题', '参考文案', '结构拆解', '结构摘要', '模板ID']);
  sheet.addRow(['J1', '沙发', '真皮沙发', '云朵真皮沙发', '客厅不大也能放的真皮沙发', REF_TEXT,
    '钩子>痛点>卖点>逼单', '先问一句再说顾虑', 'tpl-material-folders-e2e']);
  return rawPost('/api/viral-templates?filename=e2e-template.xlsx',
    Buffer.from(await workbook.xlsx.writeBuffer()),
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

function readDb(requestId) {
  return import('better-sqlite3').then(({ default: Database }) => {
    const db = new Database(path.join(root, 'data', 'workbench.db'), { readonly: true, fileMustExist: true });
    try {
      return db.prepare('SELECT * FROM live_mixcut_formula_generation_requests WHERE id=?').get(requestId);
    } finally {
      db.close();
    }
  });
}

const startedAt = Date.now();
const timings = {};

try {
  await start();
  const { project } = await api('/api/live-mixcut/projects', {
    storeCode: 'K店', productCode: 'E2E14', editorName: '完整流程验收',
  });
  const projectId = project.id;
  const batchId = project.batchId;
  const batchBase = `/api/live-mixcut/batches/${batchId}`;
  const formulaBase = `${batchBase}/formula`;
  const q = `?projectId=${encodeURIComponent(projectId)}`;

  // 只准备商品业务输入：卖点库和爆文模板不是本票被测的素材资料。
  await stop();
  await writeSellingPoints(projectId);
  await start();
  await seedTemplate();

  const provider = await api('/api/providers/script', {
    name: '票 14 可控画面/文本模型',
    type: 'openai-compatible',
    apiStyle: 'openai-compatible',
    baseUrl: fixtureOrigin,
    apiKey: 'fixture-only',
    model: 'fixture-e2e-model',
    maxTokens: 16384,
    supportsVision: true,
    enabled: true,
    executionScope: 'external',
  });
  await api('/api/providers/asr', {
    baseUrl: `${fixtureOrigin}/asr`,
    apiKey: 'fixture-only',
    resourceId: 'volc.seedasr.auc',
    model: 'bigmodel',
    enabled: true,
  }, 'PUT');
  await api('/api/providers/tts/vapi-qwen3-tts', {
    baseUrl: fixtureOrigin,
    apiKey: 'fixture-only',
    enabled: true,
    costPerThousandCharacters: 0,
  }, 'PUT');

  const speechAudio = makeSayAudio(`三二一开始。${SPEECH_TEXT}。OK。`, 'source-speech');
  const ttsAudio = makeSayAudio('轻松擦洗，省心打理。', 'fixture-tts');
  mediaCommand(['-i', ttsAudio, '-t', '2', '-c:a', 'pcm_s16le', path.join(INPUTS, 'fixture-tts.wav')]);

  const speechFile = await makeVideo({
    name: 'IMG_20261113_094501.mp4', color: '0x345678', audio: speechAudio,
  });
  const hookFile = await makeVideo({
    name: 'IMG_20261113_094502.mp4', color: '0x884422', testsrc: true,
  });
  const plannedFile = await makeVideo({
    name: `VO2_旧计划_口播-真人_抖音_单人出镜_“${PLANNED_LINE}”.mp4`,
    color: '0x665588', audio: speechAudio,
  });
  const oldFile = await makeVideo({
    name: 'G2_钩子_悬念-抗造_抖音_单人出镜.mp4', color: '0x224466',
  });
  const multiFile = await makeVideo({
    name: 'IMG_20261113_094504.mp4', color: '0x996633',
  });
  const unclassifiedFile = await makeVideo({
    name: 'IMG_20261113_094507.mp4', color: '0x557799', duration: 3.2,
  });
  const gapFile = await makeVideo({
    name: 'IMG_gap.mp4', color: '0x447755',
  });
  const sameNameA = await makeVideo({
    name: 'IMG_20261113_094506.mp4', dir: path.join(INPUTS, 'A'), color: '0xaa3344',
  });
  const sameNameB = await makeVideo({
    name: 'IMG_20261113_094506.mp4', dir: path.join(INPUTS, 'B'), color: '0x33aa66',
  });
  const sameContent = await makeVideo({
    name: 'IMG_20261113_094505.mp4', dir: path.join(INPUTS, 'original'), color: '0xcc8844',
  });
  const sameContentBackup = path.join(INPUTS, 'backup', 'IMG_20261113_094505_备份.mp4');
  fs.mkdirSync(path.dirname(sameContentBackup), { recursive: true });
  fs.copyFileSync(sameContent, sameContentBackup);
  const lateFile = await makeVideo({
    name: 'IMG_20261113_094508.mp4', color: '0x6699cc',
  });

  const initialFiles = [
    speechFile, hookFile, plannedFile, oldFile, multiFile, unclassifiedFile, gapFile,
    sameNameA, sameNameB, sameContent, sameContentBackup,
  ];
  const sourceHashes = new Map([...initialFiles, lateFile].map(file => [file, sha256(file)]));
  visionFailures.set('gap', 1);
  const firstRunSlow = holdVision('gap');

  browser = await chromium.launch({
    headless: true,
    executablePath: packagedChromium,
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  bridge = await installDesktopImportBridge(page, origin);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const writePosts = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/viral/write-runs?')) writePosts.push(request.url());
  });
  await page.route('**/material-folders?*', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'PATCH' || !url.pathname.endsWith('/material-folders')) {
      await route.continue();
      return;
    }
    if (state.failFolderSaves > 0) {
      state.failFolderSaves -= 1;
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: '测试分类保存失败' }),
      });
      return;
    }
    await route.continue();
  });

  await page.goto(`${origin}/live-mixcut/${projectId}`, { waitUntil: 'networkidle' });
  await expect(page.getByTestId('material-browser')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: '选择视频', exact: true })).toBeEnabled();
  await skipFirstPreviewProxyPrompt(page);
  await bridge.chooseFiles(initialFiles);
  await expect.poll(async () => (await api(`${formulaBase}/material-view${q}`)).items.length, { timeout: 30_000 }).toBe(10);
  await expect.poll(async () => (await api(`${formulaBase}/material-view${q}`)).items.flatMap(item => item.sources).length,
    { timeout: 30_000 }).toBe(initialFiles.length);
  timings.importMs = Date.now() - startedAt;

  const view = () => api(`${formulaBase}/material-view${q}`);
  const notes = () => api(`${formulaBase}/material-notes${q}`);
  const folderResult = (folder = 'all', query = '') =>
    api(`${formulaBase}/material-folders${q}&folder=${folder}${query ? `&q=${encodeURIComponent(query)}` : ''}`);
  const itemNamed = async part => (await view()).items.find(item =>
    item.sources.some(source => source.sourceName.includes(part)));
  const notesNamed = async part => (await notes()).items.find(item => item.sourceName.includes(part));
  const expectFolderCount = async (testId, label, count) => {
    await expect(page.getByTestId(`material-folder-${testId}`)).toHaveAttribute('aria-label', `${label}，${count} 条素材`);
  };
  const importTools = page.locator('details').filter({
    has: page.locator('summary', { hasText: '导入与分析 ·' }),
  }).first();
  const openImportTools = async () => {
    await expect(importTools).toBeVisible();
    if (await importTools.getAttribute('open') === null) await importTools.locator('summary').first().click();
    await expect(page.getByTestId('formula-preparation-header').getByRole('button', { name: '选择视频', exact: true })).toBeVisible();
    await expect(importTools).toHaveAttribute('open', '');
  };
  const closeImportTools = async () => {
    if (await importTools.evaluate(details => details.open)) await importTools.locator('summary').first().click();
    await expect.poll(() => importTools.evaluate(details => !details.open)).toBe(true);
  };
  const selectAsset = async sourceName => {
    await closeImportTools();
    const card = page.getByRole('button', { name: `查看素材 ${sourceName}`, exact: true });
    await card.click();
    await expect(page.getByTestId('material-preview-panel')).toContainText(sourceName);
  };
  const saveDetails = async ({ sourceName, description, start, end, xiaohongshuOnly = false }) => {
    await selectAsset(sourceName);
    await page.getByTestId('material-details-open').click();
    const dialog = page.getByRole('dialog', { name: '片段／说明与资料修正' });
    await expect(dialog).toBeVisible();
    if (description !== undefined) await page.getByLabel('素材内容说明', { exact: true }).fill(description);
    if (end !== undefined) {
      const handle = dialog.getByRole('slider', { name: '拖动有效片段出点', exact: true });
      await expect(handle).toBeEnabled({ timeout: 30_000 });
      await handle.press('End');
      await expect(handle).toHaveAttribute('aria-valuenow', String(end));
    }
    if (start !== undefined) {
      const handle = dialog.getByRole('slider', { name: '拖动有效片段入点', exact: true });
      await expect(handle).toBeEnabled({ timeout: 30_000 });
      await handle.press('Home');
      for (let frame = 0; frame < Math.round(start * 25); frame++) await handle.press('ArrowRight');
      await expect(handle).toHaveAttribute('aria-valuenow', String(start));
    }
    if (xiaohongshuOnly) {
      const douyin = page.getByLabel('平台限制 抖音', { exact: true });
      if (await douyin.isChecked()) await douyin.uncheck();
      const red = page.getByLabel('平台限制 小红书', { exact: true });
      if (!await red.isChecked()) await red.check();
    }
    await page.getByRole('button', { name: /保存素材说明|重试保存/, exact: true }).click();
    await closeSavedMaterialDetails(page);
    await expect(dialog).toHaveCount(0, { timeout: 15_000 });
  };

  let all = await view();
  assert.equal(all.items.length, 10, '同内容两个路径只保留一份素材身份');
  const speech = all.items.find(item => item.sources.some(source => source.sourceName === 'IMG_20261113_094501.mp4'));
  const hook = all.items.find(item => item.sources.some(source => source.sourceName === 'IMG_20261113_094502.mp4'));
  const planned = all.items.find(item => item.sources.some(source => source.sourceName.includes('VO2_')));
  const old = all.items.find(item => item.sources.some(source => source.sourceName.startsWith('G2_')));
  const multi = all.items.find(item => item.sources.some(source => source.sourceName === 'IMG_20261113_094504.mp4'));
  const unclassified = all.items.find(item => item.sources.some(source => source.sourceName === 'IMG_20261113_094507.mp4'));
  const gap = all.items.find(item => item.sources.some(source => source.sourceName === 'IMG_gap.mp4'));
  const sameContentItem = all.items.find(item => item.sources.some(source => source.sourceName === 'IMG_20261113_094505.mp4'));
  const sameNameItems = all.items.filter(item => item.sources.some(source => source.sourceName === 'IMG_20261113_094506.mp4'));
  for (const [name, item] of [
    ['口播', speech], ['钩子', hook], ['旧 VO', planned], ['旧 G', old],
    ['多用途', multi], ['未分类', unclassified], ['分析缺口', gap], ['同内容', sameContentItem],
  ]) assert(item, `缺少${name}素材`);
  assert.equal(sameNameItems.length, 2, '同名不同内容分别保留');
  assert.equal(sameContentItem.sources.length, 2, '同内容不同路径保留两个来源');
  assert(sameNameItems[0].contentFingerprint !== sameNameItems[1].contentFingerprint);
  const speechCode = logicalCodeOf(speech);
  for (const [name, item] of [
    ['口播', speech], ['钩子', hook], ['多用途', multi], ['未分类', unclassified],
    ['分析缺口', gap], ['同内容', sameContentItem],
  ]) assert.match(logicalCodeOf(item) ?? '', /^M\d+$/i, `${name}素材获得稳定 M 编号`);
  assert.match(speechCode, /^M\d+$/i);
  assert(planned.codes.some(code => code.logicalCode === 'VO2'), '旧 VO 编号保留');
  assert(old.codes.some(code => code.logicalCode === 'G2'), '旧 G 编号保留');
  const hookCode = logicalCodeOf(hook);
  const plannedCode = effectiveCodeOf(planned);
  const oldCode = effectiveCodeOf(old);
  const multiCode = logicalCodeOf(multi);
  const unclassifiedCode = logicalCodeOf(unclassified);
  const gapCode = logicalCodeOf(gap);
  assert.equal(planned.sources.some(source => source.plannedLine === PLANNED_LINE), true, '旧 VO 计划台词保留');
  assert.deepEqual(old.platforms, ['抖音'], '旧文件名平台限制保留');
  await expectFolderCount('all', '全部素材', 10);
  await page.screenshot({ path: path.join(evidence, '01-original-filenames-imported.png'), fullPage: true });
  assert.equal(calls.length, 0, '导入不自行调用模型');

  await page.reload({ waitUntil: 'networkidle' });
  await page.getByTestId('material-folder-uncategorized').click();
  await expect(page.getByTestId('material-result-count')).toContainText('10 段');
  await page.getByTestId('material-folder-all').click();
  await page.waitForTimeout(1_000);
  assert.equal(calls.length, 0, '刷新和切文件夹不调用模型');

  await openImportTools();
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  const callsBefore = calls.length;
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await withTimeout(firstRunSlow.entered, 60_000, 'first analysis reaches held vision call');
  await expect.poll(async () => (await view()).items.filter(item => item.analysis).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(5);
  gateEvents.push({ event: 'stop-clicked', at: Date.now() });
  await page.getByRole('button', { name: '停止本次分析', exact: true }).click();
  await expect.poll(async () => (await notes()).run.state, { timeout: 20_000 }).toBe('cancelled');
  firstRunSlow.release();
  const cancelled = await notes();
  const cancelledSpeech = cancelled.items.find(item => item.sourceName === 'IMG_20261113_094501.mp4');
  assert(cancelled.items.find(item => item.sourceName === 'IMG_gap.mp4').analysis === null, '停止后迟到的缺口画面不落库');
  assert(cancelled.items.filter(item => item.analysis).length >= 5, '停止保留已完成结果');
  const readinessAfterStop = await api(`/api/live-mixcut/viral/write-runs${q}&batchId=${batchId}`);
  assert.equal(readinessAfterStop.readiness.ok, false);
  assert(readinessAfterStop.readiness.missingAnalysis > 0, '停止留下的必要分析缺口会阻止正式写脚本');
  await page.screenshot({ path: path.join(evidence, '02-analysis-stopped-preserved.png'), fullPage: true });
  timings.firstAnalysisMs = Date.now() - startedAt;

  await selectAsset('IMG_20261113_094501.mp4');
  await page.getByRole('checkbox', { name: '钩子开头', exact: true }).uncheck();
  const speechOpeningFolder = page.getByRole('checkbox', { name: '口播开头', exact: true });
  if (await speechOpeningFolder.isChecked()) await speechOpeningFolder.uncheck();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  await page.getByRole('checkbox', { name: '痛点开头', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  await page.getByRole('checkbox', { name: '体验过程验证', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  await openImportTools();
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await expect.poll(async () => {
    const { run } = await notes();
    if (run.state === 'failed') throw new Error(JSON.stringify(run.errors));
    return run.state;
  }, { timeout: 120_000 }).toBe('completed');
  const completed = await notes();
  assert(completed.items.every(item => item.analysis), '重试补齐首轮未完成和失败项');
  const speechSaved = await itemNamed('094501');
  assert.deepEqual(speechSaved.folders, ['pain_opening', 'experience_process'], '迟到 AI 不覆盖人工分类');
  assert.equal(speechSaved.foldersOrigin, 'manual');
  assert(speechSaved.analysis, '人工只改用途，迟到的画面事实仍补齐');
  const readinessReady = await api(`/api/live-mixcut/viral/write-runs${q}&batchId=${batchId}`);
  assert.equal(readinessReady.readiness.ok, true, JSON.stringify(readinessReady.readiness));
  assert.equal(readinessReady.readiness.materialCount, 10);
  assert.equal(calls.slice(callsBefore).some(call => call.kind === 'classify'), false, '新画面自带用途，不重复调用补归类');
  timings.retryAnalysisMs = Date.now() - startedAt;

  await stop();
  await start();
  await page.goto(`${origin}/live-mixcut/${projectId}`, { waitUntil: 'networkidle' });
  await expect(page.getByTestId('material-browser')).toBeVisible({ timeout: 20_000 });
  let restartedView = await view();
  const restartedSpeech = restartedView.items.find(item => item.assetId === speech.assetId);
  assert.deepEqual(restartedSpeech.folders, ['pain_opening', 'experience_process']);
  assert(restartedSpeech.analysis);
  assert(logicalCodeOf(restartedSpeech) === speechCode, '重启后自动编号稳定');
  await selectAsset('IMG_20261113_094501.mp4');
  await expect(page.getByRole('checkbox', { name: '痛点开头', exact: true })).toBeChecked();
  await page.screenshot({ path: path.join(evidence, '03-restart-analysis-readback.png'), fullPage: true });

  await saveDetails({
    sourceName: 'IMG_20261113_094501.mp4',
    description: '人物坐下后对镜头说真实坐感，人工保留完整动作',
    start: 0.2,
    end: 4,
  });
  await saveDetails({
    sourceName: 'IMG_20261113_094504.mp4',
    xiaohongshuOnly: true,
  });
  const correctedSpeech = await itemNamed('094501');
  const correctedMulti = await itemNamed('094504');
  assert.equal(correctedSpeech.description, '人物坐下后对镜头说真实坐感，人工保留完整动作');
  assert.deepEqual([correctedSpeech.usableInUs, correctedSpeech.usableOutUs], [200_000, 4_000_000]);
  assert.deepEqual(correctedMulti.platforms, ['小红书']);
  const speechNote = await notesNamed('094501');
  assert.equal(speechNote.speech?.text, SPEECH_TEXT, '实际原声与人工片段分别保存');
  const plannedNote = await notesNamed('VO2_');
  assert.equal(plannedNote.plannedLine, PLANNED_LINE);
  assert.equal(plannedNote.speech?.text, SPEECH_TEXT, '旧计划台词与实际原声不混为一份');

  // 先导入并分析新素材，再做一次批量分类；撤销只回这一笔批量修改，不回滚新导入和新分析。
  await openImportTools();
  await bridge.chooseFiles([lateFile]);
  await expect.poll(async () => (await view()).items.length, { timeout: 25_000 }).toBe(11);
  const late = await itemNamed('094508');
  assert(late);
  const lateHold = holdVision('094508');
  await page.getByRole('button', { name: '分析素材', exact: true }).click();
  await withTimeout(lateHold.entered, 60_000, 'late-import analysis reaches held vision call');
  await selectAsset('IMG_20261113_094508.mp4');
  const latePromo = page.getByRole('checkbox', { name: '促销结尾', exact: true });
  if (await latePromo.isChecked()) {
    await latePromo.uncheck();
    await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  }
  await page.getByRole('checkbox', { name: '钩子开头', exact: true }).check();
  await expect(page.getByTestId('material-folder-save-status')).toHaveText('已保存');
  lateHold.release();
  await expect.poll(async () => (await notes()).run.state, { timeout: 30_000 }).toBe('completed');
  const lateAfterAnalysis = await itemNamed('094508');
  assert(lateAfterAnalysis.analysis, '新导入完成新分析');
  assert.deepEqual(lateAfterAnalysis.folders, ['hook_opening'], '迟到的 AI 不覆盖人工分类');
  assert.equal(lateAfterAnalysis.foldersOrigin, 'manual');

  await page.getByTestId('material-folder-all').click();
  await page.getByRole('button', { name: '开启多选', exact: true }).click();
  await page.getByRole('checkbox', { name: '选择素材 IMG_20261113_094502.mp4', exact: true }).check();
  await page.getByRole('checkbox', { name: '选择素材 G2_钩子_悬念-抗造_抖音_单人出镜.mp4', exact: true }).check();
  await page.getByRole('button', { name: '批量调整文件夹', exact: true }).click();
  const batchDialog = page.getByRole('dialog', { name: '批量调整文件夹' });
  await expect(batchDialog).toContainText('已选择 2 条素材');
  for (const label of ['钩子开头', '氛围结尾']) {
    const checkbox = batchDialog.getByRole('checkbox', { name: label, exact: true });
    if (await checkbox.isChecked()) await checkbox.uncheck();
  }
  await batchDialog.getByRole('checkbox', { name: '氛围结尾', exact: true }).check();
  await batchDialog.getByRole('button', { name: '保存分类', exact: true }).click();
  await expect(batchDialog).toHaveCount(0, { timeout: 15_000 });
  assert.deepEqual((await itemNamed('094502')).folders, ['atmosphere_ending']);
  assert.deepEqual((await itemNamed('G2_')).folders, ['atmosphere_ending']);
  await page.getByTestId('material-undo').click();
  await expect(page.getByText('已撤销最近一次分类修改', { exact: true })).toBeVisible();
  assert.deepEqual((await itemNamed('094502')).folders, ['hook_opening'], '批量撤销恢复两条各自旧值');
  assert.deepEqual((await itemNamed('G2_')).folders, ['hook_opening']);
  const reconciledLate = await view();
  assert(reconciledLate.items.some(item => item.assetId === late.assetId), '撤销不回滚新导入的素材');
  assert.equal(reconciledLate.items.find(item => item.assetId === late.assetId)?.analysis !== null, true, '撤销不回滚新分析');
  await page.screenshot({ path: path.join(evidence, '04-batch-undo-new-import.png'), fullPage: true });

  // 搜索、多选和当前文件夹只影响浏览，不缩小正式脚本池。
  await page.getByTestId('material-folder-hook_opening').click();
  const search = page.getByLabel('搜索当前文件夹', { exact: true });
  await search.fill('094502');
  if (await page.getByRole('button', { name: '开启多选', exact: true }).count()) {
    await page.getByRole('button', { name: '开启多选', exact: true }).click();
  }
  await page.getByRole('checkbox', { name: '选择素材 IMG_20261113_094502.mp4', exact: true }).check();
  const overviewBeforeWrite = await api(`/api/live-mixcut/viral/write-runs${q}&batchId=${batchId}`);
  assert.equal(overviewBeforeWrite.readiness.materialCount, 11, '搜索和多选不缩小正式素材池');
  assert.equal(await page.getByRole('button', { name: '保留', exact: true }).count(), 0, '没有逐条保留门槛');
  assert.equal(await page.getByRole('button', { name: '不使用', exact: true }).count(), 0, '没有逐条弃用门槛');
  await page.screenshot({ path: path.join(evidence, '05-zero-review-enter-scripts.png'), fullPage: true });
  await page.getByTestId('material-enter-scripts').click();
  await expect(page.getByRole('radio', { name: 'AI 写脚本', exact: true })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();

  // 分类保存失败：页面允许导航，但真正启动写脚本前拦截；重试保存后继续。
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(page.getByTestId('material-browser')).toBeVisible();
  await selectAsset('IMG_20261113_094502.mp4');
  state.failFolderSaves = 1;
  await page.locator('[data-material-category-panel]').last().locator('input[data-folder-id="promo_ending"]').check();
  await expect(page.getByText('测试分类保存失败', { exact: true })).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('material-enter-scripts').click();
  await expect(page.getByRole('radio', { name: 'AI 写脚本', exact: true })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  const chooseDouyin = async () => {
    const platforms = page.getByRole('checkbox', { name: /^写 .+ 的脚本$/ });
    await expect(platforms.first()).toBeVisible();
    for (const option of await platforms.all()) {
      if (await option.getAttribute('aria-label') === '写 抖音 的脚本') await option.check();
      else await option.uncheck();
    }
    await expect(page.getByRole('checkbox', { name: '写 抖音 的脚本', exact: true })).toBeChecked();
  };
  await chooseDouyin();
  await page.getByLabel('抖音 写几条', { exact: true }).fill('1');
  await expect(page.getByTestId('write-folder-save-blocked')).toBeVisible();
  const postsBeforeBlocked = writePosts.length;
  await page.getByRole('button', { name: '生成脚本', exact: true }).click();
  await expect(page.getByTestId('write-folder-save-blocked')).toContainText('没有保存成功');
  assert.equal(writePosts.length, postsBeforeBlocked, '保存失败时没有发出写脚本 POST');
  await page.screenshot({ path: path.join(evidence, '06-save-failure-blocked.png'), fullPage: true });
  await page.getByRole('button', { name: '重试保存', exact: true }).click();
  await expect(page.getByTestId('write-folder-save-blocked')).toHaveCount(0, { timeout: 15_000 });

  // 写文案与配镜：整池、平台限制、用途和两类口播引用都进入真实脚本。
  await expect(page.getByRole('radio', { name: 'AI 写脚本', exact: true })).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'AI 模型', exact: true })).toHaveValue(provider.id);
  await chooseDouyin();
  await page.getByLabel('抖音 写几条', { exact: true }).fill('1');
  await page.getByRole('button', { name: '生成脚本', exact: true }).click();
  await expect(page.getByText('第 1 条', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('heading', { name: '审脚本表', exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('script-tab-review')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('draft-fulltext')).not.toBeEmpty({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: '开始配镜', exact: true })).toHaveCount(0);
  await page.screenshot({ path: path.join(evidence, 'draft-review.png') });
  assert.equal(writePosts.length, postsBeforeBlocked + 1, '保存成功后只发出一次写脚本 POST');
  const draftCall = calls.find(call => call.kind === 'draft' && call.prompt.platform === '抖音');
  assert(draftCall, '写文案调用可控文本模型');
  const draftMaterials = draftCall.prompt.materialGroups.flatMap(group => group.items);
  const draftCodes = draftMaterials.map(item => item.code);
  assert(draftCodes.includes(oldCode), '抖音旧 G 素材进入整池');
  assert(draftCodes.includes(unclassifiedCode), '未分类但技术条件齐备的素材仍参与脚本');
  assert.equal(draftCodes.includes(multiCode), false, '仅小红书素材不进入抖音清单');
  assert.equal(draftMaterials.find(item => item.code === unclassifiedCode)?.folders.length, 0);
  assert.deepEqual(draftMaterials.find(item => item.code === oldCode)?.folders, ['hook_opening']);
  const voiceLines = draftCall.prompt.voiceOverLines;
  // 预分配名额只把这一条命中的原声交给模型（同一句原声不重复列出），
  // 实际原声和计划台词都保留在候选条目里，供模型判断能不能接上本稿主题。
  assert(voiceLines.some(item => item.logicalCode === speechCode && item.lineSource === 'source_speech' && item.line === SPEECH_TEXT));
  assert.equal(draftCall.prompt.voiceOverAssignment.logicalCode, speechCode, '名额分给实际原声能接上主卖点的那条');
  assert.equal(draftCall.prompt.voiceOverAssignment.actualText, SPEECH_TEXT, '适配判断看实际原声，不是计划台词');
  const plannedSlot = draftCall.prompt.voiceOverReference.find(item => item.logicalCode === plannedCode);
  assert.equal(plannedSlot, undefined, '没占到名额的口播不塞进这份候选清单，避免为了用原声换掉本稿话题');
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  await page.getByRole('button', { name: '去生成设置', exact: true }).click();
  await expect(page.getByTestId('script-tab-settings')).toHaveAttribute('aria-pressed', 'true', { timeout: 60_000 });
  const reviewUrl = `/api/live-mixcut/viral/review${q}&batchId=${batchId}`;
  const pendingReview = await api(reviewUrl);
  assert.equal(pendingReview.state, 'needs_schedule');
  assert.equal(pendingReview.model, null);
  assert(!calls.some(call => call.kind === 'ranking'), '点击生成前不提前配镜');
  await expect(page.getByRole('heading', { name: '选择脚本与生成设置', exact: true })).toBeVisible({ timeout: 20_000 });

  // 在生成设置配置声音和包装，点击生成时才准备编号公式。
  await page.getByRole('radio', { name: '原声优先，其余配音' }).check();
  await page.getByLabel('公式配音供应商').selectOption('vapi-qwen3-tts');
  await page.getByLabel('公式配音音色').selectOption('Cherry');
  await page.getByLabel('输出画幅').selectOption('3x4');
  await page.getByRole('radio', { name: '不加包装', exact: true }).check();
  await page.getByRole('radio', { name: '不加音乐', exact: true }).check();
  await expect(page.getByRole('button', { name: '生成', exact: true })).toBeEnabled({ timeout: 20_000 });
  const [generatedResponse] = await Promise.all([
    page.waitForResponse(response => response.url().includes('/formula/generation?') && response.request().method() === 'POST'),
    page.getByRole('button', { name: '生成', exact: true }).click(),
  ]);
  assert(generatedResponse.ok(), await generatedResponse.text());
  const generation = await generatedResponse.json();
  // 点一次生成后留在生成设置；成片就绪后再从进度面板进检查成片。
  await expect(page.getByTestId('script-tab-settings')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('generation-progress')).toBeVisible({ timeout: 20_000 });
  assert.equal(generation.outputCount, 1);
  const review = await api(reviewUrl);
  assert.equal(review.state, 'confirmed');
  assert.equal(review.model?.id, provider.id);
  assert.equal(calls.filter(call => call.kind === 'ranking').length, 1, '点击生成后按所选模型配镜一次');
  const film = review.films.find(item => item.status === 'planned');
  assert(film, '生成请求已保存初始镜头');
  assert.equal(film.formula.split(' ')[0], speechCode, '编号公式从真实原声口播开始');
  assert.deepEqual(film.slots.map(slot => slot.code), film.formula.split(' '));
  const imports = await api(`${formulaBase}/imports${q}`);
  assert(imports.scripts.rows.some(row => String(row.originalFormula).split(' ')[0] === speechCode));
  const savedSettings = await api(`${formulaBase}/settings${q}`);
  const requestRow = await readDb(generation.requestId);
  assert(requestRow);
  const frozenRequest = JSON.parse(requestRow.inputJson);
  const snapshot = frozenRequest.materialSnapshot;
  assert.equal(snapshot.structureVersion, 'formula-generation-material-snapshot/2');
  const frozenSpeech = snapshot.view.items.find(item => item.assetId === speech.assetId);
  const frozenMulti = snapshot.view.items.find(item => item.assetId === multi.assetId);
  assert.equal(frozenSpeech.description, '人物坐下后对镜头说真实坐感，人工保留完整动作');
  assert.deepEqual([frozenSpeech.range.ranges[0].inUs, frozenSpeech.range.ranges[0].outUs], [200_000, 4_000_000]);
  assert.deepEqual(frozenSpeech.folders, ['pain_opening', 'experience_process']);
  assert.equal(frozenSpeech.speechReference.actualText, SPEECH_TEXT);
  assert.deepEqual(frozenMulti.platforms, ['小红书']);
  const frozenBeforeEdits = JSON.stringify(snapshot);

  let workspace;
  await poll(async () => {
    workspace = await api(`${batchBase}/workspace${q}`);
    if (workspace.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(workspace.formulaGeneration));
    return workspace.formulaGeneration?.ready === 1 && workspace.formulaGeneration.finished;
  }, 'current generated output ready', 120_000);
  const readyItem = workspace.formulaGeneration.items.find(item => item.status === 'ready');
  assert(readyItem, '生成进度给出可审片计划');
  const card = workspace.cards.find(item => item.planId === readyItem.planId);
  assert(card, '生成后出现本机可预览成片');
  const arrangement = await api(`${batchBase}/outputs/${card.planId}/arrangement${q}`);
  timings.generationMs = Date.now() - startedAt;
  assert(arrangement.editable && arrangement.formulaPreview);
  assert(arrangement.clips.length >= 2);
  const speechClip = arrangement.clips.find(clip => clip.assetId === speech.assetId);
  assert(speechClip, '成片实际取用人工修正的口播素材');
  assert(speechClip.sourceStartUs >= 200_000 && speechClip.sourceEndUs <= 4_000_000, '实际取段落在人工有效片段内');
  assert(arrangement.audioPlan.clips.some(clip => clip.kind === 'source' && clip.linkedVideoClipId === speechClip.clipId));
  assert(arrangement.audioPlan.clips.some(clip => clip.kind === 'narration'));
  assert(arrangement.subtitleCues.some(cue => cue.text.includes(SPEECH_TEXT)), '字幕使用实际原声');
  assert(arrangement.subtitleCues.some(cue => cue.text.includes('轻松擦洗') || cue.text.includes('点下方链接')), '其余文案有对应字幕');

  // 预览音频由正式应用提供，并实际含声音。
  const decodedAudio = [];
  for (const clip of arrangement.formulaPreview.audioTimeline.clips) {
    const response = await fetch(`${origin}${clip.url}`);
    assert(response.ok, `${clip.kind} preview audio is served by the real app`);
    const extension = clip.kind === 'source' ? 'mp4' : 'wav';
    const file = path.join(evidence, `${clip.kind}-preview-audio.${extension}`);
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    const probed = spawnSync(ffprobe.path, ['-v', 'error', '-show_streams', '-of', 'json', file], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(probed.status, 0, probed.stderr);
    const audio = JSON.parse(probed.stdout).streams.find(stream => stream.codec_type === 'audio');
    assert(audio && Number(audio.sample_rate) === 48_000);
    const decoded = spawnSync(ffmpeg, ['-i', file, '-ss', '0.3', '-t', '0.8', '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'],
      { maxBuffer: 4 * 1024 * 1024, timeout: 20_000 });
    assert.equal(decoded.status, 0, decoded.stderr?.toString());
    const samples = new Float32Array(decoded.stdout.buffer, decoded.stdout.byteOffset, decoded.stdout.length / 4);
    let squares = 0;
    for (const sample of samples) squares += sample ** 2;
    const rms = Math.sqrt(squares / samples.length);
    assert(rms > 0.005, `${clip.kind} preview carries actual sound`);
    decodedAudio.push({ kind: clip.kind, sampleRate: Number(audio.sample_rate), rms });
  }

  await page.getByRole('button', { name: '检查成片', exact: true }).click();
  const preview = page.locator('section[aria-label="成片实时预览"]');
  await expect(preview).toBeVisible({ timeout: 20_000 });
  await expect(preview.getByRole('button', { name: '播放', exact: true })).toBeEnabled();
  await preview.getByRole('button', { name: '播放', exact: true }).click();
  const firstCue = arrangement.subtitleCues[0];
  // 播放头先走 0.8 秒封面（FINAL_EDIT_INTRO_DURATION_US），字幕时间戳是正片时间；
  // 只有播放头进入这一句的正片区间时，预览才应该显示同一条字幕。
  const introSec = FINAL_EDIT_INTRO_DURATION_US / 1_000_000;
  await expect.poll(async () => {
    const audioErrors = await preview.locator('audio').evaluateAll(tracks =>
      tracks.filter(track => track.error).map(track => track.error.message));
    assert.deepEqual(audioErrors, [], '播放首句时预览人声轨应能正常解码');
    const playheadSec = Number(await preview.getByLabel('播放位置', { exact: true }).inputValue());
    const label = await preview.locator('svg[role="img"]').getAttribute('aria-label');
    const bodyUs = Math.round((playheadSec - introSec) * 1_000_000);
    return bodyUs >= firstCue.startUs && bodyUs < firstCue.endUs && label === `字幕：${firstCue.text}`;
  }, { timeout: 20_000 }).toBe(true);
  await expect(preview.getByLabel(`字幕：${firstCue.text}`, { exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '08-local-playable-preview.png'), fullPage: true });
  await preview.getByRole('button', { name: '暂停', exact: true }).click();
  timings.previewPlayMs = Date.now() - startedAt;

  // 冻结后再修改分类、片段和平台：旧请求与旧成片不变；新请求读取新资料。
  const editingResponse = await fetch(`${origin}${formulaBase}/input-revisions${q}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedBatchVersionId: generation.batchVersionId,
      expectedInputRevision: frozenRequest.inputRevision }),
  });
  const editing = await editingResponse.json();
  assert(editingResponse.ok, JSON.stringify(editing));
  assert.equal(editing.editable, true);
  const currentView = await view();
  const speechCurrent = currentView.items.find(item => item.assetId === speech.assetId);
  await api(`${formulaBase}/material-folders${q}`, {
    assetId: speech.assetId,
    folders: ['promo_ending'],
    expectedRevision: speechCurrent.foldersRevision,
  }, 'PATCH');
  const ranges = await api(`${formulaBase}/ranges${q}`);
  const speechRange = ranges.items.find(item => item.assetId === speech.assetId);
  await api(`${formulaBase}/ranges${q}`, {
    assetId: speech.assetId,
    contentFingerprint: speech.contentFingerprint,
    expectedInputRevision: ranges.inputRevision,
    expectedRangeRevision: speechRange.saved?.revision ?? 0,
    confirmed: true,
    ranges: [{ inUs: 150_000, outUs: 4_000_000 }],
  }, 'PUT');
  const currentMulti = currentView.items.find(item => item.assetId === multi.assetId);
  await api(`${formulaBase}/material-details${q}`, {
    assetId: multi.assetId,
    platforms: { expectedRevision: currentMulti.detailsRevision, value: ['抖音'] },
  }, 'PATCH');
  const unchangedArrangement = await api(`${batchBase}/outputs/${card.planId}/arrangement${q}`);
  assert.equal(unchangedArrangement.outputVersionId, arrangement.outputVersionId, '冻结后再改资料不重写旧成片');
  assert.deepEqual(unchangedArrangement.clips, arrangement.clips);
  assert.deepEqual(unchangedArrangement.subtitleCues, arrangement.subtitleCues);
  assert.equal(JSON.stringify(JSON.parse((await readDb(generation.requestId)).inputJson).materialSnapshot), frozenBeforeEdits,
    '冻结请求逐字不变');

  const revisedImports = await api(`${formulaBase}/imports${q}`);
  const revisedSettings = await api(`${formulaBase}/settings${q}`);
  const revisedSaved = await api(`${formulaBase}/settings${q}`, {
    expectedInputRevision: revisedImports.revision,
    expectedSettingsRevision: revisedSettings.saved?.revision ?? 0,
    scriptsSessionId: revisedSettings.scriptsSessionId,
    settings: revisedSettings.saved?.settings ?? savedSettings.saved.settings,
  }, 'PUT');
  assert(revisedSaved.saved);
  const finalImports = await api(`${formulaBase}/imports${q}`);
  const secondGeneration = await api(`${formulaBase}/generation${q}`, {
    requestKey: 'e2e-second-generation',
    settingsId: revisedSaved.saved.id,
    expectedInputRevision: finalImports.revision,
  });
  const revisedRow = await readDb(secondGeneration.requestId);
  const revisedSnapshot = JSON.parse(revisedRow.inputJson).materialSnapshot;
  const revisedSpeech = revisedSnapshot.view.items.find(item => item.assetId === speech.assetId);
  const revisedMulti = revisedSnapshot.view.items.find(item => item.assetId === multi.assetId);
  assert.deepEqual(revisedSpeech.folders, ['promo_ending']);
  assert.deepEqual([revisedSpeech.range.ranges[0].inUs, revisedSpeech.range.ranges[0].outUs], [150_000, 4_000_000]);
  assert.deepEqual(revisedMulti.platforms, ['抖音'], '新请求读取新平台资料');
  assert.equal(JSON.stringify(JSON.parse((await readDb(generation.requestId)).inputJson).materialSnapshot), frozenBeforeEdits,
    '新请求开始后旧请求仍保持冻结');
  await page.screenshot({ path: path.join(evidence, '09-new-input-snapshot.png'), fullPage: true });
  for (const [file, hash] of sourceHashes) {
    assert.equal(sha256(file), hash, `导入、分析和生成没有改写源文件：${path.basename(file)}`);
  }

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);
  const folderCounts = (await folderResult('all')).counts;
  const machine = {
    platform: `${os.platform()} ${os.release()} ${process.arch}`,
    cpu: os.cpus()[0]?.model,
    memoryGiB: Math.round(os.totalmem() / 1024 ** 3),
    node: process.version,
    browser: 'packaging/runtime/chrome-headless-shell',
  };
  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(),
    ticket: '14',
    machine,
    note: `媒体由 ffmpeg 合成，口播音轨由${speechFixtureSource}生成；不是用户真实拍摄素材。外部 AI/ASR/TTS/对齐均为可控 HTTP 替身，未调用真实模型。`,
    projectId,
    batchId,
    viewport: '1440x1000（主流程）；五视口复用票 12 证据',
    materialFiles: initialFiles.length + 1,
    uniqueAssets: 11,
    sourceFilesUnchanged: sourceHashes.size,
    autoCodes: {
      speech: speechCode,
      hook: hookCode,
      planned: plannedCode,
      old: oldCode,
      multi: multiCode,
      unclassified: unclassifiedCode,
      gap: gapCode,
    },
    sameContentSources: sameContentItem.sources.length,
    sameNameDifferentAssets: sameNameItems.length,
    folderCounts,
    manual: {
      speechAnalysisAlreadyPresentAtStop: Boolean(cancelledSpeech?.analysis),
      speechFolders: restartedSpeech.folders,
      speechDescription: correctedSpeech.description,
      speechRange: [correctedSpeech.usableInUs, correctedSpeech.usableOutUs],
      multiPlatforms: correctedMulti.platforms,
      speechActual: speechNote.speech?.text,
      plannedLine: plannedNote.plannedLine,
      plannedActual: plannedNote.speech?.text,
    },
    script: {
      formula: film.formula,
      draftCodes: [...new Set(draftCodes)].sort(),
      voiceLines: voiceLines.map(item => ({ code: item.logicalCode, source: item.lineSource, text: item.line })),
    },
    generation: {
      requestId: generation.requestId,
      planId: card.planId,
      outputVersionId: arrangement.outputVersionId,
      snapshotVersion: snapshot.structureVersion,
      frozenSpeech: {
        description: frozenSpeech.description,
        folders: frozenSpeech.folders,
        range: frozenSpeech.range,
        speechReference: frozenSpeech.speechReference,
      },
      frozenPlatformLimited: frozenMulti.platforms,
      clips: arrangement.clips.map(clip => ({
        clipId: clip.clipId, assetId: clip.assetId, sourceStartUs: clip.sourceStartUs,
        sourceEndUs: clip.sourceEndUs, timelineStartUs: clip.timelineStartUs,
        timelineEndUs: clip.timelineEndUs,
      })),
      audioKinds: arrangement.audioPlan.clips.map(clip => clip.kind),
      subtitles: arrangement.subtitleCues.map(cue => ({ text: cue.text, startUs: cue.startUs, endUs: cue.endUs })),
      decodedAudio,
    },
    revisedGeneration: {
      requestId: secondGeneration.requestId,
      speechFolders: revisedSpeech.folders,
      speechRange: revisedSpeech.range,
      multiPlatforms: revisedMulti.platforms,
    },
    timingsMs: {
      import: timings.importMs,
      firstAnalysisToStop: timings.firstAnalysisMs,
      retryAnalysisComplete: timings.retryAnalysisMs,
      generationComplete: timings.generationMs,
      playablePreviewChecked: timings.previewPlayMs,
      total: Date.now() - startedAt,
    },
    controlledCalls: calls.map(call => ({
      kind: call.kind, at: call.at, model: call.model, sourceName: call.sourceName,
      images: call.images, status: call.status, text: call.kind === 'tts' ? call.text : undefined,
    })),
    pageErrors,
    fixtureErrors,
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('material folders end-to-end production acceptance passed');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'),
      `${error instanceof Error ? error.stack ?? error.message : String(error)}\n\n${logs}\n\n${JSON.stringify(calls)}\n\n${JSON.stringify(fixtureErrors)}\n\n${JSON.stringify(gateEvents)}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  bridge?.cleanup();
  await stop().catch(() => {});
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  if (!keepRoot) fs.rmSync(root, { recursive: true, force: true });
  else fs.writeFileSync(path.join(evidence, 'tmp-root.txt'), `${root}\n`);
}
