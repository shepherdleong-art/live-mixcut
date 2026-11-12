import assert from 'node:assert/strict';
import { checkOutputSelfCheck, type OutputSelfCheckInput } from '../lib/live-mixcut/output-self-check.ts';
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
    CREATE TABLE live_mixcut_formula_speech_results (stageId TEXT PRIMARY KEY, resultJson TEXT, createdAt TEXT);`);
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
  };
  const cache = createOutputSelfCheckFactsCache(db);
  assert.equal(checkOutputSelfCheck(buildOutputSelfCheckInput(cache, arrangement)!).filter(finding => finding.tone === 'red').length, 1);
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

console.log('live-mixcut output self-check tests passed');
