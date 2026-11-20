import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { resolveAutomaticVideoBoundary } from '../../lib/media-core/effective-boundary-policy.ts';
import { FINAL_EDIT_FPS } from '../../lib/media-core/render-contract.ts';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const out=path.join(root,'outputs/verification/luna-boundary-refinement');
const previous=path.join(root,'outputs/verification/gemini-material-input-comparison');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const round=x=>Math.round(x*1e6)/1e6;
const ranges=read(path.join(out,'samples.json'));
const frozen=read(path.join(previous,'samples.json'));
const speech=read(path.join(out,'speech-comparison.json'));
const shorten=r=>[round(r[0]+1),round(r[1]-1)];
const fullFrames=r=>Math.floor(Math.round(r[1]*1e6)*FINAL_EDIT_FPS/1e6)-Math.ceil(Math.round(r[0]*1e6)*FINAL_EDIT_FPS/1e6);
const items=[];
for(const s of ranges){
  const old=frozen.find(d=>d.sampleId===s.sampleId);
  const onCamera=old.analysis?.speechObservation?.onCamera;
  assert(['yes','no'].includes(onCamera),'Expected existing on-camera classification');
  const planned=(old.media.filename??old.media.displayName??old.sourceNames?.[0]??'').match(/[“「]([^”」]+)[”」]/u)?.[1]??null;
  const commandResult=resolveAutomaticVideoBoundary({durationUs:Math.round(s.videoDurationSec*1e6),speech:old.speech,plannedLine:planned});
  const commandPolicy=commandResult.policy;
  const audioChecked=['transcribed','no_speech','no_audio_stream'].includes(commandPolicy.audioStatus);
  const noCommands=audioChecked&&!commandPolicy.startCommand&&!commandPolicy.endCommand;
  const firstFile=path.join(out,s.sampleId,'selected.json');
  const first=read(firstFile);
  const luna=[first.range.inSec,first.range.outSec];
  const trial=noCommands&&onCamera==='no'?shorten(luna):null;
  const valid=trial&&trial[0]>=0&&trial[1]<=s.videoDurationSec&&fullFrames(trial)>=13;
  const voiced=speech.samples.find(d=>d.sampleId===s.sampleId);
  const cutWords=trial&&voiced?voiced.cleaned.words.filter(w=>w.startUs<Math.round(trial[0]*1e6)||w.endUs>Math.round(trial[1]*1e6))
    .map(w=>({text:w.text,startSec:w.startUs/1e6,endSec:w.endUs/1e6,
      lostSec:round((w.endUs-w.startUs)/1e6-Math.max(0,Math.min(w.endUs/1e6,trial[1])-Math.max(w.startUs/1e6,trial[0])))})):[];
  const repeatFile=path.join(out,s.sampleId,'selected-repeat1.json');
  const repeat=fs.existsSync(repeatFile)?read(repeatFile):null;
  const repeatRange=repeat?[repeat.range.inSec,repeat.range.outSec]:null;
  const applied=Boolean(valid&&onCamera==='no');
  const selected=voiced?voiced.selectedRangeSec:applied?trial:luna;
  const item={sampleId:s.sampleId,label:s.label,videoDurationSec:s.videoDurationSec,onCameraSpeech:onCamera==='yes',
    speechStatus:commandPolicy.audioStatus,transcript:old.speech?.text??'',
    filmingCommands:{start:commandPolicy.startCommand,end:commandPolicy.endCommand},
    noExplicitCommands:noCommands,sourceLunaRangeSec:luna,trialRangeSec:trial,
    trialFullOutputFrames:trial?fullFrames(trial):null,trialValid:Boolean(valid),
    trialStatus:onCamera==='yes'?'not_applicable_speech':!noCommands?'not_applicable':!valid?'too_short':'applied_in_experiment',
    appliedToSuggestedRange:applied,selectedRangeSec:selected,
    selectedSource:voiced?'existing_asr_speech':applied?'luna_plus_one_second_trim':'existing_luna',
    cutSpeechWords:cutWords,existingSpeechRangeSec:voiced?.selectedRangeSec??null,
    repeatLunaRangeSec:repeatRange,repeatTrialRangeSec:repeatRange&&noCommands&&onCamera==='no'?shorten(repeatRange):null,
    inputHashes:{lunaSelection:hash(firstFile),...(repeat?{repeatSelection:hash(repeatFile)}:{})},
    preview:valid?`${s.sampleId}/preview-trim.mp4`:null};
  items.push(item);
}

// Frozen human ranges enter only after all candidates have been determined.
const refs=read(path.join(out,'references.json')).samples;
const agreement=(r,m)=>({inDeltaSec:round(r[0]-m[0]),outDeltaSec:round(r[1]-m[1]),
  endpointMAESec:round((Math.abs(r[0]-m[0])+Math.abs(r[1]-m[1]))/2),
  extraHeadSec:round(Math.max(0,m[0]-r[0])),extraTailSec:round(Math.max(0,r[1]-m[1])),
  lostManualSec:round(m[1]-m[0]-Math.max(0,Math.min(m[1],r[1])-Math.max(m[0],r[0])))});
for(const item of items){
  const human=refs[item.sampleId].humanSavedRanges?.[0];
  item.manualRangeSec=human?[human.inSec,human.outSec]:null;
  if(human&&item.appliedToSuggestedRange){
    item.agreement={luna:agreement(item.sourceLunaRangeSec,item.manualRangeSec),trim:agreement(item.trialRangeSec,item.manualRangeSec),
      ...(item.repeatTrialRangeSec?{trimRepeat:agreement(item.repeatTrialRangeSec,item.manualRangeSec)}:{})};
  }
  fs.writeFileSync(path.join(out,item.sampleId,'trim-range.json'),JSON.stringify(item,null,2));
}
const judged=items.filter(s=>s.agreement);
const aggregate={};
for(const stage of ['luna','trim','trimRepeat']){
  const matching=judged.filter(s=>s.agreement[stage]);
  if(matching.length)aggregate[stage]=Object.fromEntries(Object.keys(matching[0].agreement[stage]).map(k=>[k,round(matching.reduce((sum,s)=>sum+s.agreement[stage][k],0)/matching.length)]));
}
const output={createdAt:new Date().toISOString(),version:'luna-reviewed-plus-one-second/2',
  trimEachEndSec:1,formula:'[luna.inSec + 1, luna.outSec - 1]',minimumFullOutputFrames:13,outputFps:FINAL_EDIT_FPS,
  newModelCalls:0,newTranscriptionCalls:0,sourceScope:'Frozen first Luna dense review; repeat results only for stability comparison',
  commandRuleSource:{path:'lib/media-core/effective-boundary-policy.ts',sha256:hash(path.join(root,'lib/media-core/effective-boundary-policy.ts'))},
  humanReferenceSamples:judged.length,appliedNonSpeechSamples:items.filter(s=>s.appliedToSuggestedRange).length,
  diagnosticSpeechSamples:items.filter(s=>s.trialStatus==='diagnostic_only').length,aggregate,samples:items,
  notes:['Fixed one-second inset requested by user after previous comparison; this is not an independent holdout evaluation.',
    'User explicitly excluded all speech materials from the additional one-second trim; retain existing ASR ranges.',
    'Manual ranges are scored only; no production values or original media are changed.']};
fs.writeFileSync(path.join(out,'trim-comparison.json'),JSON.stringify(output,null,2));
console.log(JSON.stringify({samples:items.map(s=>({id:s.sampleId,commands:s.filmingCommands,luna:s.sourceLunaRangeSec,
  trial:s.trialRangeSec,suggested:s.selectedRangeSec,status:s.trialStatus,cutWords:s.cutSpeechWords})),aggregate},null,2));
