import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const dir=path.resolve(process.argv[2]);
const load=name=>JSON.parse(fs.readFileSync(path.join(dir,name+'.json')));
const worker=load('result');
const evidence={beforeWall:worker.beforeWall,batchWallMs:worker.batchWallMs,encodes:worker.encodeLog};
for(const label of ['idle','busy']){
  const {result,properties}=load(label);
  const {frames,summary:s}=result;
  const decoders=properties.flatMap(p=>p.properties).filter(p=>p.name==='kVideoDecoderName');
  assert.ok(decoders.length && s.end===6.8 && s.position===3);
  const playback=frames.filter(f=>f[0]<s.seek);
  const gaps=playback.slice(1).map((f,i)=>[f[1],f[0]-playback[i][0]]);
  const cuts=[2.3,3.8,5.3].map(t=>Math.max(...gaps.filter(([x])=>Math.abs(x-t)<0.2).map(g=>g[1])));
  const recovery=frames.find(f=>f[0]>=s.seek && f[1]===3 && Math.abs(f[3]-.7)<.05)?.[0]-s.seek;
  const drift=playback.map(f=>Math.abs(f[4]-f[5])*1000).sort((a,b)=>a-b);
  const stats={decoders,cuts,recovery,p95AudioMs:drift[Math.floor(.95*drift.length)],maxGapMs:Math.max(...gaps.map(g=>g[1]))};
  console.log(label,stats,frames.slice(-2));
  evidence[label]={result,stats};
  if(label==='busy'){
    console.log(worker.encodeLog.map(l=>[l.startedAt-s.start,l.startedAt+l.wallMs-s.seek]));
    assert.ok(worker.encodeLog.some(l=>l.startedAt<s.start && l.startedAt+l.wallMs>s.seek));
  }
}
fs.writeFileSync('docs/verification/04-proxy-benchmark/timeline.json',JSON.stringify(evidence,null,2)+'\n');
