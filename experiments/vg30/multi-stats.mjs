import {dir,notes,read,table,goals,skus,arms,materials,refs,cases,data} from './multi-review.mjs'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const evidence=table('evidence')
export const clips=[],shots=[],times=[],stats=[]
export const sum=(arr,fn)=>arr.reduce((s,x)=>s+fn(x),0)
const count=(arr,fn)=>arr.filter(fn).length
for(const sku of skus){
 const marks=table('marks-'+sku),entries=cases(sku)
 assert.equal(entries.length,marks.length)
 for(let i=0;i<entries.length;i++){
 const [code,bit,why]=marks[i]
 const item=entries[i]
 assert.equal(code,item.code)
 assert.ok(why&&/^[01]$/.test(bit))
 Object.assign(item,{pass:Number(bit),why})
 }
 const both=arms.map(arm=>data(sku,arm,'finished'))
 const first=data(sku,'auto','screen')
 const selected=new Set(both[0].seen)
 for(const [i,m] of materials.entries()){
 if(m.sku!==sku)continue
 const row=entries.filter(x=>x.id===m.id),init=row.find(x=>x.arm==='first')
 const auto=row.find(x=>x.arm==='auto')??init,fixed=row.find(x=>x.arm==='fixed')
 clips.push({sku,id:m.id,i,duration:m.us/1e6,ref:refs[i][1],key:refs[i][2],init,auto,fixed,stage:!selected.has(m.id)?'初筛':first.picks.includes(m.id)?'精看':'补看'})
 }
 const sheet=table('review-'+sku)
 for(const [point,target] of Object.entries(goals[sku])){
 const labels=sheet.find(x=>x[0]===point)
 const allowed=evidence.find(r=>r[0]===sku&&r[1]===point)[2].split(' ').filter(s=>s!=='-')
 // 原先的小图预审非穷举。按相同的织纹可辨标准核对候选原尺寸截图。
 if(sku==='BS789'&&point==='P05')allowed.push('M1277')
 const row={sku,point,target,allowed,why:labels[3]}
 assert.ok(row.why)
 for(const [j,arm] of arms.entries()){
 const r=both[j].matches.find(m=>m.point===point)
 assert.ok(r)
 if(r.id)assert.ok(both[j].seen.includes(r.id))
 const check=r.id?(allowed.includes(r.id)?'命中':'错选'):allowed.length?'漏选':'正确留空'
 assert.equal(labels[1+j],check,sku+point+arm+' '+r.id)
 row[arm]={...r,check}
 }
 shots.push(row)
 }
 for(const [j,arm] of arms.entries()){
 const result=both[j]
 const events=fs.readFileSync(dir+sku+'-'+arm+'/log.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse).filter(e=>e.at>=result.begin)
 const phases=events.filter(e=>e.type==='phase'),calls=events.filter(e=>e.type==='call')
 assert(calls.every(e=>e.model==='DeepSeek-V4-1-Flash-OpenAi'))
 assert.equal(sum(phases,p=>p.requests),result.requests)
 const duration=result.end-result.begin
 const choose=sum(phases.filter(p=>p.stage.startsWith('decision')),p=>p.ms)
 const screen=sum(phases.filter(p=>['screen','overview'].includes(p.stage)),p=>p.ms)
 const deep=sum(phases.filter(p=>/^(deep|fixed)/.test(p.stage)),p=>p.ms)
 assert(Math.abs(duration-choose-screen-deep)<200)
 const c=clips.filter(x=>x.sku===sku),s=shots.filter(x=>x.sku===sku)
 times.push({sku,arm,duration,screen,deep,choose,requests:result.requests,failed:count(events,e=>e.type==='fail'),images:sum(calls,e=>e.images),rounds:result.round,inspected:result.seen.length})
 stats.push({...times.at(-1),raw:arm==='auto'?sum(c,x=>x.init.pass):0,ok:sum(c,x=>x[arm].pass),keyOK:count(c,x=>x.key&&x[arm].pass),keyCount:count(c,x=>x.key),
 available:count(s,x=>x.allowed.length),picked:count(s,x=>x[arm].id),hits:count(s,x=>x[arm].check==='命中'),empty:count(s,x=>x[arm].check==='正确留空'),
 wrong:count(s,x=>x[arm].check==='错选'),miss:count(s,x=>x[arm].check==='漏选')})
 }
}
export const totals=arms.map(arm=>Object.fromEntries(Object.keys(stats[0]).filter(k=>!['sku','arm'].includes(k)).map(k=>[k,sum(stats.filter(s=>s.arm===arm),s=>s[k])])))
const quote=x=>'"'+String(x??'').replaceAll('"','""')+'"'
const csv=(name,data)=>fs.writeFileSync(dir+name+'.csv','\ufeff'+data.map(r=>r.map(quote).join(',')).join('\r\n'))
csv('scores',[['产品','素材','参考','关键动作','自主阶段','初判','初判通过','自主最终','自主通过','自主判分依据','10张','10张通过','10张判分依据'],...clips.map(c=>[c.sku,c.id,c.ref,c.key,c.stage,c.init.description,c.init.pass,c.auto.description,c.auto.pass,c.auto.why,c.fixed.description,c.fixed.pass,c.fixed.why])])
csv('shots',[['产品','目标','要求','参考候选','自主主镜','自主判分','自主理由','10张主镜','10张判分','10张理由','核对说明'],...shots.map(s=>[s.sku,s.point,s.target,s.allowed.join(' '),s.auto.id,s.auto.check,s.auto.reason,s.fixed.id,s.fixed.check,s.fixed.reason,s.why])])
csv('timing',[['产品','方法','总览初判秒','精看或分图秒','选镜秒','总秒数','请求数','失败次数','逐条分析数'],...times.map(t=>[t.sku,t.arm,t.screen/1000,t.deep/1000,t.choose/1000,t.duration/1000,t.requests,t.failed,t.inspected])])
fs.writeFileSync(dir+'stats.json',JSON.stringify({arms,stats,totals},null,2))
console.table(stats)
console.table(totals)

