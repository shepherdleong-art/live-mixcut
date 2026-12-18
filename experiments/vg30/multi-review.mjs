import fs from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
export const dir='outputs/multi30/',notes='.scratch/multi30/'
export const read=name=>JSON.parse(fs.readFileSync(dir+name+'.json','utf8'))
export const table=f=>fs.readFileSync(notes+f+'.tsv','utf8').trimEnd().split(/\r?\n/).map(l=>l.split('\t'))
export const goals=JSON.parse(fs.readFileSync(notes+'goals.json','utf8')),skus=Object.keys(goals)
export const arms=['auto','fixed'],materials=read('prep'),refs=table('ref')
assert.deepEqual(materials.map(x=>x.id),refs.map(x=>x[0]))
export const data=(sku,arm,tag)=>read(sku+'-'+arm+'/'+tag)
function hash(t){return createHash('sha256').update('show-multi30-'+t).digest('hex').slice(0,6)}
export function cases(sku){
 const screen=data(sku,'auto','screen'),deep=data(sku,'auto','finished').seen
 const texts=[]
 for(const m of materials.filter(x=>x.sku===sku)){
  const id=m.id
  for(const arm of ['first','auto','fixed']){
   if(arm==='auto'&&!deep.includes(id))continue
   const r=arm==='first'?screen.items.find(x=>x.id===id):data(sku,arm,id)
   const description=[r.summary,r.action?.description??r.action].filter(x=>typeof x==='string').join(' / ')
   texts.push({id,arm,code:hash(id+arm),description})
  }
 }
 return texts.sort((a,b)=>a.code.localeCompare(b.code))
}
if(process.argv[2]==='show'){
 const sku=skus[Number(process.argv[3])-1]
 for(const c of cases(sku))console.log(c.code,c.id,c.description)
}
if(process.argv[2]==='match'){
 const sku=skus[Number(process.argv[3])-1]
 for(const arm of arms){
 const d=data(sku,arm,'finished')
 console.log(sku,arm,(d.end-d.begin)/1000,d.seen.length,d.requests,d.round)
 for(const m of d.matches)console.log(m.point,m.id,m.reason)
 }
}
