// 一次性内容审核定位：沿用真实抽帧和 OpenAI-compatible 传输，不把密钥或图片写入报告。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { chatCompletion } from '../../lib/script-providers/openai-compatible.ts';
import { probeDurationSec, runFfmpeg } from '../../lib/ffmpeg.ts';
import { VIDEO_ACTION_MAX_FRAMES, videoActionFrameLabel, videoActionFrameStepUs } from '../../lib/media-core/adapters/video-analysis-prompt.ts';

const out = path.resolve('outputs/verification/failed-material-review');
const videos = [
  { name: 'G13', file: 'I:/LiveMixcutData/storage/live-mixcut/media/6a7a29bb-3e1f-47fc-96c3-5543e474f7d4/212250c683548525c629fbfbd503253735d424cd26d437c6f9d0c16f78d177c6.mp4' },
  { name: 'VO67', file: 'I:/LiveMixcutData/storage/live-mixcut/media/6a7a29bb-3e1f-47fc-96c3-5543e474f7d4/91806df19bb84d6c4b4aed21df928c1c7abcd48e3e153bad8f24a3b72dbb1369.mp4' },
];
const db = new Database('I:/LiveMixcutData/data/workbench.db', { readonly: true, fileMustExist: true });
const row = db.prepare('SELECT * FROM script_providers WHERE id=?').get('gpt');
db.close();
assert(row?.apiKey && row?.baseUrl && row?.model, 'GPT provider is not configured');
const config = { name: 'GPT / OpenAI', defaultBaseUrl: row.defaultBaseUrl, defaultModel: row.defaultModel, maxTokens: 32 };
const runtime = { baseUrl: row.baseUrl, apiKey: row.apiKey, model: row.model, maxTokens: 32 };
const report = { model: row.model, calls: [], videos: [] };
const reportPath = path.join(out, 'diagnostic-report.json');
const save = () => fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

async function extract(video) {
  const durationUs = Math.round((await probeDurationSec(video.file)) * 1_000_000);
  const stepUs = videoActionFrameStepUs(durationUs);
  const directory = path.join(out, 'frames', video.name);
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  await runFfmpeg(['-i', video.file, '-an', '-vf', `fps=1000000/${stepUs}:eof_action=pass,scale=960:960:force_original_aspect_ratio=decrease`,
    '-frames:v', String(VIDEO_ACTION_MAX_FRAMES + 1), '-q:v', '4', '-y', path.join(directory, 'f%04d.jpg')], { timeoutMs: 180_000 });
  const frames = fs.readdirSync(directory).filter(name => /^f\d{4}\.jpg$/.test(name)).sort()
    .map((name, position) => ({ timeUs: position * stepUs, file: path.join(directory, name) }))
    .filter((frame, position) => (position === 0 || frame.timeUs < durationUs) && fs.statSync(frame.file).size > 0)
    .slice(0, VIDEO_ACTION_MAX_FRAMES)
    .map((frame, position) => ({ ...frame, index: position + 1 }));
  assert(frames.length, `${video.name} produced no frames`);
  return { durationUs, stepUs, frames };
}

async function diagnose(video, frames) {
  const rejected = [];
  const groupOnly = [];
  const probe = async group => {
    const range = [group[0].index, group.at(-1).index];
    const started = Date.now();
    let status;
    try {
      await chatCompletion(config, {
        systemPrompt: 'You are a diagnostic assistant. Reply with OK only.',
        userPrompt: 'These are numbered frames from a product video. Reply with OK only.',
        responseFormat: 'text', maxTokens: 32, timeoutMs: 120_000,
        images: group.map(frame => ({ mimeType: 'image/jpeg', imageBase64: fs.readFileSync(frame.file).toString('base64'), label: videoActionFrameLabel(frame) })),
      }, runtime);
      status = 'accepted';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/HTTP 451|内容审核拒绝/i.test(message)) throw error;
      status = 'rejected';
    }
    report.calls.push({ video: video.name, from: range[0], to: range[1], status, durationMs: Date.now() - started });
    save();
    console.log(`${video.name} 图${range[0]}–${range[1]}: ${status === 'rejected' ? '451 REJECTED' : 'accepted'} (${Date.now() - started}ms)`);
    if (status === 'accepted') return false;
    if (group.length === 1) {
      rejected.push({ index: group[0].index, timeSeconds: group[0].timeUs / 1_000_000, file: group[0].file });
      save();
      return true;
    }
    const middle = Math.ceil(group.length / 2);
    const leftRejected = await probe(group.slice(0, middle));
    const rightRejected = await probe(group.slice(middle));
    if (!leftRejected && !rightRejected) groupOnly.push(range);
    return true;
  };
  await probe(frames);
  return { rejected, groupOnly };
}

for (const video of videos) {
  const extracted = await extract(video);
  console.log(`${video.name}: ${extracted.frames.length} frames, step=${extracted.stepUs / 1_000_000}s`);
  const result = await diagnose(video, extracted.frames);
  report.videos.push({ name: video.name, durationUs: extracted.durationUs, stepUs: extracted.stepUs,
    frameCount: extracted.frames.length, rejectedFrames: result.rejected, groupOnlyRejections: result.groupOnly });
  save();
}
console.log(`Report: ${reportPath}`);
