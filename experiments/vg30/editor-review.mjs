import fs from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
export const dir='outputs/vg30/editor/'
export const notes='.scratch/vg30-editor/'
export const read=name=>JSON.parse(fs.readFileSync(dir+name+'.json','utf8'))
export const ids=read('../sample').map(f=>f.slice(0,5))
export const ref=fs.readFileSync('.scratch/vg30/reference.tsv','utf8').trimEnd().split(/\r?\n/).slice(1).map(r=>r.split('\t'))
assert.deepEqual(ids,ref.map(r=>r[0]))
export const screen=read('screen')
export const finished=read('finished')
export const log=fs.readFileSync(dir+'log.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse)
export const rows=ref.map(([id,reference,key])=>{
 const a=screen.items.find(t=>t.id===id)
 const deep=finished.seen.includes(id)
 const b=deep?read(id):a
 return {id,reference,key,deep,initial:a.summary,answer:[b.summary,b.action].filter(Boolean).join('，'),further:deep&&!screen.picks.includes(id)}
})
const hash=x=>createHash('sha256').update('vg30-editor:'+x).digest('hex')
export const cases=rows.flatMap(r=>[{id:r.id,text:r.initial,stage:'first'},...(r.deep?[{id:r.id,text:r.answer,stage:'second'}]:[])]).map(x=>({...x,no:hash(x.id+x.stage).slice(0,6)})).sort((a,b)=>a.no.localeCompare(b.no))
assert.equal(new Set(cases.map(c=>c.no)).size,cases.length)
if(process.argv[2]==='show')for(const c of cases)console.log(c.no,c.id,c.text)

