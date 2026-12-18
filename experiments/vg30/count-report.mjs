import fs from 'node:fs'
import assert from 'node:assert/strict'
import {order,pair,refs,out,notes,read} from './count-pairs.mjs'
import {stats,comparison,details,blocks,stages,median} from './count-stats.mjs'

const verdicts=fs.readFileSync(notes+'marks.tsv','utf8').trim().split(/\r?\n/).map(x=>x.split('\t'))
assert.equal(verdicts.length,30)
const rows=refs.map((_,i)=>{
 const p=pair(i)
 const [id,flags,note]=verdicts[i]
 assert.equal(id,p.id)
 assert.match(flags,/^[01]{2}$/)
 assert.ok(note)
 const scores=[+flags[order[i]],+flags[1-order[i]]]
 return {...p,scores,note}
})
const keys=rows.filter(r=>r.key)
assert.equal(keys.length,10)
const accuracy=stats.map((s,j)=>({
 n:s.n,ok:rows.filter(r=>r.scores[j]).length,action:keys.filter(r=>r.scores[j]).length,
 failed:rows.filter(r=>!r.scores[j]).map(r=>r.id)
}))
const count=(a,b)=>rows.filter(r=>r.scores[0]===a&&r.scores[1]===b).map(r=>r.id)
const matched={samePass:count(1,1).length,missedBoth:count(0,0),only10:count(1,0),only40:count(0,1)}
const durations=read('../prep.json')
const spacing=stats.map(s=>median(durations.map(r=>r.us/1e6/(s.n-1))))
const report={accuracy,matched,stats,comparison,spacing}
console.log(JSON.stringify(report,null,2))
fs.writeFileSync(out+'stats.json',JSON.stringify(report,null,2))
const secs=ms=>(ms/1000).toFixed(2)
const pct=x=>(100*x).toFixed(1)+'%'
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const marker=s=>s?'通过':'未通过'
const names=['本地抽帧与准备','图片传输与检查','请求发出至首段正文','首段正文至完成']
const quotes=x=>'"'+String(x).replaceAll('"','""')+'"'
const csv=(filename,data)=>fs.writeFileSync(out+filename,'\ufeff'+data.map(r=>r.map(quotes).join(',')).join('\r\n'))
csv('scores.csv',[['素材','参考画面','关键变化','10 张回答','40 张回答','10 张判分','40 张判分','核对说明'],...rows.map(r=>[r.id,r.reference,r.key||'',...r.answers,...r.scores.map(marker),r.note])])
csv('times.csv',[['素材','取图数','不同时间点','片长秒','本地准备秒','图片传输检查秒','请求至首段正文秒','正文至完成秒','成功单次秒','含重试总秒','图片字节','实际上传图片数','上传字节','正文字符数'],...details.flatMap((d,i)=>d.map(x=>[x.id,x.n,x.unique,durations[i].us/1e6,...[...stages,'elapsed','ms'].map(k=>x[k]!=null?secs(x[k]):''),x.bytes,x.put,x.putBytes,x.chars]))])
const table=(head,body)=>'<div class="scroll"><table><thead><tr>'+head.map(s=>'<th>'+esc(s)+'</th>').join('')+'</tr></thead><tbody>'+body.map(r=>'<tr>'+r.map(s=>'<td>'+esc(s)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
const both=(title,fn)=>[title,...stats.map(fn)]
const summary=table(['30 条同批实测','每条 10 张','每条 40 张'],[
 both('整批实际等待',s=>secs(s.wall)+' 秒'),both('单条平均',s=>secs(s.mean)+' 秒'),both('单条中位数',s=>secs(s.median)+' 秒'),
 both('一次未重试的配对素材（'+comparison.cleanPairCount+' 对，单条平均）',(_,i)=>secs(comparison.cleanPairMeans[i])+' 秒'),
 both('两边均未重试的整组（'+comparison.cleanBlocks+' 组，合计）',(_,i)=>secs(comparison.cleanWall[i])+' 秒'),
 both('模型请求 / 成功素材',s=>s.calls+' / '+s.success),both('发送图片 / 合计体积',s=>s.n*s.success+' 张 / '+s.jpegMB.toFixed(1)+' MB'),
 both('实际上传图片 / 上传量',s=>s.uploads+' 张 / '+s.uploadMB.toFixed(1)+' MB'),
 both('主体及动作通过',(_,i)=>accuracy[i].ok+' / 30（'+pct(accuracy[i].ok/30)+'）'),
 both('关键变化通过',(_,i)=>accuracy[i].action+' / 10'),both('典型抽帧间隔（片长中位数估算）',(_,i)=>spacing[i].toFixed(2)+' 秒')])
const phases=table(['单条平均用时','10 张','40 张','40 张减 10 张'],stages.map((k,i)=>[names[i],...stats.map(s=>secs(s.times[k])+' 秒（'+pct(s.shares[k])+'）'),secs(stats[1].times[k]-stats[0].times[k])+' 秒']))
const sets=table(['组别','先跑','10 张用时','40 张用时','素材编号'],blocks[0].map((b,i)=>[i+1,i%2?'40 张':'10 张',secs(b.ms)+' 秒',secs(blocks[1][i].ms)+' 秒',rows.slice(i*5,i*5+5).map(r=>r.id).join('、')]))
const items=rows.map((r,i)=>{
 const k=Math.floor(i/5)+1
 return `<article data-pass="${r.scores.every(Boolean)}" data-key="${!!r.key}" data-diff="${r.scores[0]!==r.scores[1]}">
 <h3>${r.id}　<small>${durations[i].us/1e6} 秒 · ${r.key||'画面核对'}</small></h3>
 <p>${esc(r.reference)}</p><a href="../reference${k}.jpg"><div class="strip" style="background-image:url(../reference${k}.jpg);background-position:center ${i%5*25}%"></div></a>
 <div class="answers">${r.answers.map((answer,j)=>`<div><b class="${r.scores[j]?'pass':'fail'}">${stats[j].n} 张 · ${marker(r.scores[j])}</b>　<small>${secs(details[i][j].ms)} 秒</small><p>${esc(answer)}</p></div>`).join('')}</div>
 <p><b>核对说明</b>　${esc(r.note)}</p>
 <details><summary>抽帧与分段计时</summary>${table(['图片数',...names],details[i].map(x=>[x.n+' 张',...stages.map(k=>secs(x[k])+' 秒')]))}
 <a href="../video/${r.id}.mp4">打开视频副本</a>　<a href="../reference${k}.jpg">查看 12 帧参考</a>
 ${[10,40].map(n=>`<details><summary>${n} 张输入</summary><div class="frames">${Array.from({length:details[i][n===10?0:1].unique},(_,j)=>{const src=r.id+'-'+n+'/'+String(j+1).padStart(3,'0')+'.jpg';return '<a href="'+src+'"><img loading="lazy" src="'+src+'" alt="图 '+(j+1)+'"></a>'}).join('')}</div></details>`).join('')}</details>
 </article>`
}).join('')
const bars=stats.map(s=>'<p>'+s.n+' 张</p><div class="bar">'+stages.map((k,i)=>'<span style="background:'+['#1a8880','#c47a29','#244665','#879cbc'][i]+';width:'+pct(s.times[k]/Math.max(...stats.map(t=>t.mean)))+'" title="'+names[i]+'">'+(s.shares[k]>.2?secs(s.times[k])+' 秒':'')+'</span>').join('')+'</div>').join('')
const diff=Math.abs(comparison.savedSeconds).toFixed(1)
const page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>10 张与 40 张 · VG1L-A</title>
<style>
*{box-sizing:border-box}body{font:16px/1.65 system-ui;margin:auto;color:#152e3c;background:#f5f6f3;max-width:1110px;padding:24px}h1,h2,h3{line-height:1.35}h2{margin-top:36px}h3{margin-top:0}small{font-weight:400;color:#48616b}a,.pass{color:#046951}.fail{color:#a12b16}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;background:white}td,th{padding:9px 14px;border-bottom:1px solid #d5dee2;text-align:left;font-variant-numeric:tabular-nums}th{background:#153d46;color:white}.bar{height:32px;color:white;display:flex}.bar span{text-align:center;line-height:32px}.strip{background-size:100% auto;aspect-ratio:1296/215;background-repeat:no-repeat}.answers{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:14px}article{background:white;padding:18px;border:1px solid #d8e0df;border-radius:9px;margin:16px 0}button,summary{cursor:pointer}summary{padding:7px 0}button{background:white;color:#153d46;padding:6px 12px;border:1px solid #9eadaf;border-radius:5px;font:inherit}button[aria-pressed=true]{background:#153d46;color:white}nav{display:flex;gap:5px;flex-wrap:wrap;position:sticky;top:0;background:#f5f6f3;padding:8px 0}.frames{display:grid;grid-template-columns:repeat(10,1fr);gap:2px}.frames img{width:100%} @media(max-width:680px){body{padding:12px}article{padding:10px}.answers{display:block}td,th{padding:6px;font-size:14px}.frames{grid-template-columns:repeat(5,1fr)}}
</style><body>
<small>VG1L-A　/　公司 DeepSeek V4.1 Flash　/　30 对实拍素材</small>
<h1>每条视频送 10 张还是 40 张？</h1>
<p>10 张组比 40 张组${comparison.savedSeconds>=0?'少用':'多用'} ${diff} 秒。逐条比较，10 张在 ${comparison.faster10} 条上更快。两组都通过 ${matched.samePass} 条，仅 10 张通过 ${matched.only10.length} 条，仅 40 张通过 ${matched.only40.length} 条。</p>
${summary}
<p>两组分别重试 ${stats[0].retries} 和 ${stats[1].retries} 次。单条平均及中位数只计每条最终成功的一次；整批等待包括超时和重试。上传量含重试，发送图片体积按成功请求统计。无重试子集是事后比较，不能用来替代整批等待。</p>
<h2>时间花在哪里</h2>${bars}<p>图中从左到右依次是本地准备、图片传输与检查、等待首段正文、正文至完成。每条横条按单条平均耗时绘制。</p>${phases}
<p>本地准备含探测时间戳、解码、缩放、JPEG 编码和组装提示词。传输检查含就绪检查、COS 查重、上传与签名。请求发出至第一段正文含网关、排队、取图、视觉处理及生成前等待，无法从客户端进一步精确拆分。最后一段含接收正文、解析与落盘。分段为成功单次的平均，整批为各组实际耗时之和，含重试。</p>
<h3>进一步拆开首段正文前的等待</h3>
${table(['单条成功请求','10 张','40 张'],[both('发出请求到收到响应头',s=>secs(s.times.headers)+' 秒'),both('收到响应头到首段正文',s=>secs(s.times.postHeaders)+' 秒')])}
<p>响应头由本机网关返回，不能直接代表模型开始推理。40 张这轮额外耗时主要发生在收到响应头之前，不能断言是某个上游处理步骤造成的。</p>
<h2>相同判分仍有细节差异</h2>
<p>B0074 两组都没辨明桌下的手部动作。B0026 两组都识别到拉开左侧抽屉，但 10 张还多说了推回右侧抽屉。B0097 两组的概述都写了起身离开，只有 40 张的独立动作字段也捕捉到离开过程。动作判分同时参考概述和动作字段，未对具体秒数打分。</p>
<details><summary>查看六组计时与评分方法</summary>${sets}
<p>沿用上次固定的 30 条 720p 副本，首尾必取，中间按时间均匀取邻近帧。每次独立抽帧，长边 960 像素。两组使用同一套工作台分图提示词、温度和流式请求。每组 5 条，最多 3 条并发，交替先后。组间清空进程内签名缓存，COS 已存在的图片会跳过上传。代理制作、语音、后续边界复核和导出不计时。</p>
<p>评分沿用此前独立抽帧的参考记录。每对回答交换随机顺序并隐藏组名，由助手核对概述与主要动作。10 条关键变化须正确描述变化方向，静物画面不因装饰品颜色扣分。只衡量主要内容理解，不代表精确剪点或最终成片质量。每种配置只测一轮。</p></details>
<p><a href="scores.csv">逐条评分 CSV</a>　<a href="times.csv">逐条耗时 CSV</a>　<a href="stats.json">汇总数据</a></p>
<h2>画面与原始回答</h2>
<nav><button aria-pressed="true" data-filter="all">全部 30</button>${matched.only10.length+matched.only40.length?'<button data-filter="diff">判分不同</button>':''}<button data-filter="err">有未通过项</button><button data-filter="key">关键变化 10</button></nav>
${items}
<script>
for(const b of document.querySelectorAll('button')) b.onclick=()=>{
 for(const t of document.querySelectorAll('button'))t.setAttribute('aria-pressed',String(t===b))
 for(const el of document.querySelectorAll('article')){
 const d=el.dataset
 el.hidden=!({all:true,diff:d.diff==='true',err:d.pass==='false',key:d.key==='true'})[b.dataset.filter]
 }
}
</script></body></html>`
fs.writeFileSync(out+'results.html',page)

