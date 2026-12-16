import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { register } from 'node:module';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { sampleById, samplePath } from '../experiments/offline-benchmark/lib/samples.mjs';

const [mode, only, task] = process.argv.slice(2);
assert.ok(['--check','--live'].includes(mode) && (!only || ['P07','V01'].includes(only)));
assert.ok(!task || ['vision','asr','proxy-asr','proxy-vision','original-vision'].includes(task));
const root = fs.mkdtempSync(path.resolve('.live09-'));
const provider = process.env.LINKED09_MODEL ?? 'deepseek';
const expected = {gpt:'GPT-5-6-Luna-Standard',deepseek:'DeepSeek-V4-1-Flash-OpenAi'};
assert.ok(Object.hasOwn(expected,provider));
const source = 'I:/LiveMixcutData';
process.env.TEMP = process.env.TMP = process.env.LIVE_MIXCUT_DATA_ROOT =
  process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_APPLICATION_ROOT = source;
register('./typescript-extension-loader.mjs', import.meta.url);
const print = value => process.stdout.write(JSON.stringify(value)+'\n');
console.log = console.info = console.warn = console.error = () => {};
let closeDb, stage = 'configuration';
try {
  const env = parseEnv(fs.readFileSync(path.join(source,'.env.local'),'utf8'));
  for (const key of Object.keys(env)) if (key.startsWith('CREATIVE_STUDIO_COS_')) process.env[key] = env[key];
  const stack = 'storage/run/stack.json';
  fs.mkdirSync(path.dirname(path.join(root,stack)),{recursive:true});
  fs.copyFileSync(path.join(source,stack),path.join(root,stack));
  const core = await import('../lib/db.ts');
  closeDb = core.closeDb;
  const db = core.getDb();
  assert.equal(fs.realpathSync(db.pragma('database_list')[0].file),fs.realpathSync(path.join(root,'data/workbench.db')));
  const { asrEnvFromDatabase } = await import('../lib/live-mixcut/asr-provider.ts');
  const { createVolcFlashAsrAdapter } = await import('../lib/media-core/adapters/volc-asr.ts');
  const prod = new Database(path.join(source,'data/workbench.db'),{readonly:true});
  const asr = createVolcFlashAsrAdapter(asrEnvFromDatabase(prod,env));
  const row = prod.prepare("SELECT * FROM script_providers WHERE id=? AND enabled=1 AND supportsVision=1").get(provider);
  prod.close();
  assert.ok(asr.configured && row.model===expected[provider] && row.apiKey);
  // Use the running company stack's loopback port, just like its health check.
  const url = new URL(row.baseUrl);
  const {proxyPort} = JSON.parse(fs.readFileSync(path.join(root,stack),'utf8'));
  assert.ok(url.hostname==='127.0.0.1' && Number.isInteger(proxyPort) && proxyPort>0 && proxyPort<=65535);
  url.port = String(proxyPort);
  row.baseUrl = url.href.replace(/\/$/,'');
  // Keep provider credentials in memory, never copy the user's task database.
  db.pragma('temp_store = MEMORY');
  db.exec('CREATE TEMP TABLE script_providers AS SELECT * FROM main.script_providers WHERE 0');
  db.exec('CREATE UNIQUE INDEX temp.provider_id ON script_providers(id)');
  const fields = db.pragma('temp.table_info(script_providers)').map(c=>c.name);
  db.prepare('INSERT INTO temp.script_providers VALUES ('+fields.map(k=>'@'+k).join(',')+')').run(row);
  const { resolveVideoContentModel } = await import('../lib/media-core/adapters/video-analysis.ts');
  const model = await resolveVideoContentModel(provider);
  assert.equal(model.model,row.model);
  const { isCosMediaConfigured } = await import('../lib/cos-media.ts');
  assert.ok(row.executionScope==='company' && isCosMediaConfigured());
  const { inspectCompanyProviderRuntime } = await import('../lib/company-provider-runtime.ts');
  const runtime = await inspectCompanyProviderRuntime({root});
  print({isolated:true,model:model.model,asr:asr.configured,runtime:runtime.status});
  assert.equal(runtime.status,'ready');
  const { previewProxyScaleFilter } = await import('../lib/live-mixcut/preview-proxy/store.ts');
  const { createPreviewProxyTranscodeRunner } = await import('../lib/live-mixcut/preview-proxy/transcode.ts');
  const { cleanSourceSpeech, cleanedSourceSpeechRange } = await import('../lib/live-mixcut/source-speech-clean.ts');
  const { alignEffectiveBoundaryRange } = await import('../lib/live-mixcut/formula/effective-boundary-decision.ts');
  const { readBoundaryFilmingCommands } = await import('../lib/media-core/effective-boundary-policy.ts');
  const request = globalThis.fetch;
  globalThis.fetch = async (target,init) => {
    const begin = Date.now();
    const response = await request(target,init);
    if (init?.method==='POST' && new URL(target).origin===url.origin)
      print({stage,http:response.status,headersMs:Date.now()-begin});
    return response;
  };
  for (const id of only ? [only] : ['P07','V01']) {
    stage = id+' prepare';
    const sample = sampleById(id);
    const original = samplePath(sample);
    const proxy = path.join(root,id+'.mp4');
    const before = fs.statSync(original);
    const t = Date.now();
    await createPreviewProxyTranscodeRunner()({assetId:id,sourcePath:original,temporaryPath:proxy,
      profile:{cpuFilter:previewProxyScaleFilter(),cpuCrf:23}},{timeoutMs:120000});
    print({id,prepareMs:Date.now()-t});
    let reference;
    for (const [side,filePath] of Object.entries({original,proxy})) {
      stage = id+' '+side+' probe';
      const streams = JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',filePath])).streams;
      const video = streams.find(s=>s.codec_type==='video');
      const audio = streams.find(s=>s.codec_type==='audio');
      const durationUs = Math.round(Number(video.duration)*1e6);
      assert.equal(Number(video.start_time),0);
      assert.equal(Number(audio.start_time),0);
      const packets = JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0',
        '-show_entries','packet=pts_time','-of','json',filePath])).packets;
      const pts = packets.map(p=>Math.round(Number(p.pts_time)*1e6)).sort((a,b)=>a-b);
      assert.equal(pts.length,Number(video.nb_frames));
      assert.ok(pts.every((time,i)=>time===i*20000));
      const timing = [video.nb_frames,video.avg_frame_rate,durationUs];
      reference ??= timing;
      assert.deepEqual(timing,reference);
      print({id,side,timing,size:[video.width,video.height],audio:audio.codec_name});
      const audioPath = path.join(root,id+side+'.wav');
      execFileSync('ffmpeg',['-v','error','-i',filePath,'-map','0:a:0','-ar','16000','-ac','1','-c:a','pcm_s16le',audioPath]);
      if (mode==='--check') continue;
      if (!task || task==='asr' || task===side+'-asr') {
        stage = id+' '+side+' ASR';
        const start = Date.now();
        const speech = await asr.transcribe({audioPath,durationUs,retryDelaysMs:[]});
        const plannedLine = sample.plannedLine ?? '';
        const commands = readBoundaryFilmingCommands({...speech,status:'transcribed'},durationUs,plannedLine);
        const clean = cleanSourceSpeech({...speech,plannedLine});
        const range = cleanedSourceSpeechRange(clean,{startUs:0,endUs:durationUs},{headUs:500000});
        const finalRange = id==='P07' && commands.start && commands.end
          ? {startUs:commands.start.endUs,endUs:commands.end.startUs}
          : id==='V01' && range ? {startUs:range.inUs,endUs:range.outUs} : null;
        const render = alignEffectiveBoundaryRange(finalRange,durationUs);
        print({id,side,asrMs:Date.now()-start,commands,finalRange,render,
          words:speech.words.map(w=>[w.text,w.startUs,w.endUs])});
        assert.ok(render && render.startUs>=0 && render.endUs<=durationUs);
        if (id==='V01') assert.ok(render.startUs<=clean.startUs && render.endUs>=clean.endUs);
      }
      if (task && task!=='vision' && task!==side+'-vision') continue;
      stage = id+' '+side+' vision';
      const start = Date.now();
      const cacheDir = path.join(root,id+side);
      fs.mkdirSync(cacheDir);
      const result = await model.analyze({filePath,cacheDir,assetId:id,logicalCode:id,
        combinedBoundary:true,dynamicGrid:true,signal:AbortSignal.timeout(180000)});
      const {summary,folders,action,combinedBoundary} = result;
      print({id,side,visionMs:Date.now()-start,summary,folders,action,combinedBoundary});
      assert.ok(summary && result.durationUs===durationUs);
    }
    assert.equal(fs.statSync(original).mtimeMs,before.mtimeMs);
  }
} catch (error) {
  print({stage,category:error.category,http:error.httpStatus,type:error.name,code:error.code,line:error.stack?.match(/linked09-live.mjs:(\d+)/)?.[1],
    status:error.message.match(/\b[45]\d\d\b|\b\d{8}\b/)?.[0]});
  process.exitCode=1;
} finally {
  closeDb?.();
  fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
}
