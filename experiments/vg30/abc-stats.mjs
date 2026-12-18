import fs from 'node:fs'
import assert from 'node:assert/strict'
import {verify,matches,readTSV,guided} from './abc-review.mjs'
import {dir,skus,read,data} from './multi-review.mjs'
export const clips=[],shots=[],stats=[],arms=['a','b','c'],codes=['fixed','auto','guided']
const sum=(arr,fn)=>arr.reduce((s,x)=>s+Number(fn(x)),0)
const prior=read('stats')
for(const sku of skus){
 const observed=verify(sku),marks=readTSV(sku),review=readTSV(sku+'-shots'),chosen=matches(sku)
 assert.equal(marks.length,10)
 assert.equal(review.length,7)
 for(const [idx,c] of observed.entries()){
 const [id,ok,note]=marks[idx]
 assert.equal(id,c.id);assert.match(ok,/^[01]$/);assert.ok(note)
 const raw=guided(sku,id)
 assert.ok(Array.isArray(raw.supports))
 Object.assign(c.c,{pass:Number(ok),note,visible:raw.supports,caution:raw.caution})
 clips.push(c)
 }
 for(const [idx,s] of chosen.entries()){
 const [p,v,note]=review[idx]
 assert.equal(p,s.p)
 assert.equal(v,s.c.check)
 assert.ok(note)
 s.note=note
 s.proposed=observed.filter(x=>x.c.visible.some(r=>r.point===p)).map(x=>x.id)
 shots.push(s)
 }
 for(const [i,arm] of arms.entries()){
 const code=codes[i],f=data(sku,code,'finished')
 const logs=fs.readFileSync(dir+sku+'-'+code+'/log.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse).filter(e=>e.at>=f.begin&&e.at<=f.end)
 const calls=logs.filter(e=>e.type==='call'),phases=logs.filter(e=>e.type==='phase')
 assert(calls.every(e=>e.model==='DeepSeek-V4-1-Flash-OpenAi'))
 assert.equal(sum(phases,p=>p.requests),f.requests)
 if(code==='guided'){
 assert.equal(calls.filter(x=>x.images===10).length,10)
 assert.equal(calls.filter(x=>!x.images).length,1)
 }
 const choose=sum(phases.filter(x=>x.stage.startsWith('decision')),p=>p.ms)
 const duration=f.end-f.begin
 assert(Math.abs(sum(phases,p=>p.ms)-duration)<200)
 const metric={duration,vision:duration-choose,choose,requests:f.requests,failed:logs.filter(x=>x.type==='fail').length,inspected:f.seen.length,
 ok:sum(observed,c=>c[arm].pass),keyOK:sum(observed,c=>c.key?c[arm].pass:0),keyCount:observed.filter(x=>x.key).length,
 available:chosen.filter(s=>s.allowed.length).length,picked:chosen.filter(s=>s[arm].id).length,hits:chosen.filter(s=>s[arm].check==='命中').length,
 wrong:chosen.filter(s=>s[arm].check==='错选').length,miss:chosen.filter(s=>s[arm].check==='漏选').length,empty:chosen.filter(s=>s[arm].check==='正确留空').length}
 if(i<2){
 const old=prior.stats.find(r=>r.sku===sku&&r.arm===code)
 for(const k of Object.keys(metric))if(k!=='vision')assert.equal(metric[k],old[k],sku+' '+code+' '+k)
 }
 stats.push({sku,arm,...metric})
 }
}
export const totals=arms.map(arm=>Object.fromEntries(Object.keys(stats[0]).filter(k=>!['sku','arm'].includes(k)).map(k=>[k,sum(stats.filter(s=>s.arm===arm),s=>s[k])])))
const out=dir+'abc-'
const quote=x=>'"'+String(x??'').replaceAll('"','""')+'"'
const csv=(name,data)=>fs.writeFileSync(out+name+'.csv','\ufeff'+data.map(r=>r.map(quote).join(',')).join('\r\n'))
const display=['A 先描述','B 自主分层','C 卖点分图']
csv('clips',[['产品','素材','画面参考','关键动作',...display.flatMap(a=>[a+'回答',a+'通过',a+'判分依据']),'C 记录的卖点证据'],...clips.map(r=>[r.sku,r.id,r.ref,r.key,...arms.flatMap(a=>[r[a].description,r[a].pass,r[a].note]),r.c.visible.map(s=>s.point+' '+s.reason).join(' / ')])])
csv('shots',[['产品','目标','画面要求','参考素材',...display.flatMap(a=>[a+'选镜',a+'判分',a+'理由']),'A/B 复核','C 复核','C 分析时提及'],...shots.map(r=>[r.sku,r.p,r.goal,r.allowed.join(' '),...arms.flatMap(a=>[r[a].id,r[a].check,r[a].reason]),r.previous,r.note,r.proposed.join(' ')])])
csv('timing',[['产品','方案','分析秒','最终选镜秒','总秒','请求','失败次数','逐条分析数'],...stats.map(r=>[r.sku,r.arm.toUpperCase(),r.vision/1000,r.choose/1000,r.duration/1000,r.requests,r.failed,r.inspected])])
fs.writeFileSync(out+'stats.json',JSON.stringify({arms,totals,stats},null,2))
console.log(totals)
for(const s of stats)console.log(s.sku,s.arm,s.duration,s.ok,s.hits,s.available,s.picked,s.wrong,s.empty)

