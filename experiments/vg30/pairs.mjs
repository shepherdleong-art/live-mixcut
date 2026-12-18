// 每条两份，随机交换显示顺序。评分表填写后才恢复组名。
import fs from 'node:fs'
import path from 'node:path'
import {randomInt} from 'node:crypto'
export const root=path.resolve('outputs/vg30')
export const read=p=>JSON.parse(fs.readFileSync(root+'/'+p,'utf8'))
export const exists=p=>fs.existsSync(root+'/'+p)
export const refs=fs.readFileSync('.scratch/vg30/reference.tsv','utf8').trimEnd().split(/\r?\n/).slice(1).map(s=>s.split('\t'))
if(!exists('order.json')) fs.writeFileSync(root+'/order.json',JSON.stringify(refs.map(()=>randomInt(2))),{flag:'wx'})
export const order=read('order.json')
function visible(o){
 return [o?.summary,typeof o?.action==='string'?o.action:o?.action?.description].filter(Boolean).join(' / ')||'无结果'
}
export function pair(i){
 const [id,ref,action]=refs[i],g=1+Math.floor(i/10)
 const screen=read('screen'+g+'.json'), deep=screen.picks.includes(id)
 function result(arm){return exists(arm+'-'+id+'.json')?visible(read(arm+'-'+id+'.json')):'无结果'}
 const initial=visible(screen.items.find(o=>o.id===id)),full=result('A'),tiered=deep?result('B'):initial
 return {id,ref,action,g,deep,initial,full,tiered,blind:order[i]?[tiered,full]:[full,tiered]}
}
if(process.argv[2]==='show'){
 const g=Number(process.argv[3])
 if(!exists('A'+g+'.json')||!exists('B'+g+'.json')) throw Error('组未完成')
 for(let i=g*10-10;i<g*10;i++){
 const {id,blind}=pair(i)
 console.log(id+' ① '+blind[0]+'\n      ② '+blind[1])
 }
}
