import fs from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {dir,skus,refs,goals,table,data,materials,cases} from './multi-review.mjs'
export const cNotes='.scratch/multi30-c/'
export const guided=(sku,id)=>data(sku,'guided',id)
export const readTSV=name=>fs.readFileSync(cNotes+name+'.tsv','utf8').trim().split(/\r?\n/).map(l=>l.split('\t'))
export const cRows=sku=>materials.filter(x=>x.sku===sku).map(m=>{
 const item=guided(sku,m.id)
 const text=[item.summary,item.action?.description].filter(Boolean).join(' / ')
 return {id:m.id,description:text}
})
export function verify(sku){
 const ids=materials.filter(x=>x.sku===sku).map(x=>x.id)
 const prev=cases(sku),marks=table('marks-'+sku)
 const prior=prev.map((c,i)=>{assert.equal(c.code,marks[i][0]);return {...c,pass:Number(marks[i][1]),note:marks[i][2]}})
 const screen=data(sku,'auto','screen')
 const auto=data(sku,'auto','finished')
 return cRows(sku).map(c=>{
 const i=refs.findIndex(r=>r[0]===c.id)
 const [id,ref,key]=refs[i]
 const values=prior.filter(x=>x.id===id)
 const old=arm=>values.find(x=>x.arm===arm)
 const a=old('fixed'),b=old('auto')??old('first')
 const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex')
 for(let j=1;j<=10;j++){
 const image=id+'-10/'+String(j).padStart(3,'0')+'.jpg'
 assert.equal(hash(dir+sku+'-fixed/'+image),hash(dir+sku+'-guided/'+image),image)
 }
 return {id,i,ref,key,sku,a,b,c,first:old('first'),deep:auto.seen.includes(id),picked:screen.picks.includes(id)}
 })
}
export const candidates=(sku,point)=>{
 const list=table('evidence').find(x=>x[0]===sku&&x[1]===point)[2].split(' ').filter(x=>x!=='-')
 if(sku==='BS789'&&point==='P05')list.push('M1277')
 return list
}
export function matches(sku){
 const results=['fixed','auto','guided'].map(arm=>data(sku,arm,'finished'))
 const prior=table('review-'+sku)
 return Object.entries(goals[sku]).map(([p,goal])=>{
 const allowed=candidates(sku,p)
 const r=results.map(result=>{
 const m=result.matches.find(x=>x.point===p)
 assert.ok(m)
 assert.ok(m.id===null||result.seen.includes(m.id))
 const check=m.id?(allowed.includes(m.id)?'命中':'错选'):allowed.length?'漏选':'正确留空'
 return {...m,check}
 })
 const frozen=prior.find(x=>x[0]===p)
 assert.equal(r[0].check,frozen[2])
 assert.equal(r[1].check,frozen[1])
 return {sku,p,goal,allowed,a:r[0],b:r[1],c:r[2],previous:frozen[3]}
 })
}
const active=skus[Number(process.argv[3])-1]
if(process.argv[2]==='review'){
 const group=verify(active)
 for(const r of group)console.log(r.id,r.ref,'\n',r.c.description)
}
if(process.argv[2]==='choices'){
 for(const s of matches(active))console.log(s.p,s.goal,s.c.id,s.c.check,s.c.reason)
}

