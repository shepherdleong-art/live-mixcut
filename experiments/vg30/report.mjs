import fs from 'node:fs'
import path from 'node:path'
const root=path.resolve('outputs/vg30')
const read=p=>JSON.parse(fs.readFileSync(root+'/'+p,'utf8'))
const sample=read('sample.json').map(s=>s.split('.')[0]),prep=read('prep.json'),local=read('local.json')
const ref=fs.readFileSync('.scratch/vg30/reference.tsv','utf8').trimEnd().split(/\r?\n/).slice(1).map(s=>s.split('\t'))
if(ref.length!==30||ref.some(([id],i)=>id!==sample[i]||id!==prep[i].id))throw Error('错位')
const sum=(items,fn)=>items.reduce((n,x)=>n+fn(x),0)
const summary={count:sample.length,duration:sum(prep,x=>x.us)/1e6,created:prep.filter(x=>x.method==='create').length,prepSeconds:sum(prep,x=>x.ms)/1000,
 fullFrames:sum(local,x=>sum(Object.values(x.frames),v=>v)),fullSeconds:sum(local,x=>x.allMs)/1000,gridSeconds:sum(local,x=>x.gridMs)/1000,
 fullMB:sum(local,x=>x.bytes)/1e6,gridMB:sum(local,x=>x.thumbnailBytes)/1e6}
console.log(summary)
const style='body{background:#f6f6f4;color:#192d35;font:16px/1.7 system-ui;margin:0 auto;max-width:1120px;padding:32px}h1,h2{line-height:1.3}h2{margin-top:2em}a{color:#08675f}aside{background:#e3f0eb;padding:16px}table{width:100%;border-collapse:collapse;margin:1em 0;background:white}td,th{padding:8px;text-align:left;border-bottom:1px solid #ddd}td:first-child{white-space:nowrap}summary{cursor:pointer;padding:10px;background:#e1e8ec}img{width:100%;display:block}details{margin:10px 0}small{color:#536572}'
const image=(name,label)=>'<details><summary>'+label+' · 点击展开</summary><a href="'+name+'.jpg"><img loading="lazy" alt="'+label+'" src="'+name+'.jpg"></a></details>'
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>VG1L-A · 30 条视觉对照</title><style>'+style+'</style><body><small>2026-12-17　/　VG1L-A　/　124 条中固定随机抽取 30 条</small><h1>三帧初筛能看见什么？</h1><aside>本地抽帧核对 · 尚未调用 DeepSeek。表内画面描述来自独立抽帧复核。分层初筛还要追加 12 条精看，不能仅用下表判断哪种方案更快或更准。</aside>'+
'<p>样本总时长 '+summary.duration+' 秒，共用 11 条已有代理，另在实验目录串行生成 '+summary.created+' 条。准备共耗时 '+summary.prepSeconds.toFixed(1)+' 秒。</p>'+
'<table><tr><th>本机准备阶段</th><th>画面输入</th><th>JPEG 大小</th><th>耗时</th></tr><tr><td>全量首轮</td><td>'+summary.fullFrames+' 张</td><td>'+summary.fullMB.toFixed(2)+' MB</td><td>'+summary.fullSeconds.toFixed(1)+' 秒</td></tr><tr><td>分层初筛</td><td>90 帧拼成 3 张</td><td>'+summary.gridMB.toFixed(2)+' MB</td><td>'+summary.gridSeconds.toFixed(1)+' 秒</td></tr></table>'+
'<p>三组各 10 条。两种方式均最多 3 条并发，累计各组实际用时，期间有部分代理转码及参考抽帧并行。此处只统计图片准备，未包含传输、模型推理、重试或声音处理。</p>'+
'<p><b>重点核对 B0018</b>　初筛三帧全都没拍到工作人员，密集图可以看到搬柜、反复推茶几。若把它当成纯空镜使用，可能剪入工作人员。</p>'+
[0,1,2].map(n=>'<h2>第 '+(n+1)+' 组</h2>'+image('grid'+(n+1),'三帧总览 · 每行两条素材')+[0,1].map(i=>image('reference'+(n*2+i+1),'独立核对 · 第 '+(i*5+1)+' 至 '+(i*5+5)+' 条，每条 12 帧')).join('')+
(n===0?image('B0018-extra','B0018 长片加密核对')+image('B0034-extra','B0034 长片加密核对'):'')+
'<table><tr><th>素材</th><th>秒数</th><th>全量帧数</th><th>独立画面参考</th><th>需核对动作</th></tr>'+ref.slice(10*n,10*n+10).map(([id,what,action],i)=>'<tr><td>'+id+'</td><td>'+prep[10*n+i].us/1e6+'</td><td>'+local[n].frames[id]+'</td><td>'+what+'</td><td>'+(action||'—')+'</td></tr>').join('')+'</table>').join('')+
'<small>抽样按 SHA-256（vg30-20261217: 加文件名）升序取前 30，无替换。参考来自抽帧观察，未逐帧标注，不用于判定毫秒级入出点。</small></body></html>'
fs.writeFileSync(root+'/review.html',html)

