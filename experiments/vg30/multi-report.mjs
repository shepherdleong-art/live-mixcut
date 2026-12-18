import fs from 'node:fs'
import {stats,totals,clips,shots,sum} from './multi-stats.mjs'
import {skus,arms,materials,dir,data} from './multi-review.mjs'
const names=['BS789 沙发','XM1R-A 餐桌','XX6A 床'],methods=['卖点自主精看','每条 10 张']
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const sec=n=>(n/1000).toFixed(1)+' 秒'
const rate=(n,d)=>n+' / '+d
const chip=(pass,s)=>'<b class="'+(pass?'yes':'no')+'">'+esc(s)+'</b>'
const file=id=>'video/'+id+'.mp4'
const table=(head,rows)=>'<div class="scroll"><table><thead><tr>'+head.map(c=>'<th>'+esc(c)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(c=>'<td>'+esc(c)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
const line=(s,label,n)=>[label,sec(s.duration),s.requests,rate(s.ok,n),rate(s.keyOK,s.keyCount),rate(s.hits,s.picked),rate(s.hits,s.available),rate(s.hits+s.empty,n*7/10)]
const head=['方法','总耗时','请求','画面通过','动作通过','选出后匹配','有镜头且选对','含正确留空']
const overview=table(head,totals.map((s,i)=>line(s,methods[i],30)))
function strip(id){
 if(!id)return ''
 const c=clips.find(x=>x.id===id),i=c.i
 return `<a class="film" href="${file(id)}" title="播放 ${id}"><span style="background-image:url(reference${1+Math.floor(i/5)}.jpg);background-position:center ${i%5*25}%"></span></a>`
}
const choices=shots.map(x=>{
 const good=m=>['命中','正确留空'].includes(m.check)
 const html=`<article data-problem="${+(!good(x.auto)||!good(x.fixed))}"><h3>${x.point}　${esc(x.target)}</h3>
 <div class="pair">${arms.map((a,j)=>{const m=x[a];return `<section><small>${methods[j]}</small><h4>${chip(good(m),m.check)}　${m.id||'未选镜头'}</h4>${strip(m.id)}<p>${esc(m.reason)}</p></section>`}).join('')}</div>
 <p class="verify"><strong>画面复核</strong>　${esc(x.why)}</p>
 ${x.allowed.length?'<div class="links">本批可用参考 '+x.allowed.map(id=>'<a href="#'+id+'">'+id+'</a>').join(' ')+'</div>':''}</article>`
 return {...x,html}
})
function sample(c){
 return `<article id="${c.id}" data-problem="${+(!c.auto.pass||!c.fixed.pass)}"><h3>${c.id}　<small>${c.duration.toFixed(2)} 秒 · ${c.stage} · ${esc(c.key||'场景与主体')}</small></h3>
 ${strip(c.id)}<p class="verify"><strong>独立参考</strong>　${esc(c.ref)}</p>
 <div class="pair">${arms.map((a,j)=>`<section><small>${methods[j]}</small>　${chip(c[a].pass,c[a].pass?'通过':'未通过')}<p>${esc(c[a].description)}</p><small>复核　${esc(c[a].why)}</small></section>`).join('')}</div>
 <details><summary>查看原始画面、初判和输入图片</summary>
 <p>${esc(c.init.description)}</p>
 <div class="links"><a href="${file(c.id)}">播放实验副本</a><a href="reference${1+Math.floor(c.i/5)}.jpg">12 帧参考</a><a href="${c.sku}-auto/grid1.jpg">产品总览</a>${c.stage!=='初筛'?'<a href="'+c.sku+'-auto/'+c.id+'-0.jpg">精看拼图</a>':''}</div>
 <div class="frames">${Array.from({length:10},(_,i)=>{const src=c.sku+'-fixed/'+c.id+'-10/'+String(i+1).padStart(3,'0')+'.jpg';return '<a href="'+src+'"><img loading="lazy" src="'+src+'" alt="分图 '+(i+1)+'"></a>'}).join('')}</div></details></article>`
}
const products=skus.map((sku,j)=>{
 const rows=stats.filter(s=>s.sku===sku),a=rows[0],b=rows[1],screen=data(sku,'auto','screen')
 return `<div class="product" id="p${j}"><h2>${names[j]}</h2>
 <p>自主组首批挑出 ${screen.picks.length} 条，后续补看 ${a.inspected-screen.picks.length} 条。完整流程较 10 张组${a.duration<b.duration?'少用':'多用'} ${sec(Math.abs(b.duration-a.duration))}。</p>
 ${table(head,rows.map((s,i)=>line(s,methods[i],10)))}
 <details><summary>分段用时和初筛理由</summary>${table(['方法','总览与初判','逐条查看','选镜与补看决策','请求失败'],rows.map((s,i)=>[methods[i],sec(s.screen),sec(s.deep),sec(s.choose),s.failed]))}
 <p>${esc(screen.why)}</p><a href="${sku}-auto/grid1.jpg">打开 10 条素材总览</a></details>
 <p><a href="#clips${j}">核对这款的 10 条素材 ↓</a></p>${choices.filter(x=>x.sku===sku).map(x=>x.html).join('')}
 <h2 id="clips${j}">${names[j]} · 逐条识别</h2>${clips.filter(c=>c.sku===sku).map(sample).join('')}</div>`
}).join('')
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>三款实拍 · DeepSeek 选镜对照</title>
<style>
*{box-sizing:border-box}body{max-width:1180px;margin:auto;padding:28px;font:16px/1.7 system-ui;color:#19343c;background:#f4f6f5}h1,h2,h3,h4{line-height:1.35}h2{margin-top:44px}h3{margin:0 0 12px}h4{margin:6px 0}small{font-weight:400;color:#506771}a,.yes{color:#05644e}.no{color:#a33216}.links,nav{display:flex;flex-wrap:wrap;align-items:center;gap:6px 18px}article{scroll-margin-top:105px;margin:16px 0;padding:18px;border:1px solid #d9e1df;background:white;border-radius:8px}.verify{background:#e8f1ee;padding:10px 14px;border-radius:5px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:24px}.pair section{min-width:0}table{white-space:nowrap;background:white;width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{border-bottom:1px solid #d6e1e1;padding:10px 12px;text-align:left}th{background:#123942;color:white}.scroll{overflow:auto}.film span{display:block;aspect-ratio:1296/215;background-size:100% auto;background-repeat:no-repeat}.film{display:block;text-decoration:none}nav{position:sticky;top:0;background:#f4f6f5;padding:10px 0;border-bottom:1px solid #c5d4d2}h2,.product{scroll-margin-top:90px}.frames{display:grid;grid-template-columns:repeat(10,1fr);gap:3px}.frames img{width:100%}summary,button{cursor:pointer}summary{padding:10px 0}button{font:inherit;color:#163a44;background:white;padding:4px 9px;border:1px solid #abc0bc;border-radius:6px}button[aria-pressed=true]{color:white;background:#123942}@media(max-width:700px){.pair{display:block}body{padding:12px}article{padding:12px}td,th{padding:6px;font-size:14px}.frames{grid-template-columns:repeat(5,1fr)}}
</style><body id="top"><small>2026-12-18　/　公司 DeepSeek V4.1 Flash　/　107 条中分品随机抽取 30 条</small>
<h1>先看总览再自主选镜，还是逐条看 10 张？</h1>
<p class="verify">两组画面理解均通过 26 / 30。自主组多覆盖了 5 项有画面依据的需求，合计快 1 分 43 秒。约 86% 的时间差来自床这一组，餐桌组只差 0.7 秒。</p>
${overview}
<h2>按产品对照</h2>
${table(['产品','精看数','自主组总耗时','10 张组总耗时','自主组覆盖','10 张组覆盖'],skus.map((sku,i)=>{const [a,b]=stats.filter(s=>s.sku===sku);return [names[i],a.inspected,sec(a.duration),sec(b.duration),rate(a.hits,a.available),rate(b.hits,b.available)]}))}
<p>自主组从初筛和精看就能看见卖点，并单独输出各项证据。10 张组按现有分图提示做通用描述，最终选镜才加入卖点，用概述和主要动作作判断。两组比较的是整套流程，未单独控制卖点提示时机、图像布局和描述格式。</p>
<p>三个品合计 21 项要求，其中 15 项有可见依据。M1355 和 M1349 的侧面面板按可交代插座位置计，若要求清楚辨识插孔而将这一项改为缺镜，覆盖会变为 11 / 14 和 6 / 14。M1314 只拍到局部桌椅，两组都没有满足长餐桌整体搭配的要求。</p>
<p>每款产品各 10 条素材、7 项画面要求。两组均包括抽帧、图片传输、推理与最后的主镜选择。自主组逐条精看 ${totals[0].inspected} 条。两组共用的代理准备另计 ${sec(sum(materials,x=>x.ms))}。</p>
<p>画面通过检查主要主体和行为，关键动作还要求方向或状态变化。选出后匹配只检查模型实际提供的主镜。有镜头且选对以本批确有对应画面的要求为分母。最后一列加上正确识别缺镜的项目。每项至多一条主镜，一条可用于多个要求。</p>
<div class="links"><a href="shots.csv">选镜 CSV</a><a href="scores.csv">识别 CSV</a><a href="timing.csv">耗时 CSV</a><a href="source.json">原片索引</a></div>
<details><summary>抽样、计时与局限</summary>
<p>从 12 月 16 日制作的三款产品各自按固定种子 SHA-256 顺序取前 10。参考当时文案和花字制定画面需求。独立核对 12 帧参考图，对有疑义的位置查看大图。模型无法读取参考结果。两组素材描述打乱后先核对，再恢复组名。每款仅测一次，样本很短，不能推断所有品类或长片表现。</p>
<p>自主组每款用一张总览图同时看 10 条，每条前中后 3 帧。精看每秒 2 帧拼成图，数量由模型决定，可补看。对照组每条均匀取 10 帧分开发给模型，采用工作台画面分析提示词。两组最终使用相同的卖点要求，输入描述的详细程度不同。并发上限 3，单次上限 300 秒，按产品交替运行。准备支持图、原声识别、配音和渲染不计入。首次抽帧试运行遇到容器时长偏差，在发出任何模型请求前已停止。修正后按视频流时长计时。</p></details>
<nav><a href="#top">汇总</a>${names.map((n,i)=>'<a href="#p'+i+'">'+n+'</a>').join('')}<button id="filter" aria-pressed="false">只看未通过项</button></nav>
${products}
<script>const btn=document.getElementById('filter');function filter(flag){btn.setAttribute('aria-pressed',String(flag));btn.textContent=flag?'显示全部':'只看未通过项';for(const c of document.querySelectorAll('article'))c.hidden=flag&&c.dataset.problem==='0'}btn.onclick=()=>filter(btn.getAttribute('aria-pressed')!=='true');for(const a of document.querySelectorAll('a[href^="#M"]'))a.onclick=()=>filter(false)</script></body></html>`
fs.writeFileSync(dir+'results.html',html)

