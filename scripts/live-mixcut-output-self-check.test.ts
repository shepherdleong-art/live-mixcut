import assert from 'node:assert/strict';
import {
  checkOutputSelfCheck, describeOutputSelfCheckLocation, type OutputSelfCheckInput,
} from '../lib/live-mixcut/output-self-check.ts';
import { buildOutputSelfCheckInput, createOutputSelfCheckFactsCache } from '../lib/live-mixcut/output-self-check-facts.ts';
import Database from 'better-sqlite3';

function words(text: string, startUs: number, endUs: number) {
  const chars = [...text];
  const step = Math.max(1, Math.floor((endUs - startUs) / Math.max(1, chars.length)));
  return chars.map((char, index) => ({
    text: char,
    startUs: startUs + index * step,
    endUs: index === chars.length - 1 ? endUs : startUs + (index + 1) * step,
  }));
}

function input(options: { text: string; plannedLine?: string | null; firstCue: string; lastCue: string }): OutputSelfCheckInput {
  const speechWords = words(options.text, 0, 4_000_000);
  return {
    bodyDurationUs: 4_000_000,
    clips: [{ clipId: 'clip:0', assetId: 'asset:vo', contentFingerprint: 'sha256:vo',
      sourceStartUs: 0, sourceEndUs: 4_000_000, timelineStartUs: 0, timelineEndUs: 4_000_000 }],
    sounds: [{ id: 'source:0', mediaId: 'source:0', kind: 'source', linkedVideoClipId: 'clip:0',
      sourceInUs: 0, sourceOutUs: 4_000_000, timelineStartUs: 0, timelineEndUs: 4_000_000 }],
    subtitleCues: [
      { id: 'cue:first', sourceSegmentId: 'source:0', text: options.firstCue, startUs: 0, endUs: 1_000_000 },
      { id: 'cue:last', sourceSegmentId: 'source:0', text: options.lastCue, startUs: 3_000_000, endUs: 4_000_000 },
    ],
    sourceSpeech: {
      'source:0': { text: options.text, words: speechWords, plannedLine: options.plannedLine ?? null },
    },
  };
}

function timingInput(options: {
  bodyDurationUs?: number;
  sounds: Array<{ id: string; startUs: number; endUs: number; kind?: 'source' | 'narration'; speech?: { text: string; words?: Array<{ text: string; startUs: number; endUs: number }> } }>;
  cues?: OutputSelfCheckInput['subtitleCues'];
  music?: OutputSelfCheckInput['music'];
}): OutputSelfCheckInput {
  return {
    bodyDurationUs: options.bodyDurationUs ?? 5_000_000,
    clips: [],
    sounds: options.sounds.map(sound => ({
      id: sound.id, mediaId: sound.id, kind: sound.kind ?? 'narration',
      sourceInUs: 0, sourceOutUs: sound.endUs - sound.startUs,
      timelineStartUs: sound.startUs, timelineEndUs: sound.endUs,
      status: 'measured' as const, autoGainDb: 0,
    })),
    subtitleCues: options.cues ?? [],
    ...(options.music ? { music: options.music } : {}),
    sourceSpeech: Object.fromEntries(options.sounds.flatMap(sound => sound.speech
      ? [[sound.id, { text: sound.speech.text, words: sound.speech.words ?? words(sound.speech.text, 0, sound.endUs - sound.startUs) }]]
      : [])),
  };
}

function findingsOfTone(result: ReturnType<typeof checkOutputSelfCheck>, code: string) {
  return result.filter(finding => finding.code === code);
}

// 成片实际用到的原声里还有「321 开始」：当前清洗规矩应剪，标红。
{
  const findings = checkOutputSelfCheck(input({
    text: '321开始买沙发踩过坑的先别划走',
    firstCue: '321开始',
    lastCue: '买沙发踩过坑的先别划走',
  }));
  const red = findings.filter(finding => finding.tone === 'red');
  assert.equal(red.length, 1, '残留口令只报一条清楚的红项');
  assert.equal(red[0].code, 'source_clapper');
  assert.equal(red[0].soundId, 'source:0');
  assert.equal(red[0].bodyTimeUs, 0);
  assert.match(red[0].message, /倒数|口令/);
}

// 正常台词「好看」不是口令，不能误标红。
{
  const findings = checkOutputSelfCheck(input({
    text: '买沙发踩过坑的先别划走好看',
    firstCue: '买沙发踩过坑的先别划走',
    lastCue: '好看',
  }));
  assert.equal(findings.filter(finding => finding.tone === 'red').length, 0);
}

// 口播台词本身以「三二一」开头时属于正常台词，清洗保护同样要生效。
{
  const findings = checkOutputSelfCheck(input({
    text: '三二一开始就是我最想说的那句话',
    plannedLine: '三二一开始就是我最想说的那句话',
    firstCue: '三二一开始就是我最想说的那句话',
    lastCue: '三二一开始就是我最想说的那句话',
  }));
  assert.equal(findings.filter(finding => finding.tone === 'red').length, 0);
}

// 把带口令的原声区间剪掉、首条字幕也换掉后，红项立即消失。
{
  const fixed = input({
    text: '321开始买沙发踩过坑的先别划走',
    firstCue: '买沙发踩过坑的先别划走',
    lastCue: '买沙发踩过坑的先别划走',
  });
  fixed.sounds = [{ ...fixed.sounds[0], sourceInUs: 2_000_000 }];
  fixed.subtitleCues = [{ ...fixed.subtitleCues[0], text: '买沙发踩过坑的先别划走' }, fixed.subtitleCues[1]];
  assert.equal(checkOutputSelfCheck(fixed).filter(finding => finding.tone === 'red').length, 0);
}

// 原声区间已经干净，但首条或末条字幕仍以口令开头/结尾时，也要标红并定位到字幕。
{
  const headCue = input({ text: '买沙发踩过坑的先别划走', firstCue: '321开始', lastCue: '先别划走' });
  const headFinding = checkOutputSelfCheck(headCue).find(finding => finding.tone === 'red')!;
  assert.equal(headFinding.code, 'source_clapper');
  assert.equal(headFinding.cueId, 'cue:first');
  assert.equal(headFinding.bodyTimeUs, 0);

  const tailCue = input({ text: '买沙发踩过坑的先别划走', firstCue: '买沙发踩过坑', lastCue: 'OK' });
  const tailFinding = checkOutputSelfCheck(tailCue).find(finding => finding.tone === 'red')!;
  assert.equal(tailFinding.cueId, 'cue:last');
  assert.equal(tailFinding.bodyTimeUs, 4_000_000);
}

// 同一批次的冻结识别事实按选片修订缓存：数据库后来变了，原缓存这轮仍只按第一次解析结果算。
{
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE live_mixcut_formula_voice_stages (
      id TEXT PRIMARY KEY, selectionStageId TEXT, judgmentStageId TEXT, revision INTEGER, inputJson TEXT, createdAt TEXT);
    CREATE TABLE live_mixcut_formula_speech_stages (
      id TEXT PRIMARY KEY, selectionStageId TEXT, assetId TEXT, contentFingerprint TEXT, revision INTEGER, inputJson TEXT, createdAt TEXT);
    CREATE TABLE live_mixcut_formula_speech_results (stageId TEXT PRIMARY KEY, resultJson TEXT, createdAt TEXT);
    CREATE TABLE final_edit_bgm_tracks (id TEXT PRIMARY KEY, loudnessJson TEXT);`);
  db.prepare('INSERT INTO final_edit_bgm_tracks VALUES (?,?)').run('music:measured', JSON.stringify({
    measuredLufs: -13, autoGainDb: -3, autoGainLimited: false, status: 'measured',
    measuredAt: new Date().toISOString(),
  }));
  db.prepare('INSERT INTO live_mixcut_formula_voice_stages VALUES (?,?,?,?,?,?)')
    .run('voice', 'selection', 'judgment', 1, JSON.stringify({ materials: [] }), new Date().toISOString());
  db.prepare('INSERT INTO live_mixcut_formula_speech_stages VALUES (?,?,?,?,?,?,?)')
    .run('speech-1', 'selection', 'asset', 'sha256:asset', 1, '{}', new Date().toISOString());
  db.prepare('INSERT INTO live_mixcut_formula_speech_results VALUES (?,?,?)').run('speech-1', JSON.stringify({
    status: 'transcribed', text: '321开始买沙发', words: words('321开始买沙发', 0, 2_000_000),
  }), new Date().toISOString());
  const arrangement = {
    formula: { selectionStageId: 'selection', audioSources: [{ mediaId: 'source:0', kind: 'source', assetId: 'asset' }] },
    clips: [], audioPlan: { bodyDurationUs: 2_000_000, clips: [{ id: 'source:0', mediaId: 'source:0', kind: 'source',
      sourceInUs: 0, sourceOutUs: 2_000_000, timelineStartUs: 0, timelineEndUs: 2_000_000 }] }, subtitle: { cues: [] },
    music: { trackId: 'music:fixture', loudnessStatus: 'unmeasured' },
  };
  const cache = createOutputSelfCheckFactsCache(db);
  assert.equal(checkOutputSelfCheck(buildOutputSelfCheckInput(cache, arrangement)!).filter(finding => finding.tone === 'red').length, 1);
  assert.equal(checkOutputSelfCheck(buildOutputSelfCheckInput(cache, arrangement)!)
    .filter(finding => finding.code === 'unleveled_music').length, 1, 'arrangement 里的坏配乐事实进入自检');
  const measuredMusicArrangement = { ...arrangement, music: { trackId: 'music:measured' } };
  assert.equal(checkOutputSelfCheck(buildOutputSelfCheckInput(cache, measuredMusicArrangement)!)
    .filter(finding => finding.code === 'unleveled_music').length, 0,
  '旧 arrangement 没带响度字段时，从曲库读取已经测好的响度，不能误报');
  db.prepare('INSERT INTO live_mixcut_formula_speech_stages VALUES (?,?,?,?,?,?,?)')
    .run('speech-2', 'selection', 'asset', 'sha256:asset', 2, '{}', new Date().toISOString());
  db.prepare('INSERT INTO live_mixcut_formula_speech_results VALUES (?,?,?)').run('speech-2', JSON.stringify({
    status: 'transcribed', text: '买沙发', words: words('买沙发', 0, 2_000_000),
  }), new Date().toISOString());
  assert.equal(checkOutputSelfCheck(buildOutputSelfCheckInput(cache, arrangement)!).filter(finding => finding.tone === 'red').length,
    1, '同一轮复用第一次解析结果');
  assert.equal(checkOutputSelfCheck(buildOutputSelfCheckInput(createOutputSelfCheckFactsCache(db), arrangement)!)
    .filter(finding => finding.tone === 'red').length, 0, '新一批次重新读取最新冻结事实');
  db.close();
}

// 黄色：正片开头超过 0.5 秒没人说话；恰好 0.5 秒不报。
{
  const delayed = timingInput({ sounds: [{ id: 'narration:0', startUs: 700_000, endUs: 3_000_000 }] });
  const finding = findingsOfTone(checkOutputSelfCheck(delayed), 'opening_silence');
  assert.equal(finding.length, 1);
  assert.equal(finding[0].tone, 'yellow');
  assert.equal(finding[0].bodyTimeUs, 0);
  assert.match(finding[0].message, /0\.70 秒/);

  const boundary = timingInput({ sounds: [{ id: 'narration:0', startUs: 500_000, endUs: 3_000_000 }] });
  assert.equal(findingsOfTone(checkOutputSelfCheck(boundary), 'opening_silence').length, 0);
}

// 黄色：相邻两段声音之间超过 1 秒才报；一句话内部的字间停顿不算空档。
{
  const gapped = timingInput({
    bodyDurationUs: 5_000_000,
    sounds: [
      { id: 'narration:0', startUs: 0, endUs: 1_500_000 },
      { id: 'narration:1', startUs: 2_700_000, endUs: 4_000_000 },
    ],
  });
  const finding = findingsOfTone(checkOutputSelfCheck(gapped), 'middle_silence');
  assert.equal(finding.length, 1);
  assert.equal(finding[0].bodyTimeUs, 1_500_000);
  assert.match(finding[0].message, /1\.20 秒/);

  const boundary = timingInput({
    sounds: [
      { id: 'narration:0', startUs: 0, endUs: 1_500_000 },
      { id: 'narration:1', startUs: 2_500_000, endUs: 4_000_000 },
    ],
  });
  assert.equal(findingsOfTone(checkOutputSelfCheck(boundary), 'middle_silence').length, 0);

  const innerPause = timingInput({
    sounds: [{
      id: 'narration:0', startUs: 0, endUs: 4_000_000,
      speech: { text: '买沙发坐得稳', words: [
        { text: '买', startUs: 0, endUs: 500_000 },
        { text: '沙发', startUs: 3_000_000, endUs: 3_500_000 },
      ] },
    }],
  });
  assert.equal(findingsOfTone(checkOutputSelfCheck(innerPause), 'middle_silence').length, 0);
}

// 黄色：片尾超过 1.5 秒没人说话；恰好 1.5 秒不报。
{
  const dragged = timingInput({
    bodyDurationUs: 5_000_000,
    sounds: [{ id: 'narration:0', startUs: 0, endUs: 3_200_000 }],
  });
  const finding = findingsOfTone(checkOutputSelfCheck(dragged), 'tail_silence');
  assert.equal(finding.length, 1);
  assert.equal(finding[0].bodyTimeUs, 3_200_000);
  assert.match(finding[0].message, /1\.80 秒/);

  const boundary = timingInput({
    bodyDurationUs: 5_000_000,
    sounds: [{ id: 'narration:0', startUs: 0, endUs: 3_500_000 }],
  });
  assert.equal(findingsOfTone(checkOutputSelfCheck(boundary), 'tail_silence').length, 0);
}

// 黄色：清洗后原声开头或结尾只剩不超过两个字；差一个字也要报，正常长句不报。
{
  const speech = {
    text: '买沙发。好看。', words: words('买沙发好看', 0, 2_000_000),
  };
  const shortTail = timingInput({ sounds: [{
    id: 'source:short', startUs: 0, endUs: 2_000_000, kind: 'source', speech,
  }] });
  const finding = findingsOfTone(checkOutputSelfCheck(shortTail), 'short_edge_sentence');
  assert.equal(finding.length, 1);
  assert.equal(finding[0].tone, 'yellow');
  assert.match(finding[0].message, /好看/);

  const normal = timingInput({ sounds: [{
    id: 'source:normal', startUs: 0, endUs: 2_000_000, kind: 'source',
    speech: { text: '买沙发。坐得稳。', words: words('买沙发坐得稳', 0, 2_000_000) },
  }] });
  assert.equal(findingsOfTone(checkOutputSelfCheck(normal), 'short_edge_sentence').length, 0);
}

// 黄色短句按成片当前实际取用区间算：整段识别里还有「好看」，但成片已经剪掉时不报。
{
  const speech = { text: '买沙发。好看。', words: words('买沙发好看', 0, 2_000_000) };
  const current = timingInput({ sounds: [{
    id: 'source:trimmed', startUs: 0, endUs: 1_200_000, kind: 'source', speech,
  }] });
  current.sounds[0] = { ...current.sounds[0], sourceInUs: 0, sourceOutUs: 1_200_000 };
  assert.equal(findingsOfTone(checkOutputSelfCheck(current), 'short_edge_sentence').length, 0,
    '剪掉结尾短句后，自检必须按当前取用区间消失');
}

// 黄色：配乐测不出响度时仍可用，但必须提示没调平；测得出的配乐不报。
{
  const unmeasured = timingInput({
    sounds: [{ id: 'narration:0', startUs: 0, endUs: 2_000_000 }],
    music: { trackId: 'music:broken', loudnessStatus: 'unmeasured' },
  });
  const finding = findingsOfTone(checkOutputSelfCheck(unmeasured), 'unleveled_music');
  assert.equal(finding.length, 1);
  assert.equal(finding[0].tone, 'yellow');
  assert.equal(finding[0].location.kind, 'music');

  const tooShort = timingInput({
    sounds: [{ id: 'narration:0', startUs: 0, endUs: 2_000_000 }],
    music: { trackId: 'music:short', loudnessStatus: 'too_short' },
  });
  assert.equal(findingsOfTone(checkOutputSelfCheck(tooShort), 'unleveled_music').length, 1);

  const measured = timingInput({
    sounds: [{ id: 'narration:0', startUs: 0, endUs: 2_000_000 }],
    music: { trackId: 'music:good', loudnessStatus: 'measured' },
  });
  assert.equal(findingsOfTone(checkOutputSelfCheck(measured), 'unleveled_music').length, 0);
}

// 自检提示带可读位置：镜头序号、字幕序号与字幕文字。
{
  const withClip = timingInput({
    sounds: [{ id: 'narration:0', startUs: 0, endUs: 2_000_000 }],
  });
  withClip.clips = [{ clipId: 'clip:2', assetId: 'asset:2', contentFingerprint: 'sha256:2',
    sourceStartUs: 0, sourceEndUs: 1_000_000, timelineStartUs: 0, timelineEndUs: 1_000_000,
    action: { startUs: 500_000, doneUs: null, endUs: 1_000_000, seen: true, stepUs: 100_000 } }];
  const actionFinding = checkOutputSelfCheck(withClip).find(item => item.code === 'action_prep')!;
  assert.deepEqual(actionFinding.location, { kind: 'clip', clipId: 'clip:2', clipNumber: 1 });
  assert.equal(describeOutputSelfCheckLocation(actionFinding.location), '镜头 1');

  const withCue = timingInput({
    sounds: [{ id: 'narration:0', startUs: 0, endUs: 2_000_000 }],
    cues: [{ id: 'cue:2', sourceSegmentId: 'narration:0', text: '好', startUs: 500_000, endUs: 800_000 }],
  });
  const cueFinding = checkOutputSelfCheck(withCue).find(item => item.code === 'single_char_subtitle')!;
  assert.deepEqual(cueFinding.location, { kind: 'cue', cueId: 'cue:2', cueNumber: 1, text: '好' });
  assert.equal(describeOutputSelfCheckLocation(cueFinding.location), '字幕 1「好」');
}

// 黄色：镜头取到准备动作，或没演到动作做完；每个素材自己的抽帧间隔以内不报。
{
  const action = { startUs: 1_000_000, doneUs: 3_000_000, endUs: 4_000_000, seen: true, stepUs: 250_000 };
  const base = timingInput({ sounds: [{ id: 'narration:0', startUs: 0, endUs: 2_000_000 }] });
  base.clips = [{ clipId: 'clip:action', assetId: 'asset:action', contentFingerprint: 'sha256:action',
    sourceStartUs: 0, sourceEndUs: 4_000_000, timelineStartUs: 0, timelineEndUs: 2_000_000, action }];
  assert.equal(findingsOfTone(checkOutputSelfCheck(base), 'action_prep').length, 1);

  const withinOneFrame = structuredClone(base);
  withinOneFrame.clips[0] = { ...withinOneFrame.clips[0], sourceStartUs: 750_000 };
  assert.equal(findingsOfTone(checkOutputSelfCheck(withinOneFrame), 'action_prep').length, 0);

  const cutDone = structuredClone(base);
  cutDone.clips[0] = { ...cutDone.clips[0], sourceStartUs: 1_000_000, sourceEndUs: 2_500_000 };
  assert.equal(findingsOfTone(checkOutputSelfCheck(cutDone), 'action_incomplete').length, 1);

  const doneWithinOneFrame = structuredClone(cutDone);
  doneWithinOneFrame.clips[0] = { ...doneWithinOneFrame.clips[0], sourceEndUs: 2_750_000 };
  assert.equal(findingsOfTone(checkOutputSelfCheck(doneWithinOneFrame), 'action_incomplete').length, 0);

  const unseen = structuredClone(base);
  unseen.clips[0] = { ...unseen.clips[0], action: { ...action, seen: false } };
  assert.equal(findingsOfTone(checkOutputSelfCheck(unseen), 'action_prep').length, 0);
  assert.equal(findingsOfTone(checkOutputSelfCheck(unseen), 'action_incomplete').length, 0);
}

// 黄色：只有一个字的字幕；两个字的正常短句不报。
{
  const result = timingInput({
    sounds: [{ id: 'narration:0', startUs: 0, endUs: 3_000_000 }],
    cues: [{ id: 'cue:one', sourceSegmentId: 'narration:0', text: '好。', startUs: 1_000_000, endUs: 1_300_000 }],
  });
  const finding = findingsOfTone(checkOutputSelfCheck(result), 'single_char_subtitle');
  assert.equal(finding.length, 1);
  assert.equal(finding[0].cueId, 'cue:one');
  assert.equal(finding[0].bodyTimeUs, 1_000_000);

  const twoChars = structuredClone(result);
  twoChars.subtitleCues[0] = { ...twoChars.subtitleCues[0], text: '好看' };
  assert.equal(findingsOfTone(checkOutputSelfCheck(twoChars), 'single_char_subtitle').length, 0);
}

// 黄色：自动音量到 ±20 dB 上限、或响度无法测量；短片段按规矩不调，不报。
{
  const inputWithLevels = timingInput({
    sounds: [
      { id: 'narration:limited', startUs: 0, endUs: 2_000_000 },
      { id: 'narration:unmeasured', startUs: 2_000_000, endUs: 4_000_000 },
      { id: 'narration:short', startUs: 4_000_000, endUs: 5_000_000 },
    ],
  });
  inputWithLevels.sounds[0] = { ...inputWithLevels.sounds[0], autoGainDb: -20, autoGainLimited: true, status: 'measured' };
  inputWithLevels.sounds[1] = { ...inputWithLevels.sounds[1], autoGainDb: 0, autoGainLimited: false, status: 'unmeasured' };
  inputWithLevels.sounds[2] = { ...inputWithLevels.sounds[2], autoGainDb: 0, autoGainLimited: false, status: 'too_short' };
  const findings = findingsOfTone(checkOutputSelfCheck(inputWithLevels), 'unleveled_audio');
  assert.equal(findings.length, 2);
  assert.deepEqual(findings.map(finding => finding.soundId), ['narration:limited', 'narration:unmeasured']);
}

console.log('live-mixcut output self-check tests passed');
