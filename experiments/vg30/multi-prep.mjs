import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {runPreviewProxyTranscode} from '../../lib/live-mixcut/preview-proxy/transcode.ts'
import {previewProxyScaleFilter} from '../../lib/live-mixcut/preview-proxy/store.ts'
import {probeVideoMedia} from '../../lib/ffmpeg.ts'
import {execFileSync} from 'node:child_process'
const stream=src=>JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=duration,nb_frames','-of','json',src],{windowsHide:true})).streams[0]
const out=path.resolve('outputs/multi30'),source=path.resolve('outputs/2026-12-16-live15')
const db=JSON.parse(fs.readFileSync(source+'/data.json'))
const sample=[]
const hash=f=>createHash('sha256').update('multi30-20261218:'+f).digest('hex')
for(const [sku,count] of Object.entries({'BS789':40,'XM1R-A':34,'XX6A':33})){
 const files=Object.entries(db).filter(([,v])=>v[0].split('\\')[1]===sku).map(([key,v])=>({sku,id:'M'+key,name:path.basename(v[0]),seconds:v[1]}))
 if(files.length!==count)throw Error(sku)
 sample.push(...files.sort((a,b)=>hash(a.name).localeCompare(hash(b.name))).slice(0,10))
}
fs.mkdirSync(out+'/video',{recursive:true})
fs.writeFileSync(out+'/source.json',JSON.stringify(sample,null,2))
fs.writeFileSync(out+'/sample.json',JSON.stringify(sample.map(x=>x.id+'.mp4')))
const previous=fs.existsSync(out+'/prep.json')?JSON.parse(fs.readFileSync(out+'/prep.json')):[]
const result=[]
for(const s of sample){
 const {id,sku,name}=s
 const sourcePath=source+'/sources/'+sku+'/'+name,target=out+'/video/'+id+'.mp4'
 const start=Date.now(),media=await probeVideoMedia(sourcePath),existing=fs.existsSync(target)
 if(!fs.existsSync(target)){
  const temporaryPath=target+'.part.mp4'
  await runPreviewProxyTranscode({assetId:id,sourcePath,temporaryPath,media,profile:{cpuFilter:previewProxyScaleFilter(),cpuCrf:23,hardware:'cuda'}},{timeoutMs:240000})
  fs.renameSync(temporaryPath,target)
 }
 const p=await probeVideoMedia(target)
 if(!p.width||Math.abs(p.durationUs-media.durationUs)>200000||p.height<=p.width)throw Error('bad proxy '+id)
 const a=stream(sourcePath),b=stream(target)
 if(a.nb_frames!==b.nb_frames||Math.abs(+a.duration- +b.duration)>.06)throw Error('video timing mismatch '+id)
 const old=existing?previous.find(x=>x.id===id):null
 result.push({id,sku,us:Math.round(+b.duration*1e6),w:p.width,h:p.height,frames:Number(b.nb_frames),ms:old?.ms??Date.now()-start})
 console.log(result.length,id,p.durationUs)
}
fs.writeFileSync(out+'/prep.json',JSON.stringify(result))
await import('./multi-reference.mjs')

