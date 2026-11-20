// Execute the existing pure speech rules on the three frozen speech samples.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { cleanSourceSpeech } from '../../lib/live-mixcut/source-speech-clean.ts';
import { SPEECH_MARGIN_US } from '../../lib/live-mixcut/scheduling/types.ts';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const output=path.join(root,'outputs/verification/luna-boundary-refinement');
const previous=path.join(root,'outputs/verification/gemini-material-input-comparison');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const sha=value=>createHash('sha256').update(value).digest('hex');

// Load exactly the existing function declaration, avoiding unrelated DB/provider
// imports in speech-cache.ts. The algorithm is not rewritten for this experiment.
const cacheFile=path.join(root,'lib/live-mixcut/formula/speech-cache.ts');
const source=fs.readFileSync(cacheFile,'utf8');
const ast=ts.createSourceFile(cacheFile,source,ts.ScriptTarget.Latest,true);
const node=ast.statements.find(s=>ts.isFunctionDeclaration(s)&&s.name?.text==='formulaSpeechCacheRange');
assert(node,'Existing speech range function not found');
const functionSource=node.getText(ast);
const js=ts.transpileModule(functionSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const context={exports:{},cleanSourceSpeech,SPEECH_MARGIN_US};
vm.runInNewContext(js,context,{filename:'existing-formulaSpeechCacheRange.js',timeout:1000});
const rangeFunction=context.exports.formulaSpeechCacheRange;
assert.equal(typeof rangeFunction,'function');

const frozen=read(path.join(previous,'samples.json'));
const local=read(path.join(output,'samples.json'));
const results=[];
for(const sid of ['S05','S06','S07']){
  const s=frozen.find(s=>s.sampleId===sid), media=local.find(s=>s.sampleId===sid);
  assert.equal(s.analysis.speechObservation.onCamera,'yes');
  const plannedLine=s.media.filename.match(/[“「]([^”」]+)[”」]/u)?.[1]??null;
  const entry={...s.speech,mediaDurationUs:Math.round(media.videoDurationSec*1e6)};
  const result=rangeFunction(entry,plannedLine);
  assert(result,'Expected cached speech range');
  const range=[result.inUs/1e6,result.outUs/1e6];
  const selected=read(path.join(output,sid,'selected.json'));
  const visual=[selected.range.inSec,selected.range.outSec];
  const c=result.cleaned;
  assert(range[0]>=0 && range[1]<=media.videoDurationSec && range[0]<range[1]);
  assert(c.words.every(w=>w.startUs>=result.inUs&&w.endUs<=result.outUs),'Speech would be cut');
  assert(c.headCutEndUs==null||result.inUs>=c.headCutEndUs,'Countdown would be included');
  assert(c.tailCutStartUs==null||result.outUs<=c.tailCutStartUs,'Tail command would be included');
  assert(c.words.every(w=>entry.words.some(o=>o.text===w.text&&o.startUs===w.startUs&&o.endUs===w.endUs)),'ASR word timestamps changed');
  const visualConflict=visual[0]>c.startUs/1e6||visual[1]<c.endUs/1e6;
  const item={sampleId:sid,label:s.label,logicalCodes:s.codes,onCameraSpeech:true,
    plannedLine,plannedLineSource:'Quoted planned line in frozen original filename; protection only',
    originalTranscript:entry.text,transcriptSource:'Frozen existing ASR cache; no new transcription',
    transcriptSha256:sha(JSON.stringify(s.speech)),cachedAt:s.speech.createdAt,
    videoDurationSec:media.videoDurationSec,visualRangeSec:visual,speechRangeSec:range,
    cleaned:result.cleaned,spokenRangeSec:[c.startUs/1e6,c.endUs/1e6],
    visualCoversSpokenContent:!visualConflict,
    visualCoversPaddedRange:visual[0]<=range[0]&&visual[1]>=range[1],
    visualConflict,selectionReason:'On-camera speech: existing cleaned ASR range with 0.2 s margins; visual results used to flag conflicts, never to restore countdown/waiting',
    selectedRangeSec:range,manualReferenceRange:null,
    preview:`${sid}/preview-speech.mp4`};
  fs.writeFileSync(path.join(output,sid,'speech-range.json'),JSON.stringify(item,null,2));
  results.push(item);
}
const report={createdAt:new Date().toISOString(),version:'existing-asr-speech-range/1',
  newModelCalls:0,newTranscriptionCalls:0,marginUs:SPEECH_MARGIN_US,
  reusedFunction:{path:'lib/live-mixcut/formula/speech-cache.ts',name:'formulaSpeechCacheRange',
    sourceSha256:sha(functionSource),extraction:'TypeScript AST function declaration, executed with actual cleaner and margin'},
  sourceHashes:Object.fromEntries(['lib/live-mixcut/formula/speech-cache.ts','lib/live-mixcut/source-speech-clean.ts','lib/live-mixcut/scheduling/types.ts'].map(p=>[p,sha(fs.readFileSync(path.join(root,p)))])),
  useCase:'On-camera speech with original audio; not mute picture-only reuse',
  limitations:['Uses existing ASR timing, not independently human-annotated speech boundaries.',
    'No new model call; visual conflict check reuses prior Luna dense review.',
    'Existing speech cleanup rules retained without modification.'],samples:results};
fs.writeFileSync(path.join(output,'speech-comparison.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify(results.map(s=>({sample:s.sampleId,visual:s.visualRangeSec,speech:s.speechRangeSec,
  text:s.cleaned.text,removedHead:s.cleaned.removedHead,removedTail:s.cleaned.removedTail,
  visualConflict:s.visualConflict})),null,2));
