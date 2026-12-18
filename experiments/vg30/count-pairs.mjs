import fs from 'node:fs'
import {randomInt} from 'node:crypto'
import assert from 'node:assert/strict'
export const out='outputs/vg30/counts/'
export const notes='.scratch/vg30-frames/'
export const read=f=>JSON.parse(fs.readFileSync(out+f,'utf8'))
export const refs=fs.readFileSync('.scratch/vg30/reference.tsv','utf8').trimEnd().split(/\r?\n/).slice(1).map(l=>l.split('\t'))
assert.deepEqual(refs.map(r=>r[0]+'.MP4'),read('../sample.json'))
if(!fs.existsSync(notes+'order.json'))fs.writeFileSync(notes+'order.json',JSON.stringify(refs.map(()=>randomInt(2))),{flag:'wx'})
export const order=JSON.parse(fs.readFileSync(notes+'order.json'))
export function pair(i){
 const [id,reference,key]=refs[i],b=Math.floor(i/5)
 const answers=[10,40].map(n=>{
 const block=read('block'+b+'-'+n+'.json')
 if(block.missing.includes(id))return '未返回'
 const a=read(id+'-'+n+'.json')
 return [a.summary,a.action?.description].filter(Boolean).join(' / ')
 })
 return {id,reference,key,answers,hidden:order[i]?[...answers].reverse():answers}
}
if(process.argv[2]==='show'){
 const n=Number(process.argv[3])-1
 for(let i=n*5;i<n*5+5;i++){
 const p=pair(i)
 console.log(p.id+' ① '+p.hidden[0]+'\n      ② '+p.hidden[1])
 }
}
