import {m,matches,phases,rows} from './editor-stats.mjs'
import {dir,read,log,screen} from './editor-review.mjs'
import fs from 'node:fs'
const old=read('../metrics'),fixed=read('../counts/stats')
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const t=ms=>(ms/1000).toFixed(1)+' 秒'
const rate=(x,y)=>x+' / '+y+(y?'（'+(100*x/y).toFixed(1)+'%）':'')
const tag=(s,ok)=>'<strong class="'+(ok?'pass':'fail')+'">'+esc(s)+'</strong>'
const table=(head,body)=>'<div class="scroll"><table><thead><tr>'+head.map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+body.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
const shot=(id)=>{
 const i=rows.findIndex(r=>r.id===id)
 if(i<0)return ''
 return `<a href="../video/${id}.mp4" title="播放 ${id} 实验副本"><div class="strip" style="background-image:url(../reference${Math.floor(i/5)+1}.jpg);background-position:center ${i%5*25}%"></div></a>`
}
const links=id=>{
 const i=rows.findIndex(r=>r.id===id)
 if(i<0)return ''
 const pages=log.find(r=>r.type==='decode'&&r.tag===id)?.pages??0
 return `<div class="links"><a href="../video/${id}.mp4">播放 ${id}</a><a href="grid${Math.floor(i/10)+1}.jpg">首轮总览</a><a href="../reference${Math.floor(i/5)+1}.jpg">独立参考</a>${Array.from({length:pages},(_,j)=>'<a href="'+id+'-'+j+'.jpg">精看 '+(j+1)+'</a>').join('')}</div>`
}
const names={overview:'本地抽帧拼图',screen:'整批初判及精看选择'}
const times=table(['环节','实际等待','请求次数'],[...phases.map(p=>[names[p.stage]??p.stage.replace('deep','精看轮次 ').replace('decision','选镜轮次 '),t(p.ms),p.requests]),['完整流程',t(m.wall),m.requests]])
const compares=table(['同批次实测','等待','请求','主内容通过','关键变化通过'],[
 ['卖点自主精看，含最终选镜',t(m.wall),m.requests,rate(m.finalOK,30),rate(m.keyOK,10)],
 ['固定精看 12 条',t(old.B.wall),old.B.requests,rate(old.B.ok,30),rate(old.B.action,10)],
 ['工作台全量视觉首轮',t(old.A.wall),old.A.requests,rate(old.A.ok,30),rate(old.A.action,10)],
 ...fixed.stats.map((s,j)=>['每条 '+s.n+' 张分图',t(s.wall),s.calls,rate(fixed.accuracy[j].ok,30),rate(fixed.accuracy[j].action,10)])])
function extra(point){
 const candidate={P03:'B0018',P08:'B0084',P11:'B0044'}[point]
 if(!candidate)return ''
 const zoom=point==='P03'?'<a href="../B0018-extra.jpg">查看 157 秒长片的加密参考</a>':''
 return '<aside>复核时找到的候选 · '+candidate+'（未计入模型命中）'+shot(candidate)+links(candidate)+zoom+'</aside>'
}
const cards=matches.map(x=>`<article><h3>${x.point}　${esc(x.target)}</h3><p>${tag(x.check,x.check==='通过'||x.check==='缺镜正确')}　${x.id||'未选镜头'}</p>${shot(x.id)}<p><b>DeepSeek</b>　${esc(x.reason)}</p><p><b>画面核对</b>　${esc(x.note)}</p>${links(x.id)}${extra(x.point)}</article>`).join('')
const clips=rows.map(r=>`<article data-good="${r.b}" data-change="${r.a!==r.b}" data-deep="${r.deep}"><h3>${r.id}　${tag(r.b?'通过':'未通过',r.b)}　<small>${r.further?'后续补看':r.deep?'首轮选中精看':'仅初筛'} · ${r.key||'主体及状态'}</small></h3>
 ${shot(r.id)}<p><b>独立参考</b>　${esc(r.reference)}</p>
 <p><b>初判</b>　${esc(r.initial)}</p>${r.deep?'<p><b>精看</b>　'+esc(r.answer)+'</p>':''}
 <p><b>核对</b>　${esc(r.note)}</p>${links(r.id)}</article>`).join('')
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>VG1L-A · 按卖点自主选镜</title>
<style>
*{box-sizing:border-box}body{max-width:1060px;margin:auto;padding:24px;font:16px/1.7 system-ui;background:#f4f6f5;color:#17343c}h1,h2,h3{line-height:1.35}h2{margin-top:38px}h3{margin:0}small{font-weight:400;color:#46636a}a,.pass{color:#086852}.fail{color:#993514}.links,nav{display:flex;flex-wrap:wrap;gap:8px 18px}article,aside{margin:16px 0;padding:18px;background:white;border:1px solid #d6e3df;border-radius:8px}aside{background:#dff1ea}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;background:white}th,td{padding:9px 12px;text-align:left;white-space:nowrap;border-bottom:1px solid #d6e3df;font-variant-numeric:tabular-nums}th{background:#1a4049;color:white}.strip{background-size:100% auto;background-repeat:no-repeat;aspect-ratio:1296/215}button,summary{cursor:pointer}button{font:inherit;background:white;color:#17343c;border:1px solid #98b6b3;border-radius:4px;padding:4px 12px}button[aria-pressed=true]{background:#1a4049;color:white}nav{position:sticky;top:0;padding:8px 0;background:#f4f6f5}@media(max-width:600px){body{padding:12px}article{padding:10px}td,th{font-size:14px;padding:6px}}
</style><body>
<small>2026-12-18　/　VG1L-A　/　公司 DeepSeek V4.1 Flash</small>
<h1>让模型看完整批素材后自主选镜</h1>
<div class="links"><a href="#shots">12 项画面要求</a><a href="#time">计时和对照</a><a href="#all">30 条逐条核对</a><a href="shots.csv">选镜 CSV</a><a href="scores.csv">评分 CSV</a><a href="timing.csv">计时 CSV</a></div>
<aside>首轮挑了 ${m.firstPicks} 条，后续补看 ${m.additional.length} 条。完成选镜共用 ${t(m.wall)}，主内容通过 ${rate(m.finalOK,30)}，其中关键变化通过 ${rate(m.keyOK,10)}。</aside>
<p>本批没有已登记的卖点库或详情页。依据原拍摄脚本《1.27-板木项目部-VG1L-A-模特展示脚本-01.26仔玲》中的卖点与演示要求，预先整理 12 项可见目标。只核对是否有画面支持，无法从镜头证明静音、五金品牌、精确尺寸或承重数值。</p>
<h2 id="shots">12 项画面要求</h2>
${table(['核对项目','结果'],[['选出的主镜与目标匹配',rate(m.hits,m.picked)],['有对应素材的目标被覆盖',rate(m.hits,m.available)],['正确选镜或正确留空',rate(m.correctDecisions,12)],['有匹配且未标出明显穿帮风险',rate(m.clean,12)]])}
<p>每项只列一个主镜，不限制精看数量。一条素材可支撑多个目标。本轮选用了 ${m.unique} 条不同素材。点击画面可播放本地实验副本，参考条带来自独立抽帧。</p>
<details><summary>查看首轮选镜理由</summary><p>${esc(screen.why)}</p></details>${cards}
<h2 id="time">时间花在哪里</h2>
${times}<p>分析环节累计 ${t(m.analysis)}，另有 ${t(m.matchMs)} 用于选镜和判断是否补看。精看阶段累计抽取 ${m.denseFrames} 帧，整批成功请求使用 ${m.images} 张拼图。失败尝试 ${m.fail} 次。</p>
${compares}
<p>前四种历史测试只做画面分析，未完成本次的卖点选镜。各轮不在同一时段，抽帧、请求方式和超时上限有差异。工作台全量与固定 12 条采用 120 秒超时，本轮按 300 秒计。以上是单次观察，不能当成稳定速度排名。</p>
<h2 id="all">30 条素材的识别结果</h2>
<p>首轮通过 ${m.firstOK} 条，精看后通过 ${m.finalOK} 条。精看纠正 ${m.improved.length} 条，原本正确后改错 ${m.regressed.length} 条。复用相同的 30 条 720p 实验副本，重新抽取 3 帧拼成总览，一次发给模型。每条入选后按每秒 2 帧精看，最多 3 条同时处理。计时含拼图、传输、请求和重试，未含代理生成、原声、写稿或成片制作。</p>
<p>助手以预先保存的独立抽帧为参考，打乱初判和精看结果，按主体和主要行为判分。10 条有关键变化的素材须说明变化方向。颜色、装饰等细节不纳入主分。不评毫秒级剪点。</p>
<nav><button data-k="all" aria-pressed="true">全部 30</button><button data-k="bad">未通过 ${30-m.finalOK}</button><button data-k="changes">判分变化 ${m.improved.length+m.regressed.length}</button><button data-k="not">仅初筛 ${30-m.inspected}</button></nav>
<div id="list">${clips}</div><script>for(const b of document.querySelectorAll('button'))b.onclick=()=>{for(const t of document.querySelectorAll('button'))t.setAttribute('aria-pressed',String(t===b));for(const c of document.querySelectorAll('#list article')){const d=c.dataset;c.hidden=!({all:true,bad:d.good==='0',changes:d.change==='true',not:d.deep==='false'})[b.dataset.k]}}</script></body></html>`
fs.writeFileSync(dir+'results.html',html)

