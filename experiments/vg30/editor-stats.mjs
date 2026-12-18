import {dir,notes,read,screen,finished,log,rows,cases} from './editor-review.mjs'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const tsv=f=>fs.readFileSync(notes+f+'.tsv','utf8').trimEnd().split(/\r?\n/).map(l=>l.split('\t'))
const verdicts=tsv('marks')
assert.equal(verdicts.length,cases.length)
for(const [i,c] of cases.entries()){
 const [no,mark,note]=verdicts[i]
 assert.equal(c.no,no)
 assert.match(mark,/^[01]$/)
 assert(note)
 Object.assign(c,{ok:+mark,note})
}
for(const r of rows){
 const group=cases.filter(c=>c.id===r.id)
 const initial=group.find(c=>c.stage==='first'),final=group.find(c=>c.stage==='second')??initial
 Object.assign(r,{a:initial.ok,b:final.ok,note:final.note})
}
const goals=JSON.parse(fs.readFileSync(notes+'targets.json','utf8'))
const evidence=tsv('evidence').slice(1)
const reviews=tsv('shots')
assert.equal(reviews.length,12)
const matches=Object.entries(goals).map(([point,target],i)=>{
 const [p,check,note]=reviews[i]
 assert.equal(p,point)
 const {id,reason}=finished.matches.find(x=>x.point===point)
 const allowed=evidence.find(r=>r[0]===point)[1].match(/B\d{4}/g)??[]
 assert(note)
 assert(['通过','有风险','缺镜正确','漏选','错选'].includes(check))
 const hit=check==='通过'||check==='有风险'
 if(hit)assert(id&&allowed.includes(id))
 if(check==='缺镜正确')assert(!id&&!allowed.length)
 if(check==='错选')assert(id)
 if(check==='漏选')assert(!id&&allowed.length)
 return {point,target,id,reason,check,note,hit,available:!!allowed.length}
})
const sum=(arr,fn)=>arr.reduce((s,r)=>s+fn(r),0)
const phases=log.filter(e=>e.type==='phase'),calls=log.filter(e=>e.type==='call')
const overview=sum(phases.filter(e=>e.stage==='overview'),r=>r.ms)
const screenMs=sum(phases.filter(e=>e.stage==='screen'),r=>r.ms)
const deepMs=sum(phases.filter(e=>e.stage.startsWith('deep')),r=>r.ms)
const matchMs=sum(phases.filter(e=>e.stage.startsWith('decision')),r=>r.ms)
const wall=sum(phases,r=>r.ms)
assert.equal(wall,overview+screenMs+deepMs+matchMs)
const metrics={overview,screenMs,deepMs,matchMs,wall,analysis:wall-matchMs,requests:sum(phases,r=>r.requests),fail:log.filter(e=>e.type==='fail').length,
 models:[...new Set(calls.map(e=>e.model))],rounds:finished.round,firstPicks:screen.picks.length,inspected:finished.seen.length,additional:finished.seen.filter(id=>!screen.picks.includes(id)),
 images:sum(calls,r=>r.images),denseFrames:sum(log.filter(e=>e.type==='decode'),r=>r.frames),
 firstOK:sum(rows,r=>r.a),finalOK:sum(rows,r=>r.b),improved:rows.filter(r=>!r.a&&r.b).map(r=>r.id),regressed:rows.filter(r=>r.a&&!r.b).map(r=>r.id),
 keyOK:sum(rows,r=>r.key?r.b:0),keyInspected:rows.filter(r=>r.key&&r.deep).length,deepOK:sum(rows,r=>r.deep?r.b:0),missed:rows.filter(r=>!r.b).map(r=>r.id),
 picked:matches.filter(r=>r.id).length,unique:new Set(matches.map(r=>r.id).filter(Boolean)).size,hits:matches.filter(r=>r.hit).length,available:matches.filter(r=>r.available).length,
 clean:matches.filter(r=>r.check==='通过').length,correctDecisions:matches.filter(r=>r.hit||r.check==='缺镜正确').length}
assert.equal(metrics.models.length,1)
assert.equal(metrics.models[0],'DeepSeek-V4-1-Flash-OpenAi')
console.log(metrics)
fs.writeFileSync(dir+'stats.json',JSON.stringify(metrics,null,2))
const q=x=>'"'+String(x??'').replaceAll('"','""')+'"'
const csv=(name,data)=>fs.writeFileSync(dir+name+'.csv','\ufeff'+data.map(r=>r.map(q).join(',')).join('\r\n'))
csv('shots',[['目标','拍摄要求','主镜','模型依据','复核结果','复核说明'],...matches.map(m=>[m.point,m.target,m.id,m.reason,m.check,m.note])])
csv('scores',[['素材','参考','关键变化','初筛','初筛正确','精看情况','最终描述','最终正确','复核说明'],...rows.map(r=>[r.id,r.reference,r.key,r.initial,r.a,r.further?'补看':r.deep?'首批精看':'初筛',r.answer,r.b,r.note])])
csv('timing',[['阶段','耗时秒','实际请求数'],...phases.map(p=>[p.stage,p.ms/1000,p.requests])])
export {metrics as m,matches,phases,rows}

