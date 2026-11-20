import csv
import datetime
import hashlib
import html
import json
import statistics
from compare import OUT, MODEL, SYSTEM, COMMON, model_matches

ARMS={'frames':'抽帧','frames_audio':'抽帧＋原声','video':'整段视频＋原声'}
TARGETS={'hook_opening':'钩子','pain_opening':'痛点','promo_ending':'促销'}

def read(path):
    return json.loads(path.read_text(encoding='utf-8'))

def span(a,b):
    return f'{a:.2f}–{b:.2f}'

def agreement(a,b,ref):
    x,y=ref['inSec'],ref['outSec']
    return {'inDeltaSec':round(a-x,6),'outDeltaSec':round(b-y,6),
            'meanAbsoluteEndpointErrorSec':round((abs(a-x)+abs(b-y))/2,6),
            'extraBeforeReferenceSec':round(max(0,x-a),6),'extraAfterReferenceSec':round(max(0,b-y),6),
            'lostFromReferenceSec':round((y-x)-max(0,min(b,y)-max(a,x)),6)}

def main():
    samples=read(OUT/'samples.json');refs=read(OUT/'references.json')
    # Freeze script hashed UTF-8 text before Windows converted LF to CRLF.
    # Validate the same LF-normalized representation without changing the frozen file.
    digest=hashlib.sha256((OUT/'references.json').read_text(encoding='utf-8').encode()).hexdigest()
    assert digest==(OUT/'references.sha256').read_text().strip(), 'Reference file changed after freezing'
    index=read(OUT/'selected-results.json')
    chosen={(x['sampleId'],x['arm']):x for x in index}
    rows=[];detail=[]
    for s in samples:
        sid=s['sampleId'];ref=refs['samples'][sid];manual=(ref.get('humanSavedRanges') or [None])[0]
        d={'sampleId':sid,'label':s['label'],'filename':s['media']['displayName'],'durationSec':s['durationSec'],
           'videoPath':s['video']['path'].replace('\\','/'),'overviewPath':f'{sid}/overview.jpg',
           'videoStreamDurationSec':next(float(v['duration']) for v in s['sourceStreams'] if v['codec_type']=='video'),
           'manual':manual,'defaultRange':s['productionDefaultRange'],'reference':ref,'arms':{}}
        for arm in ARMS:
            selected=chosen.get((sid,arm),{})
            if not selected.get('selected'):
                d['arms'][arm]={'status':'unresolved','attempts':selected.get('attempts',[])};continue
            result=read(OUT/selected['selected'])
            assert model_matches(result) and result['status']=='ok'
            e=result['analysis']['effectiveRange']
            scores=agreement(e['inSec'],e['outSec'],manual) if manual else None
            d['arms'][arm]={'status':'ok','path':selected['selected'].replace('\\','/'),**result,'agreement':scores}
            row={'sampleId':sid,'arm':arm,'armName':ARMS[arm],'modelVersion':result['modelVersion'],
                 'inSec':e['inSec'],'outSec':e['outSec'],'confidence':e['confidence'],'rangeStatus':e['status'],
                 'manualInSec':manual['inSec'] if manual else None,'manualOutSec':manual['outSec'] if manual else None,
                 'inDeltaSec':scores['inDeltaSec'] if scores else None,'outDeltaSec':scores['outDeltaSec'] if scores else None,
                 'elapsedSec':result['elapsedSec'],
                 'inputTokens':(result.get('usage') or {}).get('promptTokenCount'),
                 'outputTokens':(result.get('usage') or {}).get('candidatesTokenCount'),
                 'totalTokens':(result.get('usage') or {}).get('totalTokenCount')}
            row.update({k:result['analysis']['targetDecisions'][k]['decision'] for k in TARGETS})
            rows.append(row)
        detail.append(d)
    aggregate={}
    for arm in ARMS:
        rr=[r for r in rows if r['arm']==arm]
        judged=[r for r in rr if r['manualInSec'] is not None]
        target={}
        for name in TARGETS:
            eligible=[r for r in rr if refs['samples'][r['sampleId']]['targets'][name] is not None]
            positives=[r for r in eligible if refs['samples'][r['sampleId']]['targets'][name]=='yes']
            negatives=[r for r in eligible if refs['samples'][r['sampleId']]['targets'][name]=='no']
            target[name]={'referencePositives':len(positives),'positiveHits':sum(r[name]=='yes' for r in positives),
                          'referenceNegatives':len(negatives),'falsePositives':sum(r[name]=='yes' for r in negatives),
                          'uncertain':sum(r[name]=='uncertain' for r in eligible),
                          'referenceMatches':sum(r[name]==refs['samples'][r['sampleId']]['targets'][name] for r in eligible),
                          'referenceCount':len(eligible)}
        aggregate[arm]={'completed':len(rr),'humanReferenceSampleCount':len(judged),
                        'meanAbsoluteEndpointErrorSec':round(statistics.mean([abs(r[k]) for r in judged for k in ['inDeltaSec','outDeltaSec']]),4) if judged else None,
                        'meanTailExtraSec':round(statistics.mean(max(0,r['outDeltaSec']) for r in judged),4) if judged else None,
                        'meanElapsedSec':round(statistics.mean(r['elapsedSec'] for r in rr),2) if rr else None,
                        'totalInputTokens':sum(r['inputTokens'] or 0 for r in rr),
                        'totalTokens':sum(r['totalTokens'] or 0 for r in rr),'classification':target}
    default_scores=[agreement(*d['defaultRange'],d['manual']) for d in detail if d['manual']]
    all_results=[{**read(p),'artifact':str(p.relative_to(OUT)).replace('\\','/')} for p in OUT.glob('S*/*.result.json')]
    mismatch=[{'sampleId':r['sampleId'],'arm':r['arm'],'modelVersion':r.get('modelVersion'),'artifact':r.get('artifact')} for r in all_results if r.get('modelVersion') and not model_matches(r)]
    repeats=[]
    repeat_index=OUT/'selected-results-repeat1.json'
    if repeat_index.exists():
        for selected in read(repeat_index):
            if not selected.get('selected'):continue
            result=read(OUT/selected['selected']);assert model_matches(result)
            first=next(d for d in detail if d['sampleId']==result['sampleId'])['arms'][result['arm']]
            a=first['analysis']['effectiveRange'];b=result['analysis']['effectiveRange']
            repeats.append({'sampleId':result['sampleId'],'arm':result['arm'],'firstRange':[a['inSec'],a['outSec']],
                            'repeatRange':[b['inSec'],b['outSec']],'inChangeSec':round(b['inSec']-a['inSec'],6),
                            'outChangeSec':round(b['outSec']-a['outSec'],6),'modelVersion':result['modelVersion'],
                            'path':selected['selected'].replace('\\','/'),'analysis':result['analysis']})
    summary={'createdAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'requestedModel':MODEL,
             'referenceSha256':digest,'referenceHashRepresentation':'UTF-8 with LF line endings','completed':len(rows),'planned':len(samples)*3,'aggregate':aggregate,
             'defaultTrimHumanAgreementMeanAbsoluteEndpointErrorSec':round(statistics.mean(x['meanAbsoluteEndpointErrorSec'] for x in default_scores),4),
             'mismatchedResponsesExcluded':mismatch,'allSavedInferenceResponses':len(all_results),
             'allSavedInferenceTokensIncludingExcludedAndRepeats':sum((r.get('usage') or {}).get('totalTokenCount',0) for r in all_results),
             'rows':rows,'samples':detail,'repeats':repeats}
    (OUT/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
    with (OUT/'comparison.csv').open('w',newline='',encoding='utf-8-sig') as f:
        writer=csv.DictWriter(f,fieldnames=list(rows[0]));writer.writeheader();writer.writerows(rows)
    (OUT/'experiment-prompt.md').write_text('# 本次对照实验完整公共提示词\n\n## System\n\n'+SYSTEM+'\n\n## User 公共部分\n\n'+COMMON+'\n\n各请求前缀含匿名编号、时长、输入方式；逐样本完整内容见对应 .request.json。参考答案、素材名称和旧标签不进入请求。\n',encoding='utf-8')
    write_markdown(summary)
    write_html(summary)
    print(json.dumps({'completed':len(rows),'repeats':len(repeats),'excludedVersions':len(mismatch),
                      'allSavedInferenceResponses':len(all_results),'outputs':['report.md','index.html','summary.json','comparison.csv']},ensure_ascii=False))

def write_markdown(data):
    lines=['# 实拍素材三种输入方式对照','',f'完成 {data["completed"]}/{data["planned"]} 组首轮对照。纳入结果的响应版本均为 gemini-3.8-flash；来自当前配置的第三方网关，依据服务回报字段核验，不是底层模型身份的独立证明。',
           '',f'已排除 {len(data["mismatchedResponsesExcluded"])} 条返回其他版本的响应，原始记录保留。选择规则为每个条件首个版本符合要求且 JSON 有效的响应，不按好坏挑选。',
           '', '## 本轮结论','',
           '声音明显补足了用途判断；整段视频在一条明显收机素材上优于抽帧，但还不能稳定产出符合人工剪辑选择的入点、出点。不能仅凭换成整段视频就取消人工校对。',
           '',
           '- S01：抽帧及抽帧加原声均保留到 9.02 秒，复测仍如此；整段视频首次给 7.75 秒、复测给 7.70 秒，并指出尾部上抬机位。已有人工出点是 7.04 秒，比模型更保守。',
           '- S02：整段视频首次认为全程平稳、给 8.72 秒，复测改为 7.80 秒，两个出点相差 0.92 秒。人工保存出点是 6.60 秒。模型仍无法稳定复现用户的舍弃尺度。',
           '- S01 加原声组两次把入点推到 5.00 秒，人工为 1.00 秒；声音对分类有用，但也会干扰正式拍摄起点判断。模型自报的 0.92–0.95 置信度不能当作可靠性保证。',
           '- 价格悬念、看完省三千这两个钩子，以及踩坑痛点，加入原声后都被识别；纯抽帧未命中这些明确参考正例。含声音的两种方式在这些用途标签上没有差别。',
           '- 所有组都没有把价格悬念误归促销；没有明确促销正例，无法评价促销召回能力。',
           '',
           '建议下一步将“用途理解”和“有效片段边界”拆开：用途判断纳入原声/可靠转写；边界先做视频粗定位，再对候选入点、出点前后做密集时间采样与运动变化复核，重点识别方向反转、抬机、加速和构图退出。该方案本轮未实现、未验证，不承诺已能减少多少人工。',
           '', '## 人工范围一致性（只有两条人工保存范围）','',
           '| 素材 | 人工保存 | 首尾各裁 1 秒 | 抽帧 | 抽帧＋原声 | 整段视频＋原声 |',
           '|---|---|---|---|---|---|']
    for d in data['samples']:
        if not d['manual']:continue
        cells=[d['sampleId'],span(d['manual']['inSec'],d['manual']['outSec']),span(*d['defaultRange'])]
        for arm in ARMS:
            result=d['arms'][arm]
            e=result.get('analysis',{}).get('effectiveRange')
            cells.append(span(e['inSec'],e['outSec']) if e else '未完成')
        lines.append('| '+' | '.join(cells)+' |')
    lines+=['','单位：原片秒数；出点排他。人工保存范围代表用户已有剪辑选择，不是每个运动突变时刻的精确标注。',
            '', '| 方式 | 与人工入点/出点平均绝对差 | 平均多保留的尾部 |', '|---|---:|---:|']
    lines.append(f'| 首尾各裁 1 秒 | {data["defaultTrimHumanAgreementMeanAbsoluteEndpointErrorSec"]:.2f} 秒 | — |')
    for arm,name in ARMS.items():
        m=data['aggregate'][arm]
        lines.append(f'| {name} | {m["meanAbsoluteEndpointErrorSec"]:.2f} 秒 | {m["meanTailExtraSec"]:.2f} 秒 |')
    lines+=['','平均绝对差仅有 4 个端点，不支持统计显著性或大规模准确率推断。人工范围外的部分也可能包含可用画面。',
            '', '## 钩子、痛点、促销','', '| 样本及原声依据 | 抽帧：钩子/痛点/促销 | 抽帧＋原声 | 整段视频＋原声 |', '|---|---|---|---|']
    for d in data['samples'][-3:]:
        cells=[d['sampleId']+' '+d['reference'].get('speechEvidence','')]
        for arm in ARMS:
            r=d['arms'][arm]
            cells.append(' / '.join({'yes':'是','no':'否','uncertain':'不确定'}[r['analysis']['targetDecisions'][k]['decision']] for k in TARGETS) if r['status']=='ok' else '未完成')
        lines.append('| '+' | '.join(cells)+' |')
    lines+=['', '分类参考来自实验前图片复核及已有 ASR，未经用户逐条确认。S06 的钩子和 S07 的促销有定义歧义，不作硬评分。本批没有明确限时优惠、成交价或购买号召的促销正例，不能据此声称测出了促销识别率。',
            '', '## 重复调用','']
    if data['repeats']:
        lines+=['同样输入、同样提示词复测一次，不合并平均成一个可用范围。','', '| 样本 | 方式 | 首轮 | 复测 |','|---|---|---|---|']
        for r in data['repeats']:
            lines.append(f'| {r["sampleId"]} | {ARMS[r["arm"]]} | {span(*r["firstRange"])} | {span(*r["repeatRange"])} |')
    else: lines.append('尚无符合版本要求的重复结果。')
    lines+=['','## 方法与限制','',
      '- A：复用当前抽帧算法，本批间隔均为 0.25 秒，每条 27–37 张；最长边 960 像素。',
      '- B：同样图片加完整原声 WAV，直接让模型听；没有提供已有 ASR 文字。音轨从 C 的视频解码并对齐零点，保留口令和闲聊。',
      '- C：完整时长的 540×960 H.264 视频，保留原帧率（50/60 fps）和声音；没有剪去开头/结尾、没有防抖、没有变速。服务端请求静态采样 4 fps，不能把完整上传理解成模型逐帧看了原始 50/60 fps。',
      '- 三组共用明确的“正式拍摄状态”提示词和分类定义。当前生产提示词不负责视觉边界，因此 A 只复用现有输入方式，不是原生产提示词的原样回放。temperature=0.2，maxOutputTokens=8192。',
      '- 七条为目的性选样；两条已有人工范围；其余画面参考仅为独立初步观察。S03 的门框开场可能是有意揭示，不能断言属于废片。',
      '- S03 的视频流约 8.94 秒、文件总长约 9.43 秒；S04 的视频流约 6.80 秒、文件总长约 7.29 秒。音轨比画面长，不能把文件尾部全算成有画面的有效素材。',
      '- 视频与独立图片的服务端压缩及 token 分配不同，本实验比较输入方式的实际效果，不能将差异全归因于连续运动理解。',
      '- 已核对 1 fps / 4 fps 的视频输入用量分别为 819 / 2601 token，参数会影响输入处理。网关的 countTokens 路径实际返回生成响应，因此不将它当作标准计数接口。',
      '- 没有修改生产配置、素材归类、人工范围或分析缓存；实验保存在独立目录。',
      '- 对照页验证限制：Playwright 启动受本机进程权限限制，内置浏览器拒绝 file 协议；没有绕过限制。只完成脚本语法、静态结构、数据一致性和媒体文件检查，没有完成真实浏览器播放验证。',
      '', '## 可复核文件','',
      '- [交互对照页](index.html)：原片播放器、各组范围播放、入点/出点前后对照、模型依据、复测结果。',
      '- [数据表](comparison.csv) · [完整结构化汇总](summary.json) · [固定参考](references.json) · [本次完整公共提示词](experiment-prompt.md)',
      '- 每条素材目录保留请求（已去掉凭据和媒体二进制）及响应正文、模型版本、耗时、用量；selected-results.json 记录纳入哪次响应。',
      '', '## 官方资料','',
      '视频输入默认仍进行服务端采样；本次显式指定 4 fps。参见 [Gemini 视频理解文档](https://aistudio.google.com/docs/video-understanding?generate-content=true#custom-frame-rate)。',
      '官方列出的 3.8 Flash 输入包含图片、音频、视频，参见 [模型说明](https://aistudio.google.com/docs/models/gemini-3.8-flash)。', '']
    (OUT/'report.md').write_text('\n'.join(lines),encoding='utf-8')

def write_html(data):
    payload=json.dumps(data,ensure_ascii=False).replace('<','\\u003c')
    page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>素材入点 / 出点对照</title>
<style>
:root{font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#24303d;background:#f4f3ef}*{box-sizing:border-box}body{margin:0}main{max-width:1440px;margin:auto;padding:36px 28px}h1{font-size:32px;line-height:1.25;margin:10px 0}h2{font-size:21px;margin:0 0 8px}h3{font-size:17px;margin:0 0 10px}.eyebrow{color:#526b64;font-size:12px;letter-spacing:2px}.intro{max-width:1000px}.note{background:#fff6dc;border-left:4px solid #ae7721;padding:14px 18px;margin:20px 0}.muted,small{color:#66727c}a{color:#0b6557}nav{display:flex;gap:10px;flex-wrap:wrap;margin:22px 0}nav a{background:#fff;padding:7px 13px;border:1px solid #d8ddd9;border-radius:5px;text-decoration:none}.sample{background:white;border:1px solid #d8ddd9;border-radius:9px;margin:24px 0;padding:24px;scroll-margin:15px}.layout{display:grid;grid-template-columns:260px 1fr;gap:25px}.preview video{width:100%;max-height:450px;background:#101820;border-radius:5px}.clock{font-variant-numeric:tabular-nums;text-align:center;margin:5px 0}.arms{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.arm{border:1px solid #dce1df;border-top:4px solid var(--arm);padding:16px;border-radius:5px}.range{font-size:24px;font-variant-numeric:tabular-nums;font-weight:650}.bar{height:9px;background:#edf0ed;position:relative;border-radius:4px;margin:12px 0}.bar i{position:absolute;display:block;height:9px;background:var(--arm)}.pills{display:flex;gap:6px;flex-wrap:wrap;margin:12px 0}.pill{font-size:12px;padding:3px 7px;background:#f0f2f0;border-radius:4px}.yes{background:#d6eee6;color:#195944}.uncertain{background:#fff0cd}.controls{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}button{font:inherit;font-size:13px;border:1px solid #bdc9c4;background:white;color:#234639;padding:6px 9px;border-radius:4px;cursor:pointer}button:hover{background:#edf6f1}.primary{background:#e0eee8}details{margin-top:10px}summary{cursor:pointer;color:#356356}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;background:#f5f6f4;padding:12px}table{width:100%;border-collapse:collapse;background:#fff;font-variant-numeric:tabular-nums}th,td{padding:10px 12px;border-bottom:1px solid #dce1df;text-align:left}.overflow{overflow-x:auto}.small{font-size:13px}.fact{margin:8px 0}.sources{margin:30px 0}p{margin:8px 0}@media(max-width:1100px){.layout{grid-template-columns:220px 1fr}.arms{grid-template-columns:1fr}.arm{display:block}}@media(max-width:640px){main{padding:20px 12px}.sample{padding:16px}.layout{grid-template-columns:1fr}.preview{max-width:300px}h1{font-size:26px}}
</style><main><div class="eyebrow">实拍素材 · 输入方式对照 · 2026.11.16</div><h1>看得懂产品，还要看得准收机。</h1><p class="intro">七条现有素材，比较抽帧、抽帧加原声、整段音视频。重点检查正式拍摄状态的起止，以及钩子、痛点、促销用途。下方可直接播放各组建议范围，并检查边界前后。</p><div id="overview"></div><nav id="nav"></nav><div id="samples"></div><section class="sources"><a href="report.md">完整说明</a> · <a href="comparison.csv">CSV 数据</a> · <a href="summary.json">完整结果</a> · <a href="experiment-prompt.md">完整实验提示词</a><p class="muted small">本页使用本地视频，不会在播放时上传素材。模型响应中显示的置信度是模型自报值，不代表经校准的准确率。</p></section></main>
<script>const DATA=__DATA__;
const names={frames:'抽帧',frames_audio:'抽帧＋原声',video:'整段视频＋原声'};const colors={frames:'#7a8b99',frames_audio:'#b17b43',video:'#297b68'};const targetNames={hook_opening:'钩子',pain_opening:'痛点',promo_ending:'促销'};const decision={yes:'是',no:'否',uncertain:'不确定'};
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const fmt=(a,b)=>Number(a).toFixed(2)+'–'+Number(b).toFixed(2)+' 秒';
const ma=Object.entries(DATA.aggregate).map(([k,v])=>`<tr><td>${names[k]}</td><td>${Number(v.meanAbsoluteEndpointErrorSec).toFixed(2)} 秒</td><td>${Number(v.meanTailExtraSec).toFixed(2)} 秒</td><td>${v.completed} / 7</td></tr>`).join('');
document.querySelector('#overview').innerHTML=`<div class="note">首轮纳入 ${DATA.completed}/${DATA.planned} 组，另复测 6 组。所有纳入响应的版本字段为 Gemini 3.8 Flash；排除了 ${DATA.mismatchedResponsesExcluded.length} 条其他版本响应。接口存在版本混用，已保留全部证据。只有两条素材有人工保存范围；本批没有明确促销正例。</div><p><b>本轮判断：</b>原声明显补足钩子、痛点识别；整段视频能抓到部分收机变化，边界仍不稳定。S01 视频两次出点为 7.75 / 7.70 秒，抽帧两次都保留到 9.02 秒；S02 视频两次出点相差 0.92 秒。</p><div class="overflow"><table><thead><tr><th>方式</th><th>与人工端点平均绝对差</th><th>平均多保留尾部</th><th>完成样本</th></tr></thead><tbody><tr><td>首尾各裁 1 秒参考</td><td>${DATA.defaultTrimHumanAgreementMeanAbsoluteEndpointErrorSec.toFixed(2)} 秒</td><td>—</td><td>2 条人工参考</td></tr>${ma}</tbody></table></div><p class="muted small">数值只衡量两条人工剪辑选择的一致性，不是总体准确率；人工范围之外不一定全是废片。三组使用同一份加强后的边界提示词，原声组直接听音频。视频服务端请求 4 fps。</p>`;
for(const s of DATA.samples){
document.querySelector('#nav').insertAdjacentHTML('beforeend',`<a href="#${s.sampleId}">${s.sampleId} ${esc(s.label.split('：')[0])}</a>`);
const section=document.createElement('section');section.className='sample';section.id=s.sampleId;
const arms=Object.entries(names).map(([k,n])=>{const r=s.arms[k];if(r.status!=='ok')return `<div class="arm"><h3>${n}</h3><p>未获得符合版本要求的结果。</p></div>`;const e=r.analysis.effectiveRange;const pills=Object.entries(targetNames).map(([t,label])=>`<span class="pill ${r.analysis.targetDecisions[t].decision}">${label}：${decision[r.analysis.targetDecisions[t].decision]}</span>`).join('');const repeat=DATA.repeats.find(x=>x.sampleId===s.sampleId&&x.arm===k);return `<article class="arm" style="--arm:${colors[k]}"><h3>${n}</h3><div class="range">${fmt(e.inSec,e.outSec)}</div><div class="bar"><i style="left:${e.inSec/s.durationSec*100}%;width:${(e.outSec-e.inSec)/s.durationSec*100}%"></i></div><div class="controls"><button class="primary" data-play="${e.inSec},${e.outSec}">播放有效片段</button><button data-play="${Math.max(0,e.inSec-1)},${Math.min(s.durationSec,e.inSec+1)}">检查入点 ±1 秒</button><button data-play="${Math.max(0,e.outSec-1)},${Math.min(s.durationSec,e.outSec+1)}">检查出点 ±1 秒</button></div><p class="small fact"><b>入点：</b>${esc(e.startEvidence)}</p><p class="small fact"><b>出点：</b>${esc(e.endEvidence)}</p><div class="pills">${pills}</div><p class="small muted">${esc(e.status)} · 自报置信度 ${e.confidence} · ${r.elapsedSec.toFixed(1)} 秒</p>${repeat?`<p class="small"><b>复测：</b>${fmt(...repeat.repeatRange)}</p><button data-play="${repeat.repeatRange.join(',')}">播放复测范围</button><a class="small" href="${esc(repeat.path)}"> 复测响应</a>`:''}<details><summary>台词与分类依据</summary><p class="small">${esc(r.analysis.speech.actualText||'未提供原声／未识别到台词')}</p>${Object.entries(targetNames).map(([t,label])=>`<p class="small"><b>${label}：</b>${esc(r.analysis.targetDecisions[t].evidence)}</p>`).join('')}</details><details><summary>完整分析与请求记录</summary><pre>${esc(JSON.stringify(r.analysis,null,2))}</pre><a href="${esc(r.path)}">响应记录</a> · <a href="${esc(r.path.replace('.result.json','.request.json'))}">请求提示词</a></details></article>`}).join('');
section.innerHTML=`<h2>${s.sampleId} · ${esc(s.label)}</h2><p class="muted small">${esc(s.filename)} · 文件 ${s.durationSec.toFixed(2)} 秒 / 画面 ${s.videoStreamDurationSec.toFixed(2)} 秒</p><div class="layout"><div class="preview"><video controls preload="metadata" playsinline src="${esc(s.videoPath)}"></video><div class="clock">0.00 秒</div><div class="controls"><button data-play="0,${s.durationSec}">播放完整原片</button><button data-play="${s.defaultRange.join(',')}">首尾各裁 1 秒</button>${s.manual?`<button data-play="${s.manual.inSec},${s.manual.outSec}">人工保存范围</button>`:''}</div>${s.manual?`<p><b>人工：</b>${fmt(s.manual.inSec,s.manual.outSec)}</p>`:'<p class="muted small">没有人工精确边界，仅作画面复核。</p>'}<p class="small">${esc(s.reference.cameraObservation)}</p><a class="small" href="${esc(s.overviewPath)}">查看抽帧总览</a></div><div class="arms">${arms}</div></div>`;
let stopAt=null;const video=section.querySelector('video');video.addEventListener('timeupdate',()=>{section.querySelector('.clock').textContent=video.currentTime.toFixed(2)+' 秒';if(stopAt!==null&&video.currentTime>=stopAt){video.pause();stopAt=null;}});section.querySelectorAll('[data-play]').forEach(b=>b.addEventListener('click',()=>{document.querySelectorAll('video').forEach(v=>{if(v!==video)v.pause()});const [a,z]=b.dataset.play.split(',').map(Number);stopAt=z;video.currentTime=a;video.play().catch(()=>{});}));document.querySelector('#samples').append(section);
}
</script></html>'''
    (OUT/'index.html').write_text(page.replace('__DATA__',payload),encoding='utf-8')

if __name__=='__main__':main()
