// Test-side fixture only: the application keeps its real HTTP adapters, SQLite,
// scheduler, media tools and storage. Unknown external requests fail closed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import ffmpeg from 'ffmpeg-static';
import { lunaBoundaryFixture } from './live-mixcut-playwright-runtime.mjs';

export async function freePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

export function mediaCommand(args) {
  const result = spawnSync(ffmpeg, ['-y', ...args], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
}

export async function createProductionFixture(options = {}) {
  const buildRoot = path.resolve(options.buildRoot || process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
  const root = options.root || fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-production-'));
  const evidence = path.resolve(options.evidence || 'outputs/verification/05-preview');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(evidence, { recursive: true });
  const inputsDir = path.join(root, 'test-inputs');
  fs.mkdirSync(inputsDir, { recursive: true });
  const cert = path.join(root, 'fixture-cert.pem');
  const key = path.join(root, 'fixture-key.pem');
  const openssl = process.platform === 'win32'
    ? path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'usr', 'bin', 'openssl.exe')
    : '/usr/bin/openssl';
  const generated = spawnSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-keyout', key, '-out', cert, '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
  { encoding: 'utf8', timeout: 20_000 });
  assert.equal(generated.status, 0, generated.stderr);
  fs.chmodSync(key, 0o600);

  const voiceWav = path.join(inputsDir, 'fixture-tts.wav');
  mediaCommand(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=48000', '-ac', '1', '-c:a', 'pcm_s16le', voiceWav]);
  const calls = [];
  const errors = [];
  const pendingJudgments = [], pendingTts = [], pendingVision = [], pendingColumns = [];
  const controls = { failAsr: false, failTtsMatch: null, holdTtsMatch: null, holdJudgment: false, holdJudgmentMatch: null, holdVision: false, holdColumns: false,
    // 工单 07：让包含这个标记的文案句拿不到候选，用来在真实生产 UI 里造一句缺口。
    gapLineMatch: null, pendingJudgments, pendingTts,
    release() { for (const list of [pendingJudgments, pendingTts, pendingVision, pendingColumns]) for (const resolve of list.splice(0)) resolve(); } };
  const fixture = https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      if (request.url === '/v1/chat/completions') {
        const payload = JSON.parse(bytes);
        const content = payload.messages.find(message => message.role === 'user').content;
        let answer;
        if (Array.isArray(content)) {
          const text = content.find(part => part.type === 'text').text;
          // ADR-0009：首轮画面分析要按 material-visual-boundary/1 回答一个连续有效片段；
          // 任一端含糊时同一模型还会被要求做 Luna 粗定位或首尾独立复核。两类请求都必须
          // 回答，否则素材拿不到「新规则确认的有效片段」，后续生成直接 409。
          const boundary = lunaBoundaryFixture(text, content);
          if (boundary) {
            calls.push({ kind: boundary.kind, model: payload.model });
            answer = boundary.answer;
          } else {
            const total = Number(text.match(/给出 (\d+) 张图/)[1]);
            const images = content.filter(part => part.type === 'image_url');
            assert(images.length > 0);
            assert.equal(images.length, total);
            for (const image of images) {
              assert(image.image_url.url.startsWith('data:image/jpeg;base64,'));
              assert.equal((await sharp(Buffer.from(image.image_url.url.split(',')[1], 'base64')).metadata()).format, 'jpeg');
            }
            calls.push({ kind: 'vision', model: payload.model, images: images.length });
            if (controls.holdVision) await new Promise(resolve => pendingVision.push(resolve));
            answer = { summary: '合成测试画面展示', sellingPoints: [], semanticTags: ['展示'], qualityIssues: [], coverFrames: [], folders: [],
              effectiveRange: { continuous: true,
                start: { frame: 1, certainty: 'clear', reason: '首帧已进入正式拍摄状态' },
                end: { frame: total, certainty: 'clear', reason: '尾帧仍在正式拍摄状态' } },
              action: { description: '合成测试画面展示', kind: 'continuous', startFrame: 1, endFrame: total } };
          }
        } else if (typeof content === 'string' && content.includes('可选的固定用途文件夹')) {
          // 补归类只发文字资料；返回空用途即可，真实素材没有固定用途也合法。
          calls.push({ kind: 'classify', model: payload.model });
          answer = { folders: [], reason: '合成测试素材不归入固定用途' };
        } else {
          const prompt = JSON.parse(content);
          if (prompt.kind === 'scripts') {
            calls.push({ kind: 'columns', model: payload.model });
            if (controls.holdColumns) await new Promise(resolve => pendingColumns.push(resolve));
            answer = { mapping: [{ sheetId: prompt.sheet.id, headerRow: 1, columns: {
              序号: 1, 平台: 2, 镜头数: 3, '预估时长(s)': 4, '画面分镜(逻辑镜号组合)': 5, 脚本文案: 6,
            } }] };
          } else if (prompt.kind === 'formula_line_matching') {
            // 生产生成入口先逐句配镜再定编号公式（工单 05）。夹具把本平台全部可用素材
            // 都当作合格候选交给解析与纯计算选择；真实语义由 line-matching 单元测试覆盖。
            // controls.gapLineMatch 打开时，含该标记的句子返回空候选，用来在真实生产 UI
            // 里复现「这句缺镜」；默认关闭，不影响其他用例。
            const materials = Array.isArray(prompt.materials) ? prompt.materials : [];
            const v2 = prompt.structureVersion === 'formula-line-matching/2';
            const issued = Array.isArray(prompt.candidates) ? prompt.candidates : [];
            calls.push({ kind: 'line_matching', model: payload.model, lines: prompt.script.lines,
              materials: materials.map(item => item.code), structureVersion: prompt.structureVersion ?? 'legacy' });
            if (v2) {
              // 新规则（试跑开关）按 candidateId 作答：普通展示句不要求动作证明，
              // 每个已发放候选都可判为 eligible，取段窗由服务端按 take-policy 计算。
              answer = { lines: prompt.script.lines.map(line => ({
                lineIndex: line.lineIndex,
                need: { kind: 'display', explicit: false, subject: null, detail: null, action: null,
                  location: null, beforeStates: [], afterStates: [] },
                candidates: controls.gapLineMatch && String(line.text).includes(controls.gapLineMatch) ? []
                  : issued.map(item => ({ candidateId: item.candidateId, score: 8, matchedFactIds: [] })),
              })) };
            } else {
              answer = { lines: prompt.script.lines.map(line => ({
                lineIndex: line.lineIndex,
                candidates: controls.gapLineMatch && String(line.text).includes(controls.gapLineMatch) ? []
                  : materials.map(item => ({ code: item.code, score: 8, subject: null, detail: null,
                    action: null, moment: null })),
              })) };
            }
          } else if (prompt.kind === 'formula_judgment') {
            calls.push({ kind: 'judgment', model: payload.model, lines: prompt.script.lines,
              voiceOvers: prompt.voiceOvers, materials: prompt.materials.map(item => item.assetId) });
            // holdJudgmentMatch：只挂起提示里包含该标记的那一条（用于「另一条仍在后台配镜时继续编辑」）；
            // 默认 null，与布尔 holdJudgment 一样在 release() 时统一放行。
            if (controls.holdJudgment
              || (controls.holdJudgmentMatch && JSON.stringify(prompt).includes(controls.holdJudgmentMatch))) {
              await new Promise(resolve => { pendingJudgments.push(resolve); });
            }
            answer = { similar: prompt.voiceOvers.some(item => item.logicalCode === 'VO1') ? [{ lineIndex: 0, logicalCode: 'VO1' }] : [],
              bestVo: null, related: prompt.script.lines.map(line => ({ lineIndex: line.lineIndex, assetIds: prompt.materials.map(item => item.assetId) })) };
          } else if (prompt.kind === 'viral_template_analysis') {
            calls.push({ kind: 'template_analysis', model: payload.model });
            answer = { 说话感觉: '像朋友聊天', 开头词: ['你家'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给理由', 禁用词: ['绝了'] };
          } else if (prompt.kind === 'viral_point_filter') {
            calls.push({ kind: 'point_filter', model: payload.model });
            answer = { keep: Array.from({ length: prompt.sellingPoints?.length ?? 0 }, (_, index) => index + 1) };
          } else if (prompt.kind === 'viral_draft') {
            // 方案 C 按选题写稿：只回固定合成文案，围绕传入的策划场景/痛点/买家问题，数字与功效只用事实原文。
            calls.push({ kind: 'draft', model: payload.model, topicPlan: prompt.topicPlan, buyerQuestion: prompt.buyerQuestion, prompt });
            const t = prompt.topicPlan ?? {};
            const sceneText = String(t.scene ?? '床边收纳').replace(/[^\u4e00-\u9fff]/g, '');
            const tail = sceneText.slice(-2);
            const anchor = sceneText.slice(-4);
            const cta = `点下方链接看看${tail}。`;
            const segments = [
              { label: '钩子', text: `${t.scene ?? '床边收纳'}。`, refs: [], evidenceRefs: [], actionRefs: [] },
              { label: '痛点', text: `${t.painPoint ?? '书没处放'}。`, refs: [], evidenceRefs: [], actionRefs: [] },
              { label: '卖点', text: `${anchor}时床头置物板可放绘本。`, refs: [1], evidenceRefs: [1], actionRefs: [] },
              { label: '逼单', text: cta, refs: [], evidenceRefs: [], actionRefs: [] },
            ];
            answer = { title: sceneText.slice(0, 10), coverTitleParts: { primary: String(t.primaryPointTitle ?? '床头置物').slice(0, 12), secondary: '床头好收纳' },
              note: `围绕「${t.audience?.name ?? ''}」的场景回答；保留模板结构。`,
              buyerQuestion: { id: prompt.buyerQuestion?.id ?? 'tq', text: prompt.buyerQuestion?.text ?? String(t.buyerQuestion ?? '') },
              ending: { type: 'cta', text: cta }, segments };
          } else if (prompt.kind === 'viral_repair') {
            calls.push({ kind: 'repair', model: payload.model });
            answer = prompt.currentDraft;
          } else if (prompt.kind === 'viral_ranking') {
            calls.push({ kind: 'ranking', model: payload.model });
            const codes = (prompt.materials ?? []).map(item => item.code);
            answer = { lines: (prompt.lines ?? []).map(line => ({ lineIndex: line.lineIndex,
              candidates: codes.map(code => ({ code, score: 8 })), voiceOverIndex: null })) };
          } else throw new Error(`Unknown chat request kind: ${prompt.kind}`);
        }
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
      } else if (request.url === '/asr') {
        const payload = JSON.parse(bytes);
        assert.equal(payload.request.model_name, 'bigmodel');
        const wav = Buffer.from(payload.audio.data, 'base64');
        assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
        calls.push({ kind: 'asr', bytes: wav.length });
        if (controls.failAsr) {
          response.writeHead(200, { 'X-Api-Status-Code': '45000001', 'Content-Type': 'application/json' }).end('{}');
          return;
        }
        response.writeHead(200, { 'X-Api-Status-Code': '20000000', 'Content-Type': 'application/json' }).end(JSON.stringify({
          result: { text: '坐得稳。', utterances: [{ words: [{ text: '坐得稳', start_time: 250, end_time: 2750 }] }] },
        }));
      } else if (request.url === '/v1/audio/speech') {
        const payload = JSON.parse(bytes);
        assert.equal(payload.model, 'qwen3-tts-flash');
        assert.equal(payload.voice, 'Cherry');
        assert.equal(typeof payload.input, 'string');
        // 有声方式的失败注入：只让匹配的文案配音失败，其余文案照常合成，
        // 用来构造「一条成片失败、另一条独立成功」的真实上游失败。
        if (controls.failTtsMatch && payload.input.includes(controls.failTtsMatch)) {
          calls.push({ kind: 'tts_failed', text: payload.input });
          response.writeHead(500, { 'Content-Type': 'application/json' })
            .end(JSON.stringify({ error: 'fixture_tts_unavailable', message: '合成测试配音服务不可用' }));
          return;
        }
        calls.push({ kind: 'tts', text: payload.input, voice: payload.voice });
        if (controls.holdTtsMatch && payload.input.includes(controls.holdTtsMatch)) {
          await new Promise(resolve => { pendingTts.push(resolve); });
        }
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ output: { audio: { data: fs.readFileSync(voiceWav).toString('base64') } } }));
      } else if (request.url === '/v1/audio/transcriptions') {
        const form = await new Request('https://127.0.0.1/transcription', { method: 'POST', headers: request.headers, body: bytes }).formData();
        const prompt = String(form.get('prompt') || '');
        const file = form.get('file');
        assert(file && file.size > 44, 'alignment receives actual audio');
        assert(prompt.length > 0, 'alignment expected narration is explicit');
        calls.push({ kind: 'alignment', text: prompt, bytes: file.size });
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ text: prompt, words: [{ word: prompt, start: 0.1, end: 1.9 }] }));
      } else throw new Error(`Unknown external endpoint: ${request.url}`);
    } catch (error) {
      errors.push(String(error));
      response.writeHead(501, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'fixture_contract_failed' }));
    }
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const fixtureOrigin = `https://127.0.0.1:${fixture.address().port}`;
  const port = await freePort();
  let origin = `http://127.0.0.1:${port}`;
  let server;
  let logs = '';
  async function start() {
    let launchLogs = '';
    server = spawn(process.execPath, [options.launcher === 'runtime-entry' ? 'runtime/server-entry.js' : 'server.js'], { cwd: path.join(buildRoot, '.next/standalone'),
      env: { ...process.env, LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
        CREATIVE_STUDIO_PACKAGING_DIR: path.join(buildRoot, 'packaging'), NODE_EXTRA_CA_CERTS: cert,
        FINAL_EDIT_ALIGNMENT_BASE_URL: fixtureOrigin, FINAL_EDIT_ALIGNMENT_API_KEY: 'fixture-only', FINAL_EDIT_ALIGNMENT_MODEL: 'whisper-1',
        HOSTNAME: '127.0.0.1', PORT: String(port), NEXT_TELEMETRY_DISABLED: '1',
        CREATIVE_STUDIO_SERVER_ROOT: path.join(buildRoot, '.next/standalone'), ...options.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout.on('data', chunk => {
      logs += chunk; launchLogs += chunk;
      const ready = launchLogs.match(/__CREATIVE_STUDIO_READY__ (\{[^\n]+\})/);
      if (ready) origin = `http://127.0.0.1:${JSON.parse(ready[1]).port}`;
    });
    server.stderr.on('data', chunk => { logs += chunk; });
    await poll(async () => { try { return (await fetch(origin)).ok; } catch { return false; } }, 'production startup', 60_000);
  }
  async function stop() {
    if (!server || server.exitCode !== null) return;
    const owned = server;
    const shutdown = await fetch(`${origin}/api/shutdown`, { method: 'POST' });
    assert(shutdown.ok, 'normal app shutdown endpoint is available');
    const result = await shutdown.json();
    assert.equal(result.stopped, true, 'normal app shutdown drains all owned work');
    assert.equal(result.pendingTasks, 0);
    await new Promise(resolve => {
      const timer = setTimeout(() => { owned.kill('SIGKILL'); resolve(); }, 15_000);
      owned.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    assert.equal(owned.exitCode, 0, 'production service exits gracefully');
  }
  async function request(url, body, method = 'POST') {
    const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const value = await response.json();
    assert(response.ok, `${url}: ${response.status}: ${JSON.stringify(value)}`);
    return value;
  }
  async function prepareMixed({ productCode = 'PREVIEW05', scriptRows = [[1, '本地验收', 2, 6, 'VO1 G1', '坐得稳。\n轻松擦洗。']], copyCounts = [1], analyzeMaterials = true, audioMode = 'mixed', aiScripts = false,
    packagingMode = 'none', packagingTemplateIds = [], lutId = null, bgm = { mode: 'none', trackIds: [] }, platform = null } = {}) {
    const callsBefore = calls.length;
    const { project } = await request('/api/live-mixcut/projects', { storeCode: 'K店', productCode, editorName: '技术验收' });
    const base = `/api/live-mixcut/batches/${project.batchId}`;
    const q = `?projectId=${project.id}`;
    const provider = await request('/api/providers/script', { name: '本地制作验收', type: 'openai-compatible', apiStyle: 'openai-compatible',
      baseUrl: fixtureOrigin, apiKey: 'fixture-only', model: 'fixture-model', maxTokens: 16384, supportsVision: true, enabled: true, executionScope: 'external' });
    await request('/api/providers/tts/vapi-qwen3-tts', { baseUrl: fixtureOrigin, apiKey: 'fixture-only', enabled: true, costPerThousandCharacters: 0 }, 'PUT');
    await request('/api/providers/asr', { baseUrl: `${fixtureOrigin}/asr`, apiKey: 'fixture-only', resourceId: 'volc.seedasr.auc', model: 'bigmodel', enabled: true }, 'PUT');
    const vo = path.join(inputsDir, 'VO1_口播_真人_“坐得稳。”_.mp4');
    const still = path.join(inputsDir, 'G1_展示.mp4');
    mediaCommand(['-f', 'lavfi', '-i', 'color=green:s=360x480:r=24:d=4', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=4:sample_rate=48000',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', vo]);
    mediaCommand(['-f', 'lavfi', '-i', 'testsrc2=s=360x480:r=24:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', still]);
    const form = new FormData();
    for (const file of [vo, still]) form.append('files', new Blob([fs.readFileSync(file)], { type: 'video/mp4' }), path.basename(file));
    const upload = await fetch(`${origin}/api/live-mixcut/assets/import?projectId=${project.id}&formulaBatchId=${project.batchId}`, { method: 'POST', body: form });
    const receipt = await upload.json();
    assert(upload.ok && receipt.assetIds.length === 2 && !receipt.errors.length, JSON.stringify(receipt));
    assert.equal(calls.length, callsBefore, 'configuring and importing do not call models');
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('脚本').addRows([
      ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
      ...scriptRows,
    ]);
    const bookBytes = Buffer.from(await workbook.xlsx.writeBuffer());
    fs.writeFileSync(path.join(inputsDir, '混合声音脚本.xlsx'), bookBytes);
    let inputs = await request(`${base}/formula/imports${q}`);
    const imported = await fetch(`${origin}${base}/formula/imports${q}&kind=scripts&revision=${inputs.revision}&filename=${encodeURIComponent(aiScripts ? 'AI脚本-fixture.xlsx' : 'fixture.xlsx')}`, {
      method: 'POST', headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, body: bookBytes,
    });
    let draft = await imported.json();
    assert.equal(imported.status, 201, JSON.stringify(draft));
    assert.equal(calls.length, callsBefore, 'spreadsheet upload does not call AI');
    draft = await request(`${base}/formula/imports${q}`, { action: 'ai', sessionId: draft.id, expectedRevision: inputs.revision,
      expectedDraftRevision: draft.draftRevision, providerId: provider.id }, 'PATCH');
    assert.equal(draft.extraction.state, 'completed');
    options.beforeConfirmScripts?.({ project, draft });
    await request(`${base}/formula/imports${q}`, { sessionId: draft.id, expectedRevision: inputs.revision,
      expectedDraftRevision: draft.draftRevision, excludedKeys: [] }, 'PUT');
    let notes = await request(`${base}/formula/material-notes${q}`);
    if (analyzeMaterials) {
    notes = await request(`${base}/formula/material-notes${q}`, { expectedRevision: notes.revision, visionProviderId: provider.id });
    assert.equal(notes.run.state, controls.failAsr ? 'failed' : 'completed', JSON.stringify(notes.run));
    if (controls.failAsr) assert(notes.run.progress.speech.failed > 0, JSON.stringify(notes.run.progress));
    // ADR-0009：非口播且没有现场口令的素材走画面判断，首尾各向内保留一秒；
    // 6 秒夹具因此是 1.000–5.000 秒，不再是旧契约的「没有可用片段」。
    const g1Notes = notes.items.find(item => item.logicalCode === 'G1');
    assert.equal(g1Notes.automaticBoundary?.status, 'automatic', JSON.stringify(g1Notes.automaticBoundary));
    assert.deepEqual([g1Notes.analysis.usableInUs, g1Notes.analysis.usableOutUs], [1_000_000, 5_000_000],
      JSON.stringify(g1Notes.analysis));
    assert(notes.items.find(item => item.logicalCode === 'VO1').analysis, 'VO also gets visual observation for usage classification');
    }
    const settings = await request(`${base}/formula/settings${q}`);
    inputs = await request(`${base}/formula/imports${q}`);
    const key = inputs.scripts.rows[0].key;
    const saved = await request(`${base}/formula/settings${q}`, { expectedInputRevision: settings.inputRevision,
      expectedSettingsRevision: settings.saved?.revision ?? 0, scriptsSessionId: settings.scriptsSessionId,
      settings: { selections: inputs.scripts.rows.map((row, index) => ({ key: row.key, copies: copyCounts[index] ?? 1 })), bgm,
        ...(platform ? { platform } : {}),
        production: { outputPreset: '3x4', audio: { mode: audioMode, tts: { providerId: 'vapi-qwen3-tts', voice: 'Cherry', speed: 1 } },
          ...(lutId ? { lutId } : {}),
          packaging: { mode: packagingMode, templateIds: packagingTemplateIds }, cover: { mode: 'default', presetIds: [] } },
        timing: { mode: 'reference', scope: 'total', overrideDurationSec: null, speechMarginMs: 120 } } }, 'PUT');
    return { project, provider, base, q, key, settings: saved, assets: receipt.receipts,
      taskUrl: `${origin}/live-mixcut/${project.id}`, inputFiles: [vo, still] };
  }
  async function close({ keep = process.env.LIVE_MIXCUT_KEEP_ACCEPTANCE_DATA === '1' } = {}) {
    controls.release?.();
    await stop();
    await new Promise(resolve => { fixture.closeAllConnections(); fixture.close(resolve); });
    fs.writeFileSync(path.join(evidence, 'server.log'), logs);
    if (!keep) fs.rmSync(root, { recursive: true, force: true });
  }
  return { root, buildRoot, evidence, cert, inputsDir, get origin() { return origin; }, fixtureOrigin, calls, errors, controls, start, stop, request, prepareMixed, close,
    get logs() { return logs; }, get serverProcess() { return server; } };
}

export async function poll(check, description, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let latest;
  while (Date.now() < deadline) {
    latest = await check();
    if (latest) return latest;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out: ${description}; last=${JSON.stringify(latest)}`);
}
