"""Build a standalone explanation from the saved experiments; no model calls."""
import hashlib
import html
import json
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
BASE=ROOT/'outputs/verification'
LUNA=BASE/'luna-boundary-refinement'
GEMINI=BASE/'gemini-material-input-comparison'
DEST=BASE/'2026-11-16-素材分析测试逻辑.html'

def read(p):return json.loads(p.read_text(encoding='utf-8'))
def esc(s):return html.escape(str(s),quote=True)
def num(x,n=2):return str(Decimal(str(x)).quantize(Decimal(1).scaleb(-n),rounding=ROUND_HALF_UP))
def span(r):return f'{num(r[0])}–{num(r[1])}'

g=read(GEMINI/'summary.json')
l=read(LUNA/'summary.json')
t=read(LUNA/'trim-comparison.json')
a=read(LUNA/'speech-comparison.json')
samples={s['sampleId']:s for s in l['samples']}
speech={s['sampleId']:s for s in a['samples']}
trims={s['sampleId']:s for s in t['samples']}
assert len(samples)==7 and len(speech)==3
assert all(trims[s]['trialRangeSec'] is None for s in speech)

def timeline(sid):
    d=samples[sid];tr=trims[sid];duration=d['durationSec']
    x0=112;width=430
    rows=[('Luna 复核',d['first']['refinedRange'],'#9cb7ac'),('再裁一秒',tr['selectedRangeSec'],'#235a45'),('人工范围',d['manualRange'],'#b46142')]
    drawing=[f'<svg viewBox="0 0 680 205" role="img" aria-label="{sid} 的 Luna、再裁一秒和人工范围对照">',
             '<title>'+sid+' 保留范围比较，单位为原片秒数</title>']
    for index,(label,r,color) in enumerate(rows):
        y=33+index*51
        drawing.append(f'<text x="0" y="{y+14}" class="svg-label">{label}</text><rect x="{x0}" y="{y}" width="{width}" height="20" rx="3" fill="#e6e8e1"/>')
        x=x0+r[0]/duration*width;w=(r[1]-r[0])/duration*width
        drawing.append(f'<rect x="{x:.3f}" y="{y}" width="{w:.3f}" height="20" rx="3" fill="{color}"/><text x="{x0+width+16}" y="{y+14}" class="svg-number">{span(r)}</text>')
    for sec in [0,1,3,5,7,duration]:
        x=x0+sec/duration*width
        drawing.append(f'<line x1="{x:.3f}" x2="{x:.3f}" y1="166" y2="172" stroke="#9ea89f"/><text x="{x:.3f}" y="190" text-anchor="middle" class="svg-tick">{num(sec,0) if sec!=duration else num(sec)}</text>')
    drawing.append('</svg>')
    loss=tr['agreement']['trim']['lostManualSec']
    return f'<article class="timeline"><div class="timeline-title"><h3>{sid}</h3><span>尾部比人工少留 {num(loss)} 秒</span></div>'+''.join(drawing)+'</article>'

names={'S01':'PS289 · 尾部抬机回摆','S02':'PS289 · 人工裁短尾部','S03':'TDY236 · 门框开场','S04':'TDY236 · 连续运镜','S05':'PS866 / VO14 · 价格悬念','S06':'PS866 / VO1 · 踩坑痛点','S07':'PS866 / VO16 · 省钱承诺'}
range_rows=[]
for sid,d in samples.items():
    tr=trims[sid];oral=sid in speech
    route='ASR 口播取段' if oral else 'Luna 复核后，首尾再裁一秒'
    manual=span(d['manualRange']) if d['manualRange'] else '—'
    range_rows.append(f'<tr data-sample="{sid}"><td><strong>{sid}</strong><small>{esc(names[sid])}</small></td><td>{"口播" if oral else "非口播"}</td><td class="mono">{span(d["first"]["refinedRange"])}</td><td class="mono result">{span(tr["selectedRangeSec"])}</td><td>{route}</td><td class="mono">{manual}</td></tr>')

speech_rows=[]
for sid,s in speech.items():
    clean=s['cleaned'];removed=clean['removedHead']+clean['removedTail']
    speech_rows.append(f'<tr><td><strong>{sid}</strong></td><td>{esc(clean["text"])}</td><td class="mono">{span(s["spokenRangeSec"])}</td><td class="mono result">{span(s["selectedRangeSec"])}</td><td>{esc("、".join(removed)) if removed else "无口令，按台词去除等待"}</td></tr>')

metric_specs=[('原片首尾各裁一秒','原有参考规则',l['aggregate']['defaultTrim']['meanAbsoluteEndpointErrorSec']),
 ('Gemini：抽帧','首轮三路对照',g['aggregate']['frames']['meanAbsoluteEndpointErrorSec']),
 ('Gemini：抽帧＋原声','首轮三路对照',g['aggregate']['frames_audio']['meanAbsoluteEndpointErrorSec']),
 ('Gemini：整段视频＋原声','首轮三路对照',g['aggregate']['video']['meanAbsoluteEndpointErrorSec']),
 ('Luna：全片时序图粗定位','第二轮',l['aggregate']['coarse']['meanAbsoluteEndpointErrorSec']),
 ('Luna：密集复核后','第二轮',l['aggregate']['refined']['meanAbsoluteEndpointErrorSec']),
 ('Luna 复核后首尾再裁一秒','当前非口播试验',t['aggregate']['trim']['endpointMAESec'])]
metric_rows=''.join(f'<tr><td>{esc(name)}</td><td>{esc(stage)}</td><td class="mono {"result" if i==len(metric_specs)-1 else ""}">{num(value,4)} 秒</td></tr>' for i,(name,stage,value) in enumerate(metric_specs))
tags=['钩子开头','痛点开头','口播开头','氛围开头','卖点过程验证','体验过程验证','促销结尾','氛围结尾']
prompts=(LUNA/'experiment-prompts.md').read_text(encoding='utf-8')

page='''<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="2026年11月16日实拍素材分析实验：Luna时序图片与密集复核、ASR口播取段、非口播首尾一秒余量，以及七条素材的真实结果。">
<title>今日素材分析测试逻辑 · 2026.11.16</title>
<style>
:root{--paper:#f4f1e9;--white:#fffcf6;--ink:#263b32;--muted:#66776c;--line:#d3d9cd;--green:#235a45;--wash:#e7eee4;--rust:#b46142;--sand:#f2e5d6;--serif:"Noto Serif CJK SC","Source Han Serif SC","Songti SC","SimSun",serif;--sans:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif;--mono:"Cascadia Code","Consolas",monospace}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:85px}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.85 var(--sans)}a{color:var(--green);text-underline-offset:4px}a:hover{color:var(--rust)}a:focus-visible,summary:focus-visible{outline:3px solid var(--rust);outline-offset:5px}.skip{position:absolute;top:-70px;left:20px;padding:10px;background:var(--white);z-index:20}.skip:focus{top:10px}.wrap{width:min(1220px,calc(100% - 64px));margin:auto}.eyebrow{font-size:11px;letter-spacing:.16em;font-weight:700}.masthead{padding:21px 0 15px;display:flex;justify-content:space-between;border-bottom:1px solid var(--ink);gap:15px}.masthead a{text-decoration:none}.date{font-family:var(--mono);letter-spacing:.06em}.hero{display:grid;grid-template-columns:1fr 300px;gap:64px;padding:57px 0 46px;align-items:end}h1,h2,h3,p{margin:0}h1{font-family:var(--serif);font-weight:700;font-size:clamp(38px,4.7vw,58px);line-height:1.25;letter-spacing:-.035em;margin:16px 0 22px}h1 em{font-style:normal;color:var(--rust)}.lead{max-width:740px;font-size:18px;line-height:1.85}.stamp{background:var(--green);color:#f9f5e9;padding:25px 25px 24px;border-top:5px solid var(--rust)}.stamp .label{font-size:11px;letter-spacing:.1em;color:#c1d2c6}.stamp strong{display:block;font:700 22px/1.5 var(--serif);margin:10px 0 15px}.stamp p{font-size:13px;color:#e2e8dc}.stats{display:flex;gap:28px;margin-top:21px;padding-top:15px;border-top:1px solid #6b8b78}.stats b{font:27px var(--mono)}.stats small{display:block;font-size:10px;color:#d2decf;margin-top:3px}.nav{position:sticky;top:0;z-index:10;background:var(--paper);border-top:1px solid var(--line);border-bottom:1px solid var(--line)}.nav .wrap{display:flex;gap:28px;overflow:auto;scrollbar-width:thin;padding-block:13px}.nav a{font-size:12px;font-weight:700;text-decoration:none;white-space:nowrap}.nav a span{font-family:var(--mono);font-size:10px;color:var(--rust);margin-right:8px}main{padding-bottom:30px}section{padding:51px 0;border-bottom:1px solid var(--line)}.section-head{display:grid;grid-template-columns:74px 1fr;align-items:start;margin-bottom:25px}.section-no{font:40px/1 var(--mono);color:#a4b5a5}.section-head h2{font:700 29px/1.4 var(--serif);letter-spacing:-.02em}.section-head p{color:var(--muted);margin-top:8px;max-width:860px;font-size:14px}.priority{background:var(--wash);border-left:4px solid var(--green);padding:16px 22px;margin-bottom:22px}.priority strong{margin-right:12px}.branches{display:grid;grid-template-columns:1fr 1fr;gap:22px}.branch{background:var(--white);border:1px solid var(--line);padding:25px 27px}.branch .kicker{font:11px var(--mono);letter-spacing:.08em;color:var(--muted)}.branch h3{font:700 25px/1.5 var(--serif);margin:8px 0 13px}.branch p{font-size:14px}.branch ol{margin:17px 0;padding-left:22px}.branch li{margin:8px 0;padding-left:5px}.branch li::marker{font-family:var(--mono);color:var(--rust)}.branch .formula{display:block;font-family:var(--mono);font-size:14px;background:var(--wash);padding:13px 16px;margin-top:17px;line-height:1.8;border-left:3px solid var(--green)}.branch.speech{border-top:3px solid var(--rust)}.branch.visual{border-top:3px solid var(--green)}.rule-note{font-size:13px;color:var(--muted);margin-top:15px}.exception{margin-top:19px;padding-top:16px;border-top:1px dashed var(--line);font-size:13px}.badge{display:inline-block;vertical-align:middle;font:10px/1.7 var(--sans);padding:2px 7px;border:1px solid #a2b5a2;border-radius:2px;color:var(--green);white-space:nowrap;margin-right:6px}.badge.pending{color:#8b562f;border-color:#c9a78c;background:var(--sand)}.process{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--line);background:var(--white);margin:23px 0}.process article{padding:23px 20px;border-right:1px solid var(--line);position:relative}.process article:last-child{border-right:0}.process b{font:28px/1 var(--mono);color:var(--rust)}.process h3{font-size:16px;margin:12px 0 10px}.process p{font-size:13px;color:var(--muted)}.two-col{display:grid;grid-template-columns:1fr 1fr;gap:35px}.subhead{font:700 19px/1.5 var(--serif);margin-bottom:10px}.compact{margin:0;padding-left:20px;font-size:14px}.compact li{margin:7px 0}.callout{margin:22px 0 0;padding:17px 22px;background:var(--sand);border-left:3px solid var(--rust);font-size:14px}.callout b{color:#88472f}.caption{font-size:12px;line-height:1.8;color:var(--muted);margin-top:13px}.table-wrap{overflow-x:auto;border:1px solid var(--line);background:var(--white)}table{width:100%;border-collapse:collapse;line-height:1.6;font-size:13px}th{font-size:11px;letter-spacing:.03em;color:var(--muted);background:#eceee6;font-weight:600;text-align:left}th,td{padding:14px 16px;border-bottom:1px solid var(--line);vertical-align:middle}tbody tr:last-child td{border-bottom:0}td small{display:block;color:var(--muted);font-size:11px;margin-top:4px}td.result{color:var(--green);font-weight:700;background:#edf3e8}.mono{font-family:var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap}.timelines{display:grid;grid-template-columns:1fr 1fr;gap:22px;margin:25px 0}.timeline{border-top:2px solid var(--green);padding:18px 18px 0;background:var(--white)}.timeline-title{display:flex;justify-content:space-between;align-items:center;gap:10px}.timeline-title h3{font:23px var(--mono)}.timeline-title span{font-size:11px;color:var(--muted)}.timeline svg{display:block;width:100%;height:auto;margin-top:12px}.svg-label{font-family:var(--sans);fill:#334b3d;font-size:14px}.svg-number{font-family:var(--mono);fill:#334b3d;font-size:14px}.svg-tick{font-family:var(--mono);fill:#66776c;font-size:11px}.metric-banner{display:flex;align-items:baseline;gap:15px;padding:23px 0 9px}.metric-banner b{font:46px/1 var(--mono);letter-spacing:-.05em}.metric-banner .before{color:#8c9c90}.metric-banner .after{color:var(--green)}.metric-banner .arrow{color:var(--rust);font-size:26px}.metric-banner small{font-size:12px;color:var(--muted);margin-left:8px}.history{counter-reset:stage;list-style:none;padding:0;margin:0;border-top:1px solid var(--line)}.history li{display:grid;grid-template-columns:58px 230px 1fr;gap:20px;padding:23px 0;border-bottom:1px solid var(--line)}.history li::before{counter-increment:stage;content:"0" counter(stage);font:20px var(--mono);color:var(--rust);padding-top:4px}.history h3{font-size:16px;line-height:1.7}.history .text{font-size:14px;color:#526557}.history .stage-label{display:block;color:var(--muted);font-size:11px;font-weight:400;margin-top:5px}.tags{display:flex;gap:9px;flex-wrap:wrap;margin:18px 0 25px}.tags span{padding:5px 12px;border:1px solid #bdc9ba;font-size:12px;background:var(--white)}.principle{font:700 24px/1.6 var(--serif);max-width:900px;margin:14px 0 22px}.status-grid{display:grid;grid-template-columns:1fr 1fr;gap:28px}.status-box{border-top:3px solid var(--green);padding-top:17px}.status-box.pending{border-top-color:var(--rust)}.status-box h3{font:700 20px var(--serif);margin-bottom:15px}.source-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:var(--line);border:1px solid var(--line);margin:23px 0}.source-grid a{padding:18px 20px;background:var(--white);text-decoration:none;display:block}.source-grid strong{display:block;font-size:14px}.source-grid small{display:block;margin-top:5px;font-size:11px;color:var(--muted)}details{margin-top:20px;border-top:1px solid var(--line);padding-top:16px}summary{cursor:pointer;font-size:14px;font-weight:700;padding:6px 0}details p{margin-top:15px;font-size:13px;color:var(--muted)}pre{font:12px/1.9 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere;background:#e9eee3;padding:23px;max-height:580px;overflow:auto;margin-bottom:0}footer{display:flex;gap:24px;justify-content:space-between;padding:24px 0 36px;color:var(--muted);font-size:11px}footer p{max-width:730px}.spaced{margin-top:27px}
@media(min-width:1500px){.wrap{width:1220px}.hero{padding-top:70px;padding-bottom:57px}}@media(max-width:950px){.hero{grid-template-columns:1fr 260px;gap:28px}.process{grid-template-columns:1fr 1fr}.process article:nth-child(2){border-right:0}.process article:nth-child(-n+2){border-bottom:1px solid var(--line)}.timelines{grid-template-columns:1fr}.history li{grid-template-columns:45px 185px 1fr;gap:14px}.source-grid{grid-template-columns:1fr 1fr}}@media(max-width:680px){.wrap{width:calc(100% - 32px)}.hero{grid-template-columns:1fr;padding:30px 0;gap:25px}.hero h1{font-size:39px}.stamp{padding:20px}.stats{gap:35px}.lead{font-size:16px}.nav .wrap{gap:20px}.branches,.two-col,.status-grid{grid-template-columns:1fr;gap:20px}.branch{padding:22px}.section-head{grid-template-columns:48px 1fr}.section-head h2{font-size:25px}.section-no{font-size:30px}section{padding:35px 0}.history li{grid-template-columns:34px 1fr;gap:14px}.history .text{grid-column:2}.source-grid{grid-template-columns:1fr}.metric-banner{flex-wrap:wrap;gap:10px}.metric-banner small{width:100%;margin:2px 0 0}.metric-banner b{font-size:40px}th,td{padding:12px}table{min-width:650px}.process article{padding:17px 14px}.process b{font-size:24px}footer{display:block}footer p{margin-bottom:8px}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}@media print{html{scroll-behavior:auto}.wrap{width:100%;max-width:none}.nav,.skip{display:none}body{background:white;color:#17291f;font-size:10pt}.hero{padding:20px 0;gap:25px;grid-template-columns:1fr 240px}h1{font-size:32pt}.hero .lead{font-size:12pt}.stamp{color:#17291f;background:#edf1e8;border:1px solid #aab8aa}.stamp p,.stamp .label,.stats small{color:#334b3b}.stats{border-color:#aab8aa}section{padding:22px 0}.section-head h2{font-size:21pt}.table-wrap{overflow:visible}table{font-size:9pt;min-width:0}th,td{padding:8px}.branch,.timeline,.process article{break-inside:avoid}.process{grid-template-columns:1fr 1fr}.process article:nth-child(2){border-right:0}.process article:nth-child(-n+2){border-bottom:1px solid var(--line)}.history li{break-inside:avoid;grid-template-columns:35px 180px 1fr}.source-grid{grid-template-columns:1fr 1fr}.source-grid a{padding:12px}pre{max-height:none;font-size:8pt}.caption{font-size:9pt}footer{padding-bottom:0}a{text-decoration:none}}
</style>
</head>
<body>
<a class="skip" href="#main">跳到正文</a>
<header class="wrap">
  <div class="masthead"><span class="eyebrow">实拍混剪 · 素材分析实验记录</span><time class="date" datetime="2026-11-16">2026.11.16</time></div>
  <div class="hero">
    <div><p class="eyebrow">今天测试的逻辑</p><h1>先分口播与画面，<br>再决定<em>从哪用到哪。</em></h1><p class="lead">口播沿用 ASR 取段。非口播先由 Luna 看连续画面、密集复核切点；没有明确拍摄口令时，再在复核范围内首尾各裁一秒。</p></div>
    <aside class="stamp" aria-label="当前状态"><p class="label">当前状态</p><strong>试验逻辑已整理<br>尚未切换正式软件</strong><p>本文记录实际做过的测试、用户确认的取法，以及仍缺少证据的分支。</p><div class="stats"><div><b>7</b><small>同批素材</small></div><div><b>2</b><small>人工范围参考</small></div><div><b>3</b><small>ASR 口播</small></div></div></aside>
  </div>
</header>
<nav class="nav" aria-label="本页导航"><div class="wrap"><a href="#rules"><span>01</span>当前规则</a><a href="#vision"><span>02</span>画面复核</a><a href="#speech"><span>03</span>口播取段</a><a href="#tests"><span>04</span>测试经过</a><a href="#results"><span>05</span>结果对照</a><a href="#usage"><span>06</span>用途归类</a><a href="#limits"><span>07</span>适用边界</a></div></nav>
<main id="main" class="wrap">
<section id="rules">
  <div class="section-head"><span class="section-no">01</span><div><h2>当前试验采用什么规则</h2><p>先确定镜头是不是口播。有没有“321”或“OK”，不能代替这一步。</p></div></div>
  <div class="priority"><strong>人工范围优先</strong>已有人工设置仍按人工取用。下方自动范围只作建议；本次实验把人工范围用于评分，没有覆盖原记录。</div>
  <div class="branches">
    <article class="branch speech"><span class="kicker">分支 A · 口播镜头</span><h3>沿用 ASR，不额外砍一秒</h3><p>真人对镜说话，按实际原声决定从哪里开始、在哪里结束。</p><ol><li>复用已有 ASR 文字和词级时间。</li><li>清掉拍摄倒数与尾部口令，保留真正台词。</li><li>台词首尾各留 0.2 秒，余量不能伸进口令。</li></ol><div class="formula">正式台词起点 − 0.2 秒<br>正式台词终点 ＋ 0.2 秒</div><p class="rule-note"><strong>所有口播都不叠加一秒裁切。</strong>即使没有开停口令，也继续沿用 ASR。Luna 的画面结果用于检查冲突，不把等待段加回来。</p></article>
    <article class="branch visual"><span class="kicker">分支 B · 无明确口令的非口播镜头</span><h3>Luna 复核后，再裁首尾</h3><p>产品展示、使用过程等镜头，重点识别找构图与拍完后的收机。</p><ol><li>用覆盖全片的时序图片粗定位。</li><li>对入点、出点附近做密集复核。</li><li>确认没有明确拍摄口令后，首尾各再裁一秒。</li></ol><div class="formula">最终入点 = Luna 复核入点 ＋ 1 秒<br>最终出点 = Luna 复核出点 − 1 秒</div><p class="rule-note">这一步相对 <strong>Luna 复核范围</strong>计算。它是后处理，不要求模型在看画面时提前套用一秒规则。</p></article>
  </div>
  <div class="exception"><span class="badge pending">本批组合未测</span><strong>非口播有明确拍摄口令：</strong>现有规则以开拍口令结束处、停拍口令开始处确定对应端，不叠加一秒。本轮四条非口播均无明确口令；有口令、仅一端有口令时与新 Luna 流程如何组合，需单独验证。</div>
</section>
<section id="vision">
  <div class="section-head"><span class="section-no">02</span><div><h2>Luna 怎样判断画面是否真正可用</h2><p>目标是识别正式拍摄状态的建立和退出。沙发仍然在画面里，只能说明主体可见。</p></div></div>
  <div class="process"><article><b>01</b><h3>全片粗定位</h3><p>每秒 4 张图片，覆盖全片，按原片时间排序。先看开头、中段、结尾的变化。</p></article><article><b>02</b><h3>选复核窗口</h3><p>候选切点前后各 1.5 秒，同时覆盖原片最前、最后 3 秒，取并集。</p></article><article><b>03</b><h3>密集检查两端</h3><p>提高到每秒 10 张，分别判断入点与出点；补少量中段图片作参照。</p></article><article><b>04</b><h3>输出范围与依据</h3><p>指出边界前后的帧号、时间与变化；再由本地规则计算首尾一秒裁切。</p></article></div>
  <div class="two-col"><div><h3 class="subhead">要排除的变化</h3><ul class="compact"><li>开头：调机位、试探摇晃、找构图、调整水平、等待就位。</li><li>结尾：拍完松手、突然抬机或下沉、反向回摆、加速甩动、原构图退出。</li><li>即使主体还在、某一帧仍清楚，也要结合前后运动判断。</li></ul></div><div><h3 class="subhead">要保留的正常状态</h3><ul class="compact"><li>有意且连贯的推、拉、摇、移与正式表演。</li><li>构图已经成立的静止展示、正常起幅和落幅。</li><li>画外闲聊、沉默或普通“好／OK”，不能单独决定非口播的起止。</li></ul></div></div>
  <div class="callout"><b>这次 Luna 实际读取的是时序图片。</b>现有接口的原生视频试请求没有读到视频。用户确认后，改用全片时序图＋密集复核；同时附已有 ASR 转写，Luna 没有直接听音轨。</div>
  <details><summary>展开复核细节</summary><p>密集阶段同时提供相邻图片的全局运动估计：平移、旋转、缩放和拟合可靠性。它们只作辅助测量，不用一个速度阈值直接判废片。粗定位为 4 fps，复核为 10 fps；改善来自更多图片、运动测量与独立判断的组合。</p><p>入点、出点分别复核，不把粗定位答案或人工范围告诉模型；但复核窗口由粗定位选择，因此不能称为完全盲测。10 fps 对应约 0.1 秒采样步长，不代表原始逐帧精度。所有范围以真实视频流时长为上限，避免把较长音轨的尾部算成画面。</p></details>
</section>
<section id="speech">
  <div class="section-head"><span class="section-no">03</span><div><h2>口播复用之前做得好的 ASR 逻辑</h2><p>使用已有清洗和范围函数，按演员实际说的话取段。无需让视觉模型重新猜台词从哪开始。</p></div></div>
  <div class="two-col"><div><h3 class="subhead">清洗与时间余量</h3><ul class="compact"><li>识别开头的“三二一开始”等倒数，去掉尾部独立口令。</li><li>计划台词只用于避免误删正常台词，不替换实际转写。</li><li>以清洗后首字开始、末字结束为中心，各留 0.2 秒。</li><li>余量夹在已剔除口令与原片边界以内。</li></ul></div><div><h3 class="subhead">这次为什么要接回它</h3><p>上轮 Luna 实验只附了原始转写，没有执行已有的清洗和取段计算。结果 S05、S07 因画面稳定，被重新纳入倒数或等待。</p><p class="spaced">接回原规则后，三条范围均完整包含缓存 ASR 的正式台词，且落在 Luna 判断的画面范围内。</p></div></div>
  <div class="table-wrap spaced"><table><thead><tr><th>素材</th><th>清洗后的实际台词</th><th>台词起止</th><th>含余量的范围</th><th>清洗内容</th></tr></thead><tbody>__SPEECH_ROWS__</tbody></table></div>
  <p class="caption">单位为原片秒数。这里验证的是已有 ASR 词级时间的完整覆盖，三条口播没有独立人工切点。S07 即使没有口令，也按台词时间去掉等待。口播只当静音画面重复使用属于另一使用场景，今天未新增测试。</p>
</section>
<section id="tests">
  <div class="section-head"><span class="section-no">04</span><div><h2>今天的测试如何走到这一步</h2><p>同一批七条素材逐步对照。成功与失败都保留，后续计算复用已完成的结果。</p></div></div>
  <ol class="history"><li><h3>三种输入方式对照<span class="stage-label">Gemini 3.8 Flash · 21 组首轮</span></h3><div class="text">比较抽帧、抽帧＋完整原声、整段视频＋原声。声音补足了钩子与痛点判断；视频在 S01 发现尾部抬机，但 S02 两次出点相差 0.92 秒，尚不能稳定复现人工舍弃尺度。</div></li><li><h3>全片粗定位＋密集复核<span class="stage-label">Luna · 7 条首轮＋2 条完整复测</span></h3><div class="text">接口未读到原生视频，改用全程时序图片。密集复核后，S01 出点由 8.25 提前到 7.80 秒，S02 由 8.62 提前到 7.55 秒；开头仍都判为 0 秒。</div></li><li><h3>口播接回原 ASR 规则<span class="stage-label">复用旧函数与缓存 · 无新增模型调用</span></h3><div class="text">用正式台词起止前后各 0.2 秒取段，清掉倒数与尾部口令。S05、S06、S07 分别得到 2.51–6.31、2.08–5.12、1.64–5.40 秒。</div></li><li><h3>无口令非口播再裁一秒<span class="stage-label">用户提出的后处理 · 无新增模型调用</span></h3><div class="text">在 Luna 复核范围内，入点加 1 秒、出点减 1 秒。仅 S01–S04 参加；用户明确口播不用砍，S05–S07 全部保留 ASR 结果。</div></li></ol>
  <details><summary>三路输入对照的条件</summary><p>抽帧组复用现有每 0.25 秒一张的输入；抽帧＋原声组附完整 WAV，由模型读取音频，没有提供 ASR 文本。整段视频组使用完整时长的 540×960 代理并保留声音，请求中设置 4 fps 视频采样；完整上传不代表模型逐帧看了原始 50/60 fps。</p><p>三组使用相同的实验任务提示词。抽帧组复用了输入方式，但不是当前生产提示词的原样回放。纳入首轮结果 21 条、另有 6 次复测；3 条返回其他模型版本的响应被排除。模型身份按当前网关报告的别名记录，未独立验证底层权重。</p></details>
</section>
<section id="results">
  <div class="section-head"><span class="section-no">05</span><div><h2>最终试验范围与人工选择有多接近</h2><p>只有 S01、S02 有既有人工范围。先看具体差异，再看平均数字。</p></div></div>
  <div class="metric-banner"><b class="before">__BEFORE__</b><span class="arrow">→</span><b class="after">__AFTER__<span style="font-size:20px;letter-spacing:0"> 秒</span></b><small>两条素材 · 四个端点 · 平均绝对差</small></div>
  <p>首尾各再裁一秒后，两条入点都与人工一致。S01 结尾比人工少留 0.24 秒，S02 少留 0.05 秒。</p>
  <div class="timelines">__TIMELINES__</div>
  <div class="table-wrap"><table><thead><tr><th>样本</th><th>类型</th><th>Luna 密集复核</th><th>本轮最终建议</th><th>采用规则</th><th>已有人工范围</th></tr></thead><tbody>__RANGE_ROWS__</tbody></table></div>
  <p class="caption">单位为原片秒数，出点排他。表中的“最终建议”是实验产物，未写回素材记录。S03、S04 没有人工范围，额外裁掉两秒可能舍弃正常运镜，不能仅凭更短认定更准确。</p>
  <details><summary>展开各阶段的平均端点差与复测</summary><div class="table-wrap spaced"><table><thead><tr><th>方式</th><th>所属阶段</th><th>两端平均绝对差</th></tr></thead><tbody>__METRIC_ROWS__</tbody></table></div><p>计算方式为两条素材的入点、出点与人工对应时间之差的绝对值，共四项取平均。跨阶段同时改变了模型、输入形式或任务设计，这张表只作历史对照。</p><p>复用 Luna 的完整复测结果再裁一秒，S01 为 1.00–6.80，S02 为 1.00–6.50 秒，平均差 0.0850 秒。一秒规则是在看过前轮结果后提出的，今天的样本不属于独立留出集。</p></details>
</section>
<section id="usage">
  <div class="section-head"><span class="section-no">06</span><div><h2>用途归类与有效片段分开判断</h2><p>用途回答“适合放在广告的什么位置”，有效片段回答“这段原片从哪里开始可用、到哪里结束”。</p></div></div>
  <p class="principle">理解钩子、痛点和促销，需要读到它们的实际表达；单看家具画面，常常没有足够依据。</p>
  <div class="tags" aria-label="现有八类素材文件夹">__TAGS__</div>
  <div class="two-col"><div><h3 class="subhead">首轮分类测试实际看到的提升</h3><ul class="compact"><li>两条明确钩子参考：纯抽帧未命中；含声音的两种输入均命中。</li><li>一条踩坑痛点参考：纯抽帧未命中；加入声音后命中。</li><li>“猜多少钱”和泛泛省钱承诺，没有被直接当成促销。</li></ul></div><div><h3 class="subhead">不能从这些结果推出的结论</h3><ul class="compact"><li>本批没有明确促销正例，尚不能评价促销召回能力。</li><li>分类参考基于实验前画面观察与已有 ASR，未获用户逐条确认。</li><li>后续 Luna 试验只测切点，没有重新测这八类用途。</li></ul></div></div>
  <p class="caption">用途识别需要保留声音信息。后续若改为向分类模型提供 ASR 转写，仍应单独验证；今天 Gemini 的“加原声”组读取的是音频，不能把两者写成同一个已完成实验。</p>
</section>
<section id="limits">
  <div class="section-head"><span class="section-no">07</span><div><h2>哪些已经验证，哪些还不能当定论</h2><p>这是一份可复核的试验说明，后续接入软件时应沿用这些边界。</p></div></div>
  <div class="status-grid"><article class="status-box"><h3>已有证据</h3><ul class="compact"><li>Luna 两阶段视觉流程完成七条首轮与两条完整复测。</li><li>三条口播复用原清洗规则，按已有 ASR 检查没有截断正式台词。</li><li>四条无口令非口播完成额外首尾一秒计算与实际片段导出。</li><li>当前 23 个对照片段通过时长检查与完整解码；原片和人工记录保持原样。</li></ul></article><article class="status-box pending"><h3>仍需补充样本</h3><ul class="compact"><li>只有两条人工范围，不能宣称总体准确率或普遍达到 0.07 秒精度。</li><li>缺少独立标定的“开头连续乱晃数秒”正例，也缺少明确促销正例。</li><li>有口令非口播、仅一端有口令、ASR 失败和极短镜头与新流程的组合尚未实测。</li><li>模型有时间已裁短但标签仍写 keep_edge 的情况，接入时应核验时间与标签的一致性。</li></ul></article></div>
  <div class="callout"><b>范围底线：</b>不得越过真实视频流时长；至少保留 13 个完整的 25 fps 输出帧。不足时标记需要人工设置，不能静默退回整段。人工范围仍优先于分析建议。</div>
  <p class="caption">当前正式软件仍使用已有“人工优先、明确口令优先、缺失端按原片裁一秒”的政策；今天的新实验把非口播的一秒偏移放在 Luna 复核之后。本文完成整理，不代表已部署这一变更。</p>
</section>
<section id="sources">
  <div class="section-head"><span class="section-no">↗</span><div><h2>打开原始对照与依据</h2><p>这页的正文和图表均在单个 HTML 内，可离线阅读；以下链接指向项目内已保存的实验记录。</p></div></div>
  <div class="source-grid"><a href="luna-boundary-refinement/index.html"><strong>当前视频对照页 ↗</strong><small>Luna、ASR、一秒裁切与人工片段</small></a><a href="luna-boundary-refinement/trim-report.md"><strong>首尾一秒试验报告 ↗</strong><small>四条非口播与两条人工参考</small></a><a href="luna-boundary-refinement/speech-report.md"><strong>ASR 口播取段报告 ↗</strong><small>旧清洗规则与三条口播范围</small></a><a href="gemini-material-input-comparison/index.html"><strong>Gemini 三路输入对照 ↗</strong><small>抽帧、抽帧＋原声、整段视频</small></a><a href="gemini-material-input-comparison/experiment-prompt.md"><strong>三路对照完整提示词 ↗</strong><small>正式拍摄状态与八类用途定义</small></a><a href="luna-boundary-refinement/validation.json"><strong>产物校验记录 ↗</strong><small>数据、来源、口播排除与预览检查</small></a></div>
  <details><summary>展开 Luna 完整公共提示词与输出结构</summary><p>这是原始两阶段视觉实验使用的提示词。它不要求模型自行裁一秒；后续的一秒规则由程序在模型结果之外计算。每次请求的样本转写、运动测量和图片清单另保存在相应 request.json 中。</p><pre>__PROMPTS__</pre></details>
  <details><summary>实现对应位置</summary><p><code>cleanSourceSpeech</code> 负责原声清洗，<code>formulaSpeechCacheRange</code> 负责台词余量与口令边界。非口播额外一秒来自本次独立实验脚本；正式生产规则尚未改动。</p><p><a href="../../lib/live-mixcut/source-speech-clean.ts">原声清洗代码</a> · <a href="../../lib/live-mixcut/formula/speech-cache.ts">口播范围代码</a> · <a href="luna-boundary-refinement/summary.json">Luna 结构化汇总</a> · <a href="luna-boundary-refinement/trim-comparison.json">一秒裁切完整数据</a></p></details>
</section>
</main>
<footer class="wrap"><p>资料日期：2026 年 11 月 16 日 · 本页仅整理已保存实验。模型名称按接口别名记录；未新增模型调用、转写或正式软件变更。</p><p>单文件说明 · 适配手机与打印</p></footer>
</body></html>'''

replacements={'__SPEECH_ROWS__':''.join(speech_rows),'__TIMELINES__':timeline('S01')+timeline('S02'),
    '__RANGE_ROWS__':''.join(range_rows),'__METRIC_ROWS__':metric_rows,'__TAGS__':''.join('<span>'+tag+'</span>' for tag in tags),
    '__PROMPTS__':esc(prompts),'__BEFORE__':num(t['aggregate']['luna']['endpointMAESec']),
    '__AFTER__':num(t['aggregate']['trim']['endpointMAESec'])}
for key,value in replacements.items():page=page.replace(key,value)
assert not any(key in page for key in replacements)
DEST.write_text(page,encoding='utf-8')

manifest={'html':str(DEST),'date':'2026-11-16','sourceFiles':{str(p.relative_to(ROOT)).replace('\\','/'):hashlib.sha256(p.read_bytes()).hexdigest()
 for p in [GEMINI/'summary.json',LUNA/'summary.json',LUNA/'trim-comparison.json',LUNA/'speech-comparison.json',LUNA/'experiment-prompts.md']},
 'finalRanges':{sid:trims[sid]['selectedRangeSec'] for sid in samples},
 'scope':'Single-file documentation of completed experiments; no production change',
 'speechExcludedFromExtraTrim':True,'htmlSha256':hashlib.sha256(DEST.read_bytes()).hexdigest()}
(Path(__file__).parent/'logic-page-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({'html':str(DEST),'bytes':DEST.stat().st_size,'samples':len(samples),'sources':len(manifest['sourceFiles'])},ensure_ascii=False))
