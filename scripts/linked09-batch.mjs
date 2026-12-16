// Run each mode in a fresh process so the workbench cannot reuse analysis.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { sampleById, samplePath } from '../experiments/offline-benchmark/lib/samples.mjs';

const [mode, verification] = process.argv.slice(2);
assert.ok(['ready','stream','retry'].includes(mode) && verification);
const root = fs.mkdtempSync(path.resolve('.app09-'));
process.env.TEMP = process.env.TMP = process.env.LIVE_MIXCUT_DATA_ROOT = process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'offline';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://offline.invalid/transcribe';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
const db = new Database(path.join(root,'test.db'));
assert.equal(fs.realpathSync(db.pragma('database_list')[0].file), fs.realpathSync(path.join(root,'test.db')));
const replay = (kind,id) => JSON.parse(fs.readFileSync(path.join(verification,'01-offline-benchmark/raw',kind,id+'.json'),'utf8'));
const seen = [];
globalThis.fetch = async (url,init) => {
  assert.equal(String(url),process.env.CREATIVE_STUDIO_VOLC_ASR_URL);
  const wav = Buffer.from(JSON.parse(init.body).audio.data,'base64');
  assert.equal(wav.toString('ascii',0,4),'RIFF');
  const seconds = (wav.length-44)/32000;
  const id = seconds>7.2 ? 'P07' : 'V01';
  const {words,text,audioDurationUs} = replay('online',id);
  assert.ok(Math.abs(audioDurationUs/1e6-seconds)<.08);
  seen.push(id);
  await delay(25);
  return Response.json({result:{text,utterances:[{text,words:words.map(w=>({
    text:w.text,start_time:w.startUs/1000,end_time:w.endUs/1000
  }))}]}},{headers:{'X-Api-Status-Code':'20000000'}});
};
const { closeDb } = await import('../lib/db.ts');
const queue = await import('../lib/live-mixcut/preview-proxy/queue.ts');
try {
  const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes, organizeFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
  const store = await import('../lib/live-mixcut/preview-proxy/store.ts');
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL); INSERT INTO projects VALUES ('p','验收')");
  const options = {db,...schemaUpgradeRuntimePaths(root)};
  assert.ok((await checkBatchProductionReadiness(options)).available);
  seedLiveMixcutProjects(options,['p']);
  const batch = createBatchProduction(db,'p','09',undefined,{planningMode:'formula'});
  const ids = new Map();
  for (const id of ['P07','V01']) {
    const assetId = await registerManagedCopy(db,'p',{sourcePath:samplePath(sampleById(id))});
    ids.set(assetId,id);
    registerFormulaAssetBinding(db,'p',batch,{assetId,sourcePath:id==='V01'?'VO1_口播.mp4':'P7_木样.mp4'});
  }
  store.setBatchPreviewMode(db,'p',batch,'enabled');
  if (mode==='ready') {
    queue.enqueueBatchPreviewProxies(db,'p',batch);
    queue.kickPreviewProxyQueue(db);
    await queue.waitForPreviewProxyQueue(db);
  }
  const start = performance.now();
  const elapsed = () => Math.round(performance.now()-start);
  const calls = [];
  let fail = mode==='retry';
  const analyze = () => organizeFormulaMaterialNotes(db,'p',batch,
    {expectedRevision:readFormulaMaterialNotes(db,'p',batch).revision},
    {id:'local',model:'replay',name:'受控回放',async analyze({filePath,assetId}) {
      const id = ids.get(assetId);
      const row = store.getPreviewProxyRow(db,'p',assetId);
      assert.equal(filePath,row.proxyPath);
      assert.ok(filePath.startsWith(root+path.sep));
      const begin = elapsed();
      await runFfmpeg(['-i',filePath,'-vf','fps=4,scale=160:-2','-f','null','-']);
      const frames = elapsed()-begin;
      await delay(25);
      calls.push({id,begin,frames,returned:elapsed()});
      if (id==='P07' && fail) throw Error('503 offline fixture');
      const {summary,durationUs,action} = replay('ai-boundary',id);
      return {method,durationUs,summary,
        action:{description:action,kind:'continuous',seen:true,startUs:2000000,endUs:4000000,
          doneUs:null,prepUs:null,reason:'固定时间标记，仅测坐标传递',stepUs:250000},sellingPoints:[],semanticTags:[],qualityIssues:[],coverFrameTimesUs:[],
        usableRanges:[{startUs:0,endUs:durationUs,qualityScore:1}],
        scenes:[{startUs:0,endUs:durationUs,description:summary,labels:[],qualityScore:1}],
        folders:id==='V01'?['speech_opening']:[]};
    }});
  let notes = await analyze();
  if (fail) {
    assert.equal(notes.run.state,'failed');
    assert.equal(notes.run.errors.length,1);
    assert.equal(calls.filter(x=>x.id==='P07').length,2);
    fail=false;
    const resume = elapsed();
    notes = await analyze();
    console.log('resume ms',elapsed()-resume);
    assert.equal(calls.at(-1).id,'P07');
  }
  console.log(JSON.stringify({mode,ms:elapsed(),calls,seen,errors:notes.run.errors,
    items:notes.items.map(x=>[x.folders,x.speech?.status,x.speech?.inUs,x.speech?.outUs,x.automaticBoundary?.startUs,x.automaticBoundary?.endUs])}));
  assert.deepEqual(notes.run.errors,[]);
  assert.deepEqual(seen.sort(),['P07','V01']);
  assert.equal(calls.length,mode==='retry'?4:2);
  assert.equal(calls.filter(c=>c.id==='V01').length,1);
  const { listFormulaMaterialAnalyses } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const results = listFormulaMaterialAnalyses(db,'p');
  assert.equal(results.size,2);
  for (const {analysis} of results.values()) {
    assert.equal(analysis.action.startUs,2000000);
    assert.equal(analysis.action.endUs,4000000);
    assert.ok(['P07','V01'].some(id=>replay('ai-boundary',id).summary===analysis.summary));
  }
  const voice = notes.items.find(x=>x.voiceOver);
  const command = notes.items.find(x=>!x.voiceOver).automaticBoundary;
  assert.deepEqual([command.startUs,command.endUs],[1850000,7060000]);
  assert.deepEqual(voice.folders,['speech_opening']);
  assert.ok(voice.automaticBoundary.startUs<=1210000 && voice.automaticBoundary.endUs>=5290000);
  assert.ok(voice.automaticBoundary.endUs<=6720000 && voice.automaticBoundary.startUs>=0);
  assert.ok(voice.speech.inUs<=1210000 && voice.speech.outUs>=5290000);
} finally {
  await queue.waitForPreviewProxyQueue(db);
  closeDb();
  db.close();
  fs.rmSync(root,{recursive:true,force:true});
}
