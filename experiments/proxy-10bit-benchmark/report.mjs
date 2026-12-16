import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {FFMPEG,sha256} from './shared.mjs';

const root=path.resolve(process.argv[2]);
const {environment,fixtures,rounds}=JSON.parse(fs.readFileSync(path.join(root,'all-results.json')));
const out=path.resolve('docs/verification/04-proxy-benchmark');
fs.mkdirSync(out,{recursive:true});
function save(name,value){
  fs.writeFileSync(path.join(out,name+'.json'),JSON.stringify(value,null,2)+'\n');
}
const input=fixtures[0].path;
function probe(file,filter,options=[]){
  const args=['-hide_banner','-loglevel','verbose',...options,'-noautorotate','-i',file,'-vf',filter,'-frames:v','3','-an','-c:v','h264_nvenc','-f','null','-'];
  const r=spawnSync(FFMPEG,args,{encoding:'utf8'});
  return {args,status:r.status,trace:r.stderr.split(/\r?\n/).filter(l=>/cuda|format|nvenc|Error|conversion|failed|supported|impossible|auto_scale|frame=/i.test(l))};
}
const scale='hwupload_cuda,scale_cuda=1280:720:format=nv12';
const probes=[probe(input,scale),probe(input,'format=p010le,'+scale),probe(input,'format=nv12,'+scale+',transpose_cuda=clock'),probe(input,'format=nv12,'+scale),probe(fixtures.find(i=>i.id.startsWith('C1')).path,'scale_cuda=1280:720:format=nv12',['-hwaccel','cuda','-hwaccel_output_format','cuda'])];
save('probes',probes);
function inspect(file){
  const r=spawnSync('ffprobe',['-v','error','-show_entries','stream=codec_name,duration,nb_frames,avg_frame_rate,color_space','-of','json',file],{encoding:'utf8',maxBuffer:16000000});
  assert.equal(r.status,0,r.stderr);
  const {streams}=JSON.parse(r.stdout);
  const result=spawnSync(FFMPEG,['-hide_banner','-i',file,'-vf','scale=36:64,format=rgb24,showinfo','-an','-fps_mode','passthrough','-f','rawvideo','-'],{maxBuffer:32000000});
  assert.equal(result.status,0);
  const pts=[...result.stderr.toString().matchAll(/pts_time:([\d.-]+)/g)].map(m=>Number(m[1]));
  const size=36*64*3;
  assert.ok(pts.length && result.stdout.length===size*pts.length);
  const pix=Buffer.concat([0,Math.floor(pts.length/2),pts.length-1].map(i=>result.stdout.subarray(i*size,(i+1)*size)));
  return {streams,pts,pix};
}
const details=[];
for(const i of fixtures){
  if(i.sourcePath) assert.equal(sha256(i.sourcePath),i.sourceSha256);
  const source=inspect(i.path);
  const reference=source.pix;
  const checks=[];
  const seen=new Map();
  for(const r of rounds){
    const row=r.rows.find(x=>x.id===i.id);
    if(!row?.savedPath) continue;
    const file=row.savedPath;
    const hash=sha256(file);
    if(!seen.has(hash)){
      const {streams,pts,pix}=inspect(file);

      const rgbMAE=[0,1,2].map(k=>{
        const size=pix.length/3;
        return Array.from(pix.subarray(k*size,(k+1)*size)).reduce((sum,v,j)=>sum+Math.abs(v-reference[k*size+j]),0)/size;
      });
      seen.set(hash,{streams,frames:pts.length,maxPtsDeltaMs:pts.length===source.pts.length?Math.max(...pts.map((v,j)=>Math.abs(v-source.pts[j])))*1000:null,rgbMAE});
    }
    checks.push({round:r.round,mode:r.mode,hash,...seen.get(hash)});
  }
  details.push({id:i.id,streams:source.streams,frames:source.pts.length,checks});
}
save('checks',details);
for(const r of rounds){
  for(const row of r.rows){
    if(row.status==='not_needed')continue;
    const [log]=row.encodes;
    assert.ok(log.trace.some(l=>l.includes('->')&&l.includes(r.mode==='A'?'libx264':'h264_nvenc')));
    if(r.mode==='C')assert.ok(log.trace.some(l=>l.includes('Parsed_scale_cuda')));
    delete row.encodes;
  }
}
save('raw',{environment,fixtures,rounds});
