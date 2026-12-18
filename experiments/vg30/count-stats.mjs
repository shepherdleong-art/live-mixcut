import {out,read,refs} from './count-pairs.mjs'
import fs from 'node:fs'
import assert from 'node:assert/strict'
export const sizes=[10,40]
export const timeline=fs.readFileSync(out+'events.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse)
const events=timeline.filter(e=>e.event==='item')
const sum=xs=>xs.reduce((a,b)=>a+b,0)
export const mean=xs=>sum(xs)/xs.length
export const median=xs=>{const s=xs.slice().sort((a,b)=>a-b);return (s[Math.floor(s.length/2)]+s[Math.floor((s.length-1)/2)])/2}
export const stages=['prep','media','wait','stream']
export const blocks=sizes.map(n=>Array.from({length:6},(_,b)=>read('block'+b+'-'+n+'.json')))
export function detail(id,n){
 const calls=events.filter(e=>e.id===id&&e.n===n)
 const x=calls.at(-1)
 assert.ok(x)
 const {start,prepared,sent,first,end,headers,unique,available,bytes,lookup,put,putBytes,chars,requests}=x
 if(!x.ok)return {id,n,ok:false,ms:sum(calls.map(r=>r.end-r.start))}
 assert.equal(x.model,'DeepSeek-V4-1-Flash-OpenAi')
 assert.equal(x.times.length,n)
 assert.equal(new Set(x.times).size,unique)
 assert.equal(unique,Math.min(n,available))
 assert(x.times[0]===0&&x.times.every((v,j)=>!j||x.times[j-1]<=v))
 assert(start<=prepared&&prepared<=sent&&sent<=headers&&headers<=first&&first<=end)
 return {id,n,ok:true,ms:sum(calls.map(r=>r.end-r.start)),elapsed:end-start,prep:prepared-start,media:sent-prepared,wait:first-sent,stream:end-first,
 headers:headers-sent,postHeaders:first-headers,cos:(x.cosEnd??0)-(x.cosStart??0),unique,available,bytes,lookup,put,putBytes,chars,requests}
}
export const details=refs.map(([id])=>sizes.map(n=>detail(id,n)))
export const stats=sizes.map((n,i)=>{
 const active=events.filter(e=>e.n===n)
 const items=details.map(d=>d[i]).filter(x=>x.ok)
 const durations=items.map(x=>x.elapsed)
 const parts=blocks[i].map(x=>x.ms)
 const retryWall=blocks[i].map(b=>{
  const again=active.filter(e=>e.block===b.block&&e.attempt>1)
  return again.length?b.start+b.ms-Math.min(...again.map(e=>e.start)):0
 })
 const avg=k=>mean(items.map(x=>x[k]))
 const total=k=>sum(items.map(x=>x[k]))
 const times=Object.fromEntries([...stages,'headers','postHeaders','cos','chars'].map(k=>[k,avg(k)]))
 const wall=sum(parts)
 const successMs=mean(durations)
 assert(Math.abs(sum(stages.map(k=>times[k]))-successMs)<.001)
 return {n,wall,parts,retryWall,firstPassWall:wall-sum(retryWall),calls:sum(active.map(x=>x.requests)),success:items.length,retries:active.filter(x=>x.attempt>1).length,
 missing:blocks[i].flatMap(b=>b.missing),short:items.filter(x=>x.unique<n).map(x=>x.id),unique:total('unique'),
 jpegMB:total('bytes')/1e6,uploads:sum(active.map(e=>e.put)),uploadMB:sum(active.map(e=>e.putBytes))/1e6,lookups:sum(active.map(e=>e.lookup)),
 mean:successMs,median:median(durations),times,shares:Object.fromEntries(stages.map(k=>[k,times[k]/successMs]))}
})
const pairs=details.filter(d=>d.every(x=>x.ok))
const cleanPairs=pairs.filter(d=>d.every(x=>x.ms===x.elapsed))
const cleanBlocks=blocks[0].map((_,i)=>i).filter(i=>blocks.every(bs=>!bs[i].retry.length))
export const comparison={faster10:pairs.filter(([a,b])=>a.ms<b.ms).length,pairedMedianDiff:median(pairs.map(([a,b])=>b.ms-a.ms)),
 cleanPairCount:cleanPairs.length,cleanPairMeans:[0,1].map(j=>mean(cleanPairs.map(d=>d[j].elapsed))),
 cleanBlocks:cleanBlocks.length,cleanWall:blocks.map(bs=>sum(cleanBlocks.map(i=>bs[i].ms))),
 blocksFaster10:blocks[0].filter((b,i)=>b.ms<blocks[1][i].ms).length,
 savedSeconds:(stats[1].wall-stats[0].wall)/1000,savedFraction:1-stats[0].wall/stats[1].wall}
if(process.argv[2]==='timing')console.log(JSON.stringify({stats,comparison},null,2))

