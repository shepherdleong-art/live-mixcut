import {root,read,provider,complete} from './model.mjs'
import {pool,file} from './grid.mjs'
import {buildVideoAnalysisPrompt,videoActionFrameLabel,VIDEO_ANALYSIS_SYSTEM_PROMPT} from '../../lib/media-core/adapters/video-analysis-prompt.ts'
import {_resetCosMediaCacheForTest} from '../../lib/cos-media.ts'
import {AsyncLocalStorage} from 'node:async_hooks'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const folder=root+'/counts'
fs.mkdirSync(folder,{recursive:true})
const ids=read('sample.json').map(f=>f.slice(0,5))
assert.equal(new Set(ids).size,30)
const run=promisify(execFile),ctx=new AsyncLocalStorage(),base=globalThis.fetch
const now=Date.now
const log=(event,data)=>{fs.appendFileSync(folder+'/events.jsonl',JSON.stringify({at:now(),event,...data})+'\n')}
globalThis.fetch=async(input,opts)=>{
 const s=ctx.getStore()
 if(!s)return base(input,opts)
 const url=new URL(typeof input==='string'?input:input.url??input.href)
 const chat=/\/chat\/completions$/.test(url.pathname)
 if(chat){
  s.sent??=now();s.requests++
  const body=JSON.parse(opts.body)
  assert.equal(body.messages.flatMap(x=>x.content).filter(x=>x.type==='image_url').length,s.n)
  assert.equal(body.model,provider.model)
  assert.equal(body.stream,true)
 }else if(url.protocol==='https:'){
  s.cosStart??=now()
  if(opts?.method==='PUT'){s.put++;s.putBytes+=opts.body.byteLength}
  else s.lookup++
 }
 const r=await base(input,opts)
 if(chat){s.headers??=now();s.http=r.status}
 else if(url.protocol==='https:')s.cosEnd=now()
 return r
}
async function extract(s){
 const {id,n}=s,src=file(id)
 const dest=folder+'/'+id+'-'+n
 fs.mkdirSync(dest,{recursive:true})
 const info=JSON.parse((await run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','packet=pts_time:stream=duration','-of','json',src],{windowsHide:true,maxBuffer:8e6})).stdout)
 const pts=info.packets.map(p=>Math.round(Number(p.pts_time)*1e6)).sort((a,b)=>a-b)
 assert(pts.length>1&&pts.every((t,i)=>Number.isFinite(t)&&(i===0||t>pts[i-1])))
 const durationUs=Math.round(Number(info.streams[0].duration)*1e6)
 assert(durationUs>0)
 const span=pts.at(-1)-pts[0],stepUs=Math.round(span/(n-1))
 const wanted=Array.from({length:n},(_,j)=>pts.reduce((best,p,i)=>Math.abs(p-pts[0]-span*j/(n-1))<Math.abs(pts[best]-pts[0]-span*j/(n-1))?i:best,0))
 const unique=[...new Set(wanted)]
 s.available=pts.length;s.unique=unique.length
 assert.equal(unique.length,Math.min(pts.length,n))
 assert.equal(wanted.at(-1),pts.length-1)
 const vf="select='"+unique.map(i=>'eq(n,'+i+')').join('+')+"',scale=960:960:force_original_aspect_ratio=decrease"
 await run('ffmpeg',['-v','error','-threads','2','-i',src,'-an','-vf',vf,'-fps_mode','passthrough','-q:v','4','-y',dest+'/%03d.jpg'],{windowsHide:true,timeout:120000})
 const frames=wanted.map((i,j)=>({index:j+1,timeUs:pts[i]-pts[0]}))
 s.times=frames.map(f=>f.timeUs)
 s.bytes=0
 const images=frames.map((frame,j)=>{
 const bytes=fs.readFileSync(dest+'/'+String(unique.indexOf(wanted[j])+1).padStart(3,'0')+'.jpg')
 s.bytes+=bytes.length
 return {mimeType:'image/jpeg',label:videoActionFrameLabel(frame),imageBase64:bytes.toString('base64')}
 })
 const userPrompt=buildVideoAnalysisPrompt({sourceName:id+'.MP4',logicalCode:id,durationUs,frames,stepUs,combinedBoundary:true})
 return {images,userPrompt}
}
async function task(id,n,block,attempt){
 const s={id,n,block,attempt,start:now(),lookup:0,put:0,putBytes:0,requests:0}
 return ctx.run(s,async()=>{
 try{
 const args=await extract(s)
 s.prepared=now()
 const raw=await complete({...provider,...args,temperature:0.2,systemPrompt:VIDEO_ANALYSIS_SYSTEM_PROMPT,signal:AbortSignal.timeout(180000),
 onTextDelta:text=>{s.first??=now();s.chars=text.length},onResponseMetadata:m=>{s.model=m.responseModel}})
 assert.equal(s.model,provider.model)
 assert.ok(s.sent&&s.first)
 if(!raw?.summary?.trim()&&!raw?.action?.description?.trim())throw Error('empty observation')
 const result={summary:raw.summary,action:raw.action,folders:raw.folders,effectiveRange:raw.effectiveRange}
 fs.writeFileSync(folder+'/'+id+'-'+n+'.json',JSON.stringify(result,null,2))
 s.ok=true
 }catch(e){
 s.ok=false
 s.error=String(e.message).replace(/https?:\/\/\S+/g,'[URL]').slice(0,170)
 }
 s.end=now()
 log('item',s)
 console.log(block,n,id,s.ok?'ok':s.error,s.end-s.start)
 return s.ok
 })
}
for(let b=0;b<6;b++){
 const group=ids.slice(b*5,b*5+5)
 for(const n of (b%2?[40,10]:[10,40])){
 const path=folder+'/block'+b+'-'+n+'.json'
 if(fs.existsSync(path))continue
 _resetCosMediaCacheForTest()
 const start=now(),retry=[],missing=[]
 log('start',{block:b,n})
 await pool(group,async id=>{if(!await task(id,n,b,1))retry.push(id)})
 if(retry.length===5)throw Error('all failed, inspect errors')
 await pool(retry,async id=>{if(!await task(id,n,b,2))missing.push(id)})
 const result={block:b,n,start,ms:now()-start,retry,missing}
 fs.writeFileSync(path,JSON.stringify(result))
 log('done',result)
 console.log('done',result)
 }
}
