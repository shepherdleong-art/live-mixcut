// No provider, network or cloud transport. Stop before model inference.
import fs from 'node:fs'
import path from 'node:path'
import {grid,pool,file} from './grid.mjs'
import {analyzeVideoWithVision} from '../../lib/media-core/adapters/video-analysis.ts'
import {setTimeout as delay} from 'node:timers/promises'
globalThis.fetch=async()=>{throw Error('offline only')}
const root=path.resolve('outputs/vg30')
const ids=JSON.parse(fs.readFileSync(root+'/sample.json')).map(s=>s.slice(0,5))
const rows=[]
for(let num=1;num<=3;num++){
 const part=ids.slice((num-1)*10,num*10)
 while(!part.every(id=>fs.existsSync(file(id))))await delay(2000)
 const row={num,frames:{},bytes:0}
 const start=Date.now()
 row.thumbnailBytes=(await grid(part,num)).length
 row.gridMs=Date.now()-start
 const begin=Date.now()
 await pool(part,async id=>{
 const stop=Error('local measurement done')
 try{
 await analyzeVideoWithVision({providerId:'offline',filePath:file(id),cacheDir:root+'/local/'+id,sourceName:id+'.MP4',logicalCode:id,videoJobId:id,combinedBoundary:true},{complete:async({images})=>{
 row.frames[id]=images.length;row.bytes+=images.reduce((a,i)=>a+Buffer.byteLength(i.imageBase64,'base64'),0)
 throw stop
 }})
 }catch(e){if(e!==stop)throw e}
 })
 row.allMs=Date.now()-begin
 rows.push(row)
 console.log(row)
 fs.writeFileSync(root+'/local.json',JSON.stringify(rows,null,2))
}
