import {root,read,refs,order,pair} from './pairs.mjs'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const marks=fs.readFileSync('.scratch/vg30/marks.tsv','utf8').trim().split(/\r?\n/).map(line=>line.split('\t'))
assert.deepEqual(order,JSON.parse(fs.readFileSync('.scratch/vg30/order.json','utf8')),'判分对应的展示顺序不符')
assert.equal(marks.length,30)
const rows=refs.map((r,i)=>{
 const p=pair(i)
 const [id,bits,note]=marks[i]
 assert.equal(p.id,id)
 assert.match(bits,/^[01]{2}$/)
 assert.ok(note)
 const a=+bits[order[i]],b=+bits[1-order[i]]
 return {...p,a,b,note}
})
assert.equal(rows.filter(r=>r.deep).length,12)
const keys=rows.filter(r=>r.action).length
assert.equal(keys,10)
const sum=(arr,fn)=>arr.reduce((n,x)=>n+fn(x),0)
const prep=read('prep.json')
const log=fs.readFileSync(root+'/run.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse)
const calls=log.filter(r=>r.type==='call')
const secs=ms=>(ms/1000).toFixed(1)
const pct=n=>(100*n).toFixed(1)+'%'
const rounds=['A','B'].map(arm=>[1,2,3].map(g=>read(arm+g+'.json')))
const [A,B]=rounds.map((parts,i)=>{
 const k=i?'b':'a'
 const attempts=parts.flatMap(x=>x.retry)
 return {wall:sum(parts,x=>x.ms),screen:sum(parts,x=>x.screenMs),retryMs:sum(parts,x=>x.ms-x.firstMs),
  requests:sum(parts,x=>x.requests),retry:attempts,missing:parts.flatMap(x=>x.missing),
  ok:sum(rows,r=>r[k]),action:sum(rows,r=>r.action?r[k]:0),deep:sum(rows,r=>r.deep?r[k]:0)}
})
const metrics={A,B,secondsSaved:(A.wall-B.wall)/1000,relativeTimeSaved:pct(1-B.wall/A.wall),
 keySelected:rows.filter(r=>r.deep&&r.action).map(r=>r.id),keyMissed:rows.filter(r=>!r.deep&&r.action).map(r=>r.id),
 both:rows.filter(r=>r.a&&r.b).length,neither:rows.filter(r=>!r.a&&!r.b).map(r=>r.id),
 aOnly:rows.filter(r=>r.a&&!r.b).map(r=>r.id),bOnly:rows.filter(r=>!r.a&&r.b).map(r=>r.id),
 models:[...new Set(calls.map(c=>c.model))],completedCalls:calls.length}
console.log(metrics)
fs.writeFileSync(root+'/metrics.json',JSON.stringify(metrics,null,2))
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const cell=s=>'<td>'+esc(s)+'</td>'
const tr=arr=>'<tr>'+arr.map(cell).join('')+'</tr>'
const table=(headers,lines)=>'<table><thead><tr>'+headers.map(s=>'<th>'+s+'</th>').join('')+'</tr></thead><tbody>'+lines.map(tr).join('')+'</tbody></table>'
const marker=score=>score?'通过':'未通过'
const fullRows=rows.map((r,i)=>[r.id,r.ref,r.action||'',r.deep?'精看':'初筛',r.full,marker(r.a),r.tiered,marker(r.b),r.note,r.initial])
const heads=['编号','参考画面','关键变化','分层依据','全量描述','全量判分','分层最终描述','分层判分','核对依据','初筛原文']
const quote=s=>'"'+String(s).replaceAll('"','""')+'"'
fs.writeFileSync(root+'/scores.csv','\ufeff'+[heads,...fullRows].map(row=>row.map(quote).join(',')).join('\r\n'))
const statTable=table(['指标','全量分图','分层分析'],[
 ['实际等待（含重试）',secs(A.wall)+' 秒',secs(B.wall)+' 秒'],
 ['其中，分组总览','—',secs(B.screen)+' 秒'],
 ['其中，逐条分析',secs(A.wall)+' 秒',secs(B.wall-B.screen)+' 秒'],
 ['模型请求（含重试）',A.requests,B.requests],
 ['逐条重试 / 最终缺失',A.retry.length+' / '+A.missing.length,B.retry.length+' / '+B.missing.length],
 ['主体与动作均通过',A.ok+' / 30',B.ok+' / 30'],
 ['关键变化通过',A.action+' / '+keys,B.action+' / '+keys],
 ['入选精看的 12 条',A.deep+' / 12',B.deep+' / 12'],
 ['其余 18 条',(A.ok-A.deep)+' / 18',(B.ok-B.deep)+' / 18']])
const groupTable=table(['小组','全量（秒）','总览（秒）','精看（秒）','分层总计（秒）','精看编号'],rounds[1].map((b,i)=>[i+1,secs(rounds[0][i].ms),secs(b.screenMs),secs(b.ms-b.screenMs),secs(b.ms),b.targets.join('、')]))
const label=(flag,arm)=>'<b class="'+(flag?'good':'bad')+'">'+arm+' · '+marker(flag)+'</b>'
const cards=rows.map((r,i)=>`<article data-ok="${r.a&&r.b?1:0}" data-deep="${+r.deep}" data-motion="${r.action?1:0}">
<h3>${r.id} <small>${(prep[i].us/1e6).toFixed(2)} 秒　${r.deep?'已精看':'仅初筛'}　${r.action?'关键变化':''}</small></h3>
<p>${esc(r.ref)}</p><a href="reference${Math.floor(i/5)+1}.jpg"><div class="strip" style="background-image:url(reference${Math.floor(i/5)+1}.jpg);background-position:center ${i%5*25}%"></div></a>
<div class="split"><div>${label(r.a,'全量')}<p>${esc(r.full)}</p></div><div>${label(r.b,'分层')}<p>${esc(r.tiered)}</p></div></div>
<p><strong>核对</strong>　${esc(r.note)}</p>
<details><summary>查看初筛与原始画面</summary><p>${esc(r.initial)}</p><a href="grid${r.g}.jpg">初筛总览</a>　<a href="reference${Math.floor(i/5)+1}.jpg">12 帧参考</a>　${prep[i].us>30e6?'<a href="'+r.id+'-extra.jpg">长片加密参考</a>　':''}<a href="video/${r.id}.mp4">播放实验副本</a></details>
</article>`).join('')
const page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>VG1L-A | DeepSeek 实拍对照</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:1110px;padding:24px;color:#19303a;background:#f5f5f1;font:16px/1.65 system-ui}h1,h2,h3{line-height:1.3}h2{margin-top:38px}small{font-weight:400;color:#506474}table{border-collapse:collapse;width:100%;background:white}td,th{padding:8px 14px;text-align:left;border-bottom:1px solid #d7dede}th{background:#153d46;color:white}article{background:white;border:1px solid #d7dede;border-radius:8px;padding:18px;margin:16px 0}h3{margin:0}a,.good{color:#046951}.bad{color:#a22b18}.strip{background-size:100% auto;aspect-ratio:1296/215;background-repeat:no-repeat}.split{display:grid;gap:22px;grid-template-columns:1fr 1fr;margin-top:16px}summary,button{cursor:pointer}button{font:inherit;padding:5px 12px;background:#fff;border:1px solid #99aaae;border-radius:5px;color:#153d46}button[aria-pressed=true]{background:#153d46;color:white}nav{display:flex;flex-wrap:wrap;gap:6px;position:sticky;top:0;background:#f5f5f1;padding:10px 0}.scroll{overflow:auto}@media(max-width:650px){body{padding:12px}.split{display:block}article{padding:10px}td,th{padding:6px;font-size:14px}}
</style><body>
<small>2026-12-17　/　VG1L-A　/　公司 DeepSeek V4.1 Flash</small>
<h1>30 条实拍素材，逐条分析与分层筛选</h1>
<p>分层用时 ${secs(B.wall)} 秒，较全量${B.wall<A.wall?'节省':'多用'} ${pct(Math.abs(1-B.wall/A.wall))}。同一批 30 条中，全量通过 ${A.ok} 条，分层通过 ${B.ok} 条。${keys} 条有明确关键变化的素材中，分层选了 ${metrics.keySelected.length} 条精看。</p>
${statTable}
<h2>差距出在哪</h2>
<p>同一批入选精看的 12 条，两组都通过了 11 条。余下 18 条中，全量通过 17 条，初筛通过 13 条。两组都通过 23 条，仅全量通过 5 条，仅分层通过 1 条，均未通过 1 条。</p>
<ul><li>B0038、B0041 的初筛漏了膝上的电脑。B0043、B0044 只识别到低头看物品，未认出阅读。B0034 漏了抽屉操作过程。</li>
<li>B0018 总览误判为空镜，B0084 总览漏掉下层放书。两条都被选中精看，纠正了初筛判断。</li>
<li>B0031 两组都漏掉了推回抽屉。B0074 全量把拿着物品误读成拿白布擦拭，分层的保守描述更符合画面。</li></ul>
<h2>计时与判分</h2>
<div class="scroll">${groupTable}</div>
<p>从 124 条素材按固定随机顺序取 30 条，分成 3 组。每组最多 3 个并行任务，交替采用分层先跑、全量先跑、分层先跑。分层每组把 10 条各 3 帧拼成一张图，模型选 4 条重跑与全量相同的首轮分析。精看结果覆盖初筛，其余 18 条只保留简述。复用同一代理，不复用分析答案。可能存在重复图片传输缓存和网络波动。</p>
<p>计时含抽帧、拼图、传输、模型推理和重试。共用代理准备 ${secs(sum(prep,x=>x.ms))} 秒单列。两组都未计原声识别、后续边界复核和渲染。秒数由毫秒独立四舍五入。</p>
<p>先看每条独立抽取的 12 帧，长片另加密核对。随后将同一条的两份回答随机换序、隐藏组名，由助手按预存记录核对主体和核心动作。${keys} 条关键变化须答对动作及方向。漏答或相反判未通过，次要装饰和颜色不计。单批结果不能推断所有产品、剪点误差或最终成片质量。</p>
<a href="scores.csv">下载逐条判分 CSV</a>　<a href="metrics.json">统计数据</a>　<a href="run.jsonl">计时日志</a>
<h2>逐条对照</h2>
<nav><button data-filter="all" aria-pressed="true">全部 30</button><button data-filter="err">有未通过项</button><button data-filter="key">关键变化 ${keys}</button><button data-filter="chosen">已精看 12</button><button data-filter="other">仅初筛 18</button></nav>
${cards}<script>
for(const b of document.querySelectorAll('button')) b.onclick=()=>{
 for(const o of document.querySelectorAll('button'))o.setAttribute('aria-pressed',String(o===b))
 for(const el of document.querySelectorAll('article')){
 const d=el.dataset
 el.hidden=!({all:true,err:d.ok==='0',key:d.motion==='1',chosen:d.deep==='1',other:d.deep==='0'})[b.dataset.filter]
 }
}
</script></body></html>`
fs.writeFileSync(root+'/results.html',page)

