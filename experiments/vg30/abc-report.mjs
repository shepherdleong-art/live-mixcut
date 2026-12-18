import fs from 'node:fs'
import {dir,skus} from './multi-review.mjs'
import {stats,totals,shots,clips,arms} from './abc-stats.mjs'
const names=['A · 先描述','B · 自主分层','C · 卖点分图']
const products=['BS789 沙发','XM1R-A 餐桌','XX6A 床']
const e=t=>String(t??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const pct=(n,d)=>d?(100*n/d).toFixed(1)+'%':'—'
const rate=(n,d)=>n+' / '+d
const sec=n=>(n/1000).toFixed(1)+' 秒'
const clock=n=>Math.floor(Math.round(n/1000)/60)+' 分 '+String(Math.round(n/1000)%60).padStart(2,'0')+' 秒'
const tag=(good,s)=>'<b class="'+(good?'yes':'no')+'">'+e(s)+'</b>'
const table=(h,b)=>'<div class="scroll"><table><thead><tr>'+h.map(x=>'<th>'+e(x)+'</th>').join('')+'</tr></thead><tbody>'+b.map(r=>'<tr>'+r.map(x=>'<td>'+e(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
const summary=table(['实测项目',...names],[
 ['总等待',...totals.map(t=>clock(t.duration))],
 ['其中画面分析',...totals.map(t=>sec(t.vision))],
 ['其中最终选镜',...totals.map(t=>sec(t.choose))],
 ['公司网关请求数',...totals.map(t=>t.requests)],
 ['主体及动作通过',...totals.map(t=>rate(t.ok,30)+' · '+pct(t.ok,30))],
 ['关键动作通过',...totals.map(t=>rate(t.keyOK,t.keyCount))],
 ['已选主镜匹配率',...totals.map(t=>rate(t.hits,t.picked)+' · '+pct(t.hits,t.picked))],
 ['有素材的卖点覆盖率',...totals.map(t=>rate(t.hits,t.available)+' · '+pct(t.hits,t.available))],
 ['正确留空',...totals.map(t=>rate(t.empty,21-t.available))],
 ['正确选镜或留空',...totals.map(t=>rate(t.hits+t.empty,21)+' · '+pct(t.hits+t.empty,21))],
 ['错选 / 漏选',...totals.map(t=>t.wrong+' / '+t.miss)]
])
const groups=skus.map((sku,j)=>{const s=stats.filter(r=>r.sku===sku)
return [products[j],...s.map(t=>rate(t.hits,t.available)),...s.map(t=>sec(t.duration))]})
const video=id=>id?'<a href="video/'+id+'.mp4">'+id+' ▶</a>':'留空'
const strip=id=>{
 if(!id)return ''
 const c=clips.find(x=>x.id===id)
 return `<a href="video/${id}.mp4" title="播放 ${id}"><span class="strip" style="background-image:url(reference${Math.floor(c.i/5)+1}.jpg);background-position:center ${c.i%5*25}%"></span></a>`
}
const pass=r=>['命中','正确留空'].includes(r.check)
const shotsHTML=shots.map(s=>`<article data-sku="${s.sku}" data-diff="${new Set(arms.map(a=>s[a].check)).size>1}" data-bad="${!pass(s.c)}">
 <h3>${s.sku}　${s.p}　${e(s.goal)}</h3>
 <div class="cols">${arms.map((a,i)=>`<section><small>${names[i]}</small><p>${tag(pass(s[a]),s[a].check)}　${video(s[a].id)}</p>${strip(s[a].id)}<p>${e(s[a].reason)}</p></section>`).join('')}</div>
 <p class="verify"><strong>C 复核</strong>　${e(s.note)}</p>
 <details><summary>参考候选和上轮判分</summary><p>${e(s.previous)}</p><p>参考候选　${s.allowed.map(video).join('　')||'本组缺镜'}</p><p>C 在分析时记录过这一项的素材　${s.proposed.map(video).join('　')||'无'}</p></details>
 </article>`).join('')
const clipsHTML=clips.map(c=>`<article data-sku="${c.sku}" data-diff="${new Set(arms.map(a=>c[a].pass)).size>1}" data-bad="${!c.c.pass}">
 <h3>${c.sku}　${c.id}　<small>${c.key||'主体与场景'} · B ${c.deep?'精看':'仅初筛'}</small></h3>
 ${strip(c.id)}<p><strong>画面参考</strong>　${e(c.ref)}</p>
 <div class="cols">${arms.map((a,i)=>`<section><small>${names[i]}</small>　${tag(c[a].pass,c[a].pass?'通过':'未通过')}<p>${e(c[a].description)}</p><small>复核　${e(c[a].note)}</small></section>`).join('')}</div>
 <details><summary>查看 C 的卖点证据与 10 张输入</summary><p>${e(c.c.visible.map(v=>v.point+' '+v.reason).join(' / ')||'没有记录对应卖点')}</p><p>${e(c.c.caution)}</p>
 <div class="frames">${Array.from({length:10},(_,i)=>{const src=c.sku+'-guided/'+c.id+'-10/'+String(i+1).padStart(3,'0')+'.jpg';return '<a href="'+src+'"><img loading="lazy" src="'+src+'" alt="图 '+(i+1)+'"></a>'}).join('')}</div></details>
 </article>`).join('')
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>公司 DeepSeek · A/B/C 选镜对照</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:1220px;padding:24px;color:#16303c;background:#f3f6f4;font:16px/1.65 system-ui}h1,h2,h3{line-height:1.35}h2{margin-top:38px}h3{margin-top:0}a,.yes{color:#006650}.no{color:#aa3517}small{color:#4b606b;font-weight:450}table{border-collapse:collapse;background:white;width:100%;white-space:nowrap;font-variant-numeric:tabular-nums}th,td{padding:9px 13px;text-align:left;border-bottom:1px solid #d4dedd}th{background:#153942;color:white}.scroll{overflow:auto}.cols{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px}section{padding:10px 0}article{margin:15px 0;background:white;padding:18px;border-radius:8px;border:1px solid #d6e0e0}.verify{background:#e3f0ea;border-radius:6px;padding:12px}.links,nav{display:flex;align-items:center;gap:8px 16px;flex-wrap:wrap}nav{position:sticky;top:0;background:#f3f6f4;padding:10px 0;border-bottom:1px solid #c3cecb}button,select,summary{cursor:pointer;font:inherit}button,select{border-radius:5px;background:white;color:#123745;padding:4px 10px;border:1px solid #9eb2b0}button[aria-pressed=true]{color:white;background:#123745}.strip{display:block;aspect-ratio:1296/215;background-size:100% auto;background-repeat:no-repeat}.frames{display:grid;grid-template-columns:repeat(10,1fr);gap:3px}.frames img{width:100%}summary{padding:6px 0}#results{scroll-margin-top:140px}@media(max-width:740px){body{padding:12px}.cols{display:block}article{padding:12px}td,th{font-size:14px;padding:6px}.frames{grid-template-columns:repeat(5,1fr)}}
</style><body id="top">
<small>2026-12-18　/　公司 DeepSeek V4.1 Flash　/　沙发、餐桌、床</small>
<h1>什么时候告诉模型卖点？</h1>
<p>同一批 30 条原片、21 项画面要求。每款 10 条原片，7 个目标。先看整批等待时间，再检查选镜是否有画面依据。</p>
<div class="cols"><section><b>A · 先描述</b><br>逐条看 10 张，概述画面和动作。选镜时才提供卖点。</section><section><b>B · 自主分层</b><br>带着卖点看总览，自主精看 24 条，再选镜。</section><section><b>C · 卖点分图</b><br>带着卖点逐条看 10 张，记录证据，再选镜。与 A 的 300 张输入逐张比对一致。</section></div>
${summary}
<p class="verify"><strong>本轮结果</strong>　C 整批最快。相较 A，多覆盖 6 项，错选仍为 2 项。相较 B，多覆盖 1 项，三款里沙发组仍由 B 最快。C 的两处错选是把桌腿近景当作整体搭配、把床脚连接处当作床尾外侧圆角。</p>
<p>已选主镜匹配率只看实际给出的镜头。覆盖率以 15 项能在这批素材中找到证据的需求为分母。其余 6 项应留空。画面通过检查主体和关键行为，未评分毫秒级剪点。</p>
<h2>按产品核对覆盖与速度</h2>
${table(['产品','A 覆盖','B 覆盖','C 覆盖','A 用时','B 用时','C 用时'],groups)}
<details><summary>样本、时间和评分边界</summary><p>三组共用 720p 预览代理、卖点目标和参考候选。A、B 沿用此前实测，C 本轮运行。各组最多三个并行请求，同一款按实际等待计时，含抽帧、传输、重试和最后选镜，不含已备好的卖点、代理制作、语音和渲染。不同运行时段、网络和 COS 图片缓存都会影响耗时。</p>
<p>C 相对 A 在看图时提供本品卖点，并把可见证据及风险交给最终选镜。B 和 C 都能用这些信息，B 还改变了图像布局和筛选流程。每种只实测一次，不能将差距归因于单个因素。</p>
<p>沿用原先独立抽帧、画面参考及既有判分。按有无主体、主要行为和指定方向判定，附属细节单独说明。M1277 已在上轮大图核实为可用面料近景。床头侧面面板按能交代位置计，未验证供电功能。如果改为必须看清插孔，三组均会在这项正确留空，覆盖率分母从 15 改为 14，排序不变。点击图片可播放实验副本。</p></details>
<div class="links"><a href="abc-shots.csv">选镜 CSV</a><a href="abc-clips.csv">素材判分 CSV</a><a href="abc-timing.csv">计时 CSV</a><a href="abc-stats.json">汇总数据</a></div>
<h2>逐项复核</h2><nav><a href="#top">汇总</a><button id="shot" aria-pressed="true">选镜 21 项</button><button id="clip" aria-pressed="false">素材 30 条</button>
<select id="sku" aria-label="产品"><option value="">全部产品</option>${skus.map((s,j)=>'<option value="'+s+'">'+products[j]+'</option>').join('')}</select><select id="mode" aria-label="核对范围"><option value="">全部</option><option value="diff">三组判分有差异</option><option value="bad">C 未通过</option></select><span id="count"></span></nav>
<div id="results"><div id="shots">${shotsHTML}</div><div id="clips" hidden>${clipsHTML}</div></div>
<script>
const get=id=>document.getElementById(id)
let isClip=false
function refresh(){
 for(const id of ['shot','clip']){
 const active=(id==='clip')===isClip
 get(id).setAttribute('aria-pressed',String(active))
 get(id+'s').hidden=!active
 }
 let n=0
 for(const c of get(isClip?'clips':'shots').querySelectorAll('article')){
 const d=c.dataset,sku=get('sku').value,mode=get('mode').value
 c.hidden=!!((sku&&sku!==d.sku)||(mode&&d[mode]!=='true'))
 if(!c.hidden)n++
 }
 get('count').textContent='共 '+n+' 项'
}
for(const id of ['shot','clip'])get(id).onclick=()=>{isClip=id==='clip';refresh();get('results').scrollIntoView()}
get('mode').onchange=get('sku').onchange=refresh
refresh()
</script></body></html>`
fs.writeFileSync(dir+'abc-results.html',html)

