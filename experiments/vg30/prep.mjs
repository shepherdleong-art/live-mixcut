import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {runPreviewProxyTranscode} from '../../lib/live-mixcut/preview-proxy/transcode.ts'
import {previewProxyScaleFilter} from '../../lib/live-mixcut/preview-proxy/store.ts'
import {probeVideoMedia} from '../../lib/ffmpeg.ts'
const root=path.resolve('outputs/vg30')
const dir='G:/2026/Biao-1月27日客厅项目部VG1L-A/CLIP'
fs.mkdirSync(root+'/video',{recursive:true})
const ids=fs.readdirSync(dir).filter(f=>/^B\d{4}\.MP4$/i.test(f))
if(ids.length!==124) throw Error('input count')
const hash=f=>crypto.createHash('sha256').update('vg30-20261217:'+f).digest('hex')
const sample=ids.sort((a,b)=>hash(a).localeCompare(hash(b))).slice(0,30)
fs.writeFileSync(root+'/sample.json',JSON.stringify(sample))
console.log(sample)
const rows=[]
for (const f of sample){
 const start=Date.now(),id=f.split('.')[0],sourcePath=dir+'/'+f,proxy=dir+'/proxy/'+id+'_proxy.mp4',target=root+'/video/'+id+'.mp4'
 const media=await probeVideoMedia(sourcePath)
 let method='existing'
 if(!fs.existsSync(target)){
 if(fs.existsSync(proxy)){fs.copyFileSync(proxy,target);method='copy'}
 else{
 const temporaryPath=target+'.part.mp4'
 await runPreviewProxyTranscode({assetId:id,sourcePath,temporaryPath,media,profile:{cpuFilter:previewProxyScaleFilter(),cpuCrf:23,hardware:'cuda'}},{timeoutMs:240000})
 fs.renameSync(temporaryPath,target);method='create'
 }}
 const p=await probeVideoMedia(target)
 if(!p.width||Math.abs(p.durationUs-media.durationUs)>200000)throw Error('bad proxy '+id)
 rows.push({id,method,us:p.durationUs,w:p.width,h:p.height,ms:Date.now()-start})
 fs.writeFileSync(root+'/prep.json',JSON.stringify(rows))
 console.log('ready',rows.length,id,p.durationUs)
}
