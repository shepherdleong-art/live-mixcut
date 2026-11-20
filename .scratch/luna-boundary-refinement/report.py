import argparse
import concurrent.futures
import csv
import datetime
import html
import json
import pathlib
import statistics
import subprocess
from decimal import Decimal, ROUND_HALF_UP
from probe import ROOT, PREV, OUT
from run import SYSTEM, RULES, COARSE_SCHEMA, REVIEW_SCHEMA

FFMPEG=ROOT/'node_modules/ffmpeg-static/ffmpeg.exe'
FFPROBE=ROOT/'node_modules/@ffprobe-installer/win32-x64/ffprobe.exe'

def read(p):return json.loads(p.read_text(encoding='utf-8'))
def write(p,data):p.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
def num(value,places=2):return str(Decimal(str(value)).quantize(Decimal(1).scaleb(-places),rounding=ROUND_HALF_UP))
def fmt(r):return f'{num(r[0])}–{num(r[1])}' if r else '未完成'
def esc(value):return html.escape(str(value or ''))

OBSERVED_ISSUES={
    'S03':'出点时间被提前，但 decision 返回 keep_edge；时间与决定标签不一致。门框开场是否该保留仍没有人工定论。',
    'S04':'连续运镜对照也被裁掉末尾约 0.30 秒。后验查看画面确有细微变化，但没有人工范围，不能据此认定裁得正确或误裁。',
    'S05':'入点从粗定位的 2.50 秒退回 0.70 秒，把倒数、“开始”和等待重新纳入；模型将镜头稳定误当成正式口播已经开始。出点还保留转写中的“好、OK”，未区分内容结束与收表演。',
    'S06':'入点约 2 秒基本保持一致，但出点理由仍考虑保护转写中的“OK”尾音，现场口令与正式内容的区分存在风险。没有人工范围可定量评分。',
    'S07':'入点从粗定位的 1.50 秒退回 0 秒，把表演启动前的等待重新纳入；画面稳定不等于口播可用。出点时间与 keep_edge 标签也不一致。'
}

def findings(data):
    agg=data['aggregate'];c=agg['coarse'];r=agg['refined'];base=agg['defaultTrim']
    return [
        '尾部识别有进步，但这套流程目前仍不能可靠代替人工校对。',
        f'两条有人工范围的素材中，首轮复核把平均多保留尾部从 {num(c["extraTailSec"],3)} 秒降至 {num(r["extraTailSec"],3)} 秒；两条开头仍从 0 秒保留，均比人工提前 1 秒。',
        '各重复完整流程一次后，S01 出点仍是 7.80 秒，S02 从 7.55 秒变成 7.50 秒；这是两条样本的一次复测，稳定不代表已经切准。10 fps 不能把 0.05 秒差异解释为逐帧精度。',
        '复核也出现退步：S05 的入点从 2.50 秒退回 0.70 秒，S07 从 1.50 秒退回 0 秒，重新保留倒数或表演前等待。这是定性失败案例，没有为它们伪造人工切点。',
        f'仅按这两条已有人工选择计算，首轮两端平均绝对差由 {num(c["meanAbsoluteEndpointErrorSec"],4)} 秒降至 {num(r["meanAbsoluteEndpointErrorSec"],4)} 秒，仍高于首尾各裁 1 秒的 {num(base["meanAbsoluteEndpointErrorSec"],4)} 秒。现有人工范围不是精确的物理转折真值，不能把上述数值当总体准确率。',
        '下一轮值得验证的改法是分别判定“相机是否稳定”和“口播/表演是否正式开始及结束”，再组合成有效范围；不能仅凭稳定构图覆盖已识别出的倒数和等待。本轮没有用这批结果反向调提示词后重跑。'
    ]

def score(r,ref):
    a,b=r;x,y=ref
    return {'inDeltaSec':round(a-x,5),'outDeltaSec':round(b-y,5),
            'inAbsoluteErrorSec':round(abs(a-x),5),'outAbsoluteErrorSec':round(abs(b-y),5),
            'meanAbsoluteEndpointErrorSec':round((abs(a-x)+abs(b-y))/2,5),
            'extraHeadSec':round(max(0,x-a),5),'extraTailSec':round(max(0,b-y),5),
            'lostFromManualSec':round((y-x)-max(0,min(b,y)-max(a,x)),5)}

def load_selection(sid,repeat=0):
    path=OUT/sid/('selected'+(f'-repeat{repeat}' if repeat else '')+'.json')
    if not path.exists():return None
    selected=read(path)
    if selected.get('status')!='ok':return {'status':selected['status'],'selected':selected}
    c=read(OUT/selected['coarse']);i=read(OUT/selected['review_in']);o=read(OUT/selected['review_out'])
    return {'status':'ok','selected':selected,'coarse':c,'reviewIn':i,'reviewOut':o,
            'coarseRange':[c['analysis']['range']['inSec'],c['analysis']['range']['outSec']],
            'refinedRange':[selected['range']['inSec'],selected['range']['outSec']],
            'uncertain':i['analysis']['boundary']['decision']=='uncertain' or o['analysis']['boundary']['decision']=='uncertain'}

def clip(sample,kind,r):
    sid=sample['sampleId'];file=OUT/sid/f'preview-{kind}.mp4';source=PREV/sid/'full-video.mp4'
    marker=OUT/sid/f'preview-{kind}.json'
    identity={'rangeSec':r,'source':str(source)}
    if not file.exists() or not marker.exists() or read(marker).get('identity')!=identity:
        args=[str(FFMPEG),'-hide_banner','-loglevel','error','-ss',str(r[0]),'-i',str(source),'-t',str(r[1]-r[0]),
              '-map','0:v:0','-map','0:a:0?','-c:v','libx264','-crf','20','-preset','fast','-threads','2',
              '-c:a','aac','-b:a','128k','-movflags','+faststart','-y',str(file)]
        proc=subprocess.run(args,capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW,timeout=180)
        if proc.returncode:raise RuntimeError('Preview render failed '+sid+' '+kind)
        probe=json.loads(subprocess.check_output([str(FFPROBE),'-v','error','-show_format','-show_streams','-of','json',str(file)],creationflags=subprocess.CREATE_NO_WINDOW))
        duration=float(probe['format']['duration'])
        assert abs(duration-(r[1]-r[0]))<.15
        decode=subprocess.run([str(FFMPEG),'-v','error','-i',str(file),'-f','null','-'],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW,timeout=60)
        assert decode.returncode==0 and not decode.stderr, 'Preview media failed full decoding'
        write(marker,{'identity':identity,'actualDurationSec':duration,'fullyDecoded':True})
    return sid,kind,str(file.relative_to(OUT)).replace('\\','/')

def build(render=False):
    manifest=read(OUT/'samples.json');refs=read(OUT/'references.json')['samples']
    previous=read(PREV/'summary.json');prev={s['sampleId']:s for s in previous['samples']}
    supplement=read(OUT/'speech-comparison.json') if (OUT/'speech-comparison.json').exists() else None
    speeches={s['sampleId']:s for s in supplement['samples']} if supplement else {}
    trim=read(OUT/'trim-comparison.json') if (OUT/'trim-comparison.json').exists() else None
    trimmed={s['sampleId']:s for s in trim['samples']} if trim else {}
    details=[];rows=[];render_jobs=[];schema_warnings=[]
    for sample in manifest:
        sid=sample['sampleId'];result=load_selection(sid);repeat=load_selection(sid,1)
        human=(refs[sid].get('humanSavedRanges') or [None])[0]
        manual=[human['inSec'],human['outSec']] if human else None
        gemini=prev[sid]['arms']['video']['analysis']['effectiveRange']
        d={'sampleId':sid,'label':sample['label'],'durationSec':sample['videoDurationSec'],
           'sourceFileDurationSec':sample['sourceFileDurationSec'],'reference':refs[sid],
           'manualRange':manual,'geminiRange':[gemini['inSec'],gemini['outSec']],
           'defaultTrimRange':prev[sid]['defaultRange'],'first':result,'repeat':repeat,'previews':{},
           'auditNote':OBSERVED_ISSUES.get(sid),'speechSupplement':speeches.get(sid),'trimSupplement':trimmed.get(sid)}
        if result and result['status']=='ok':
            row={'sampleId':sid,'coarseInSec':result['coarseRange'][0],'coarseOutSec':result['coarseRange'][1],
                 'refinedInSec':result['refinedRange'][0],'refinedOutSec':result['refinedRange'][1],
                 'manualInSec':manual[0] if manual else None,'manualOutSec':manual[1] if manual else None,
                 'repeatInSec':repeat['refinedRange'][0] if repeat and repeat['status']=='ok' else None,
                 'repeatOutSec':repeat['refinedRange'][1] if repeat and repeat['status']=='ok' else None,
                 'reviewUncertain':result['uncertain']}
            if manual:
                d['agreement']={k:score(r,manual) for k,r in [('coarse',result['coarseRange']),('refined',result['refinedRange']),('gemini',d['geminiRange']),('defaultTrim',d['defaultTrimRange'])]}
                if repeat and repeat['status']=='ok':d['repeatAgreement']=score(repeat['refinedRange'],manual)
                row.update({'coarseEndpointMAESec':d['agreement']['coarse']['meanAbsoluteEndpointErrorSec'],
                            'refinedEndpointMAESec':d['agreement']['refined']['meanAbsoluteEndpointErrorSec']})
            rows.append(row)
            if d['speechSupplement']:
                sr=d['speechSupplement']['selectedRangeSec']
                row.update({'asrSpeechInSec':sr[0],'asrSpeechOutSec':sr[1]})
                render_jobs.append((sample,'speech',sr))
            if d['trimSupplement']:
                tr=d['trimSupplement']
                row.update({'suggestedInSec':tr['selectedRangeSec'][0],'suggestedOutSec':tr['selectedRangeSec'][1],
                            'suggestedSource':tr['selectedSource']})
                if tr['trialValid']:
                    row.update({'trimTrialInSec':tr['trialRangeSec'][0],'trimTrialOutSec':tr['trialRangeSec'][1],
                                'trimTrialStatus':tr['trialStatus']})
                    render_jobs.append((sample,'trim',tr['trialRangeSec']))
            for kind,r in [('coarse',result['coarseRange']),('refined',result['refinedRange'])]+([('manual',manual)] if manual else []):
                render_jobs.append((sample,kind,r))
            for label,run in [('first',result),('repeat1',repeat)]:
                if not run or run['status']!='ok':continue
                for side,edge in [('reviewIn',0),('reviewOut',sample['videoDurationSec'])]:
                    b=run[side]['analysis']['boundary']
                    if b['decision']=='keep_edge' and abs(b['timeSec']-edge)>.005:
                        schema_warnings.append({'sampleId':sid,'run':label,'stage':side,'timeSec':b['timeSec'],
                                                'decision':b['decision'],'issue':'keep_edge label disagrees with returned boundary time'})
        details.append(d)
    if render:
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            for sid,kind,path in pool.map(lambda job:clip(*job),render_jobs):
                next(d for d in details if d['sampleId']==sid)['previews'][kind]=path
    else:
        for d in details:
            for kind in ['coarse','refined','manual','speech','trim']:
                if (OUT/d['sampleId']/f'preview-{kind}.mp4').exists():d['previews'][kind]=f'{d["sampleId"]}/preview-{kind}.mp4'
    judged=[d for d in details if d.get('agreement')]
    aggregate={}
    for stage in ['defaultTrim','gemini','coarse','refined']:
        if judged:
            aggregate[stage]={k:round(statistics.mean(d['agreement'][stage][k] for d in judged),4) for k in judged[0]['agreement'][stage]}
    repeated=[d for d in judged if d.get('repeatAgreement')]
    if repeated:
        aggregate['refinedRepeat']={k:round(statistics.mean(d['repeatAgreement'][k] for d in repeated),4) for k in repeated[0]['repeatAgreement']}
    saved=[read(p) for p in OUT.glob('S*/*.result.json')]
    errors=[{k:r.get(k) for k in ['sampleId','stage','repeat','artifact','error']} for r in saved if r.get('status')!='ok']
    summary={'createdAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'modelAlias':'GPT-5-6-Luna-Standard',
             'inputMode':'Full-clip 4 fps image sequence plus ASR text, followed by independent 10 fps endpoint review with global motion estimates',
             'completedSamples':len(rows),'plannedSamples':7,'humanReferenceSamples':len(judged),
             'completedRepeats':sum(d['repeat'] is not None and d['repeat']['status']=='ok' for d in details),
             'savedInferenceResponses':len(saved),'totalReportedTokens':sum((r.get('usage') or {}).get('total_tokens',0) for r in saved),
             'acceptedInferenceResponses':sum(r.get('status')=='ok' for r in saved),
             'aggregate':aggregate,'rows':rows,'samples':details,'errors':errors,'schemaWarnings':schema_warnings,
             'speechSupplement':supplement,'trimSupplement':trim}
    summary['findings']=findings(summary)
    write(OUT/'summary.json',summary)
    if rows:
        fields=list(dict.fromkeys(k for row in rows for k in row))
        with (OUT/'comparison.csv').open('w',encoding='utf-8-sig',newline='') as f:
            writer=csv.DictWriter(f,fieldnames=fields);writer.writeheader();writer.writerows(rows)
    (OUT/'experiment-prompts.md').write_text('# Luna 两阶段实验完整提示词\n\n## System\n\n'+SYSTEM+'\n\n## 两阶段共同规则\n\n'+RULES+'\n\n## 粗定位输出结构\n\n'+COARSE_SCHEMA+'\n\n## 复核输出结构\n\n'+REVIEW_SCHEMA+'\n\n每个请求中的完整前缀、转写、运动估计和图片清单保存在对应 request.json；没有签名 URL 或凭据。\n',encoding='utf-8')
    markdown(summary);html_page(summary)
    print(json.dumps({'completedSamples':len(rows),'repeats':summary['completedRepeats'],'aggregate':aggregate,'errors':errors,'renderedPreviews':sum(len(d['previews']) for d in details)},ensure_ascii=False,indent=2))

def speech_markdown(supplement):
    lines=['## 补充实验：口播恢复既有 ASR 取段','',
        '用户认可当前 Luna 画面复核效果，并指出口播应复用之前的 ASR 处理。已在同三条口播上执行原有清洗与范围函数，无新增模型或转写调用。',
        '', '步骤：按词级 ASR 清除开头倒数和结尾口令 → 正式台词首尾各留 0.2 秒 → 余量夹在口令与原片边界内 → 用已有 Luna 结果检查是否存在画面范围与完整台词冲突。',
        '', '| 素材 | 原 Luna 密集复核 | ASR 正式台词 | 加余量后的口播范围 | 清洗内容 |', '|---|---|---|---|---|']
    for s in supplement['samples']:
        removed='头：'+('、'.join(s['cleaned']['removedHead']) or '无')+'；尾：'+('、'.join(s['cleaned']['removedTail']) or '无')
        lines.append('| '+' | '.join([s['sampleId']+' / '+','.join(s['logicalCodes']),fmt(s['visualRangeSec']),fmt(s['spokenRangeSec']),fmt(s['selectedRangeSec']),removed])+' |')
    lines += ['', '三条新范围均完整包含缓存 ASR 中清洗后的台词；倒数和尾部口令未进入选段。三条都落在已有 Luna 判断的画面范围内，没有出现需要截断台词的视觉冲突。',
        '', 'S07 没有口令，但 ASR 首字在 1.84 秒、末字在 5.20 秒，因此保留 1.64–5.40 秒，自动去掉前后无台词的等待。S06 计划台词有“皮”字、实际 ASR 没有，该字不被凭空加回；S07 的实际“3000”也保留原转写。',
        '', '这次修正来自复用既有规则，并非 Luna 重新判断得更准。上轮实验只是附了原始转写，未执行这套清洗和范围计算。下面保留首轮 Luna 实验结果，便于比较。',
        '', '适用范围：对镜口播并使用原声。非口播的画外闲聊不套用该规则；口播只当静音画面使用时仍需按画面判断。人工范围仍优先。三条没有独立人工口播切点，本轮验证的是规则和词级覆盖，不能宣称已测得人工边界准确率。',
        '', '实现依据：`lib/live-mixcut/source-speech-clean.ts` 的 `cleanSourceSpeech` 与 `lib/live-mixcut/formula/speech-cache.ts` 的 `formulaSpeechCacheRange`。执行原有函数代码，计划台词只用于保护，原始 ASR 文字和时间未改写。',
        '', '[口播结构化结果](speech-comparison.json) · [视频对照页](index.html)', '']
    return lines


def speech_html(supplement):
    rows=''
    for s in supplement['samples']:
        rows+=f'<tr><td><a href="#{s["sampleId"]}">{s["sampleId"]} / {esc(",".join(s["logicalCodes"]))}</a></td><td>{fmt(s["visualRangeSec"])}</td><td>{fmt(s["spokenRangeSec"])}</td><td><b>{fmt(s["selectedRangeSec"])}</b></td></tr>'
    return '<section id="speech-update"><h2>口播按 ASR 取段，Luna 检查画面</h2><p>已复用之前的口播规则：清洗倒数和尾部口令，按实际台词首尾各留 0.2 秒，余量不伸进口令。三条结果均完整保留缓存 ASR 的正式台词，且落在已有 Luna 画面范围内。</p><div class="overflow"><table><thead><tr><th>素材</th><th>原 Luna 密集复核</th><th>ASR 正式台词</th><th>加余量后的口播范围</th></tr></thead><tbody>'+rows+'</tbody></table></div><p>下方 S05–S07 新增「ASR 口播取段」播放器，可对照原片和原 Luna 结果。S05、S06 去掉倒数及尾部口令；S07 根据说话时间去掉等待。</p><p class="muted">使用已有 ASR 缓存和原有计算规则，无新增模型调用；没有人工口播边界，尚不能量化与人工的一致性。此范围用于播放原声的口播镜头，纯画面使用另按画面判断。</p><p><a href="speech-report.md">口播补充报告</a> · <a href="speech-comparison.json">口播完整数据</a></p></section>'


def trim_markdown(trim):
    a=trim['aggregate']
    lines=['## 补充实验：无口令镜头在 Luna 范围内再裁一秒','',
        f'两条有人工参考的非口播镜头，入出点平均绝对差由 {num(a["luna"]["endpointMAESec"],4)} 秒降至 {num(a["trim"]["endpointMAESec"],4)} 秒。S01 比人工少留尾部 0.24 秒，S02 少留 0.05 秒；两条入点均与已有人工选择一致。',
        '', '固定规则：`新入点 = Luna 密集复核入点 + 1 秒；新出点 = Luna 密集复核出点 - 1 秒`。保留至少 13 个完整 25 fps 输出帧，不足时标记不可用。本批四条均满足。',
        '', '| 素材 | Luna 密集复核 | 首尾再裁一秒 | 人工范围 | 可保留时长 |', '|---|---|---|---|---|']
    for s in trim['samples']:
        if not s['appliedToSuggestedRange']:continue
        r=s['trialRangeSec']
        lines.append('| '+' | '.join([s['sampleId'],fmt(s['sourceLunaRangeSec']),fmt(r),fmt(s['manualRangeSec']) if s['manualRangeSec'] else '未提供',num(r[1]-r[0])+' 秒'])+' |')
    lines+=['', '复用此前重复执行的 Luna 结果再计算：S01 为 1.00–6.80 秒，S02 为 1.00–6.50 秒；与人工的两端平均绝对差为 0.0850 秒。没有为了这一秒裁切重新调用模型。',
        '', '口令检查使用已有 ASR 缓存和现有识别函数：S01、S03 只有画外说话，S02、S04 无人声，均未识别到明确开停口令。没有新听音或新转写。S05、S06 有“三二一开始”，口播仍用上一轮 ASR 范围。',
        '', '口播镜头不参加这轮一秒裁切。S05、S06、S07 分别沿用 ASR 的 2.51–6.31、2.08–5.12、1.64–5.40 秒；即使没有明确口令，也按实际台词取段。',
        '', '建议组合：带原声口播沿用 ASR；已检查声音且没有明确口令的非口播，在 Luna 密集复核范围内首尾各再裁一秒。手动范围继续优先。新规则在本轮只计算实验建议，没有写回生产。',
        '', '限制：仅两条已有人工参考，而且一秒偏移是在看过前轮结果后由用户提出，不是独立留出集测试。S03、S04 没有人工范围；连续运镜也会被额外裁掉 2 秒，不能仅凭更短就认为更准确。',
        '', '[更新后的对照页](index.html) · [本轮完整数据](trim-comparison.json) · [校验结果](validation.json)', '']
    return lines


def trim_html(trim):
    rows=''
    for s in trim['samples']:
        if not s['appliedToSuggestedRange']:continue
        rows+=f'<tr><td><a href="#{s["sampleId"]}">{s["sampleId"]}</a></td><td>{fmt(s["sourceLunaRangeSec"])}</td><td><b>{fmt(s["trialRangeSec"])}</b></td><td>{fmt(s["manualRangeSec"]) if s["manualRangeSec"] else "未提供"}</td></tr>'
    a=trim['aggregate']
    return '<section id="trim-update"><h2>无口令非口播镜头：Luna 复核后首尾再裁 1 秒</h2><p>入点在 Luna 结果上后移 1 秒，出点前移 1 秒。两条有人工参考的镜头更接近原有剪辑选择：平均端点差从 <b>'+num(a['luna']['endpointMAESec'])+' 秒降至 '+num(a['trim']['endpointMAESec'])+' 秒</b>。</p><div class="overflow"><table><thead><tr><th>素材</th><th>Luna 密集复核</th><th>再裁首尾各一秒</th><th>人工范围</th></tr></thead><tbody>'+rows+'</tbody></table></div><p>S01 比人工少留尾部 0.24 秒；S02 少留 0.05 秒。S03、S04 没有人工范围，需看预览判断是否裁得过多。</p><p><b>口播不叠加一秒裁切。</b> S05、S06、S07 继续按下方 ASR 范围取段。</p><p class="muted">本轮复用已有 Luna 与 ASR 结果，无新增模型调用。只有两条人工参考；这次规则是在前轮比较后提出，不能把本批表现当总体准确率。</p><p><a href="trim-report.md">本轮报告</a> · <a href="trim-comparison.json">本轮完整数据</a></p></section>'


def markdown(data):
    labels={'defaultTrim':'首尾各裁 1 秒','gemini':'上一轮 Gemini 整段视频','coarse':'Luna 全片粗定位','refined':'Luna 密集复核后','refinedRepeat':'Luna 密集复核（重复执行）'}
    lines=['# Luna 全片粗定位＋切点附近密集复核','',
      f'完成 {data["completedSamples"]}/7 条素材；两条人工参考样本已完成 {data["completedRepeats"]}/2 条重复执行。模型接口别名：GPT-5-6-Luna-Standard。',
      '', '用户已确认全程使用 Luna 时序图片方案。原生视频试请求只计入文本，模型明确没有读到视频，因此本轮不是 Luna 原生视频输入测试。',
      '', '## 实测结论','']
    if data['speechSupplement']:
        supplemental=speech_markdown(data['speechSupplement'])
        lines[-2]='## 首轮 Luna 实测结论（保留作对照）'
        lines[6:6]=supplemental
        (OUT/'speech-report.md').write_text('# ASR 口播取段复测\n\n'+'\n'.join(supplemental),encoding='utf-8')
    if data['trimSupplement']:
        extra=trim_markdown(data['trimSupplement'])
        lines[6:6]=extra
        (OUT/'trim-report.md').write_text('# Luna 复核后首尾各裁一秒\n\n'+'\n'.join(extra),encoding='utf-8')
    lines += [f'- {finding}' for finding in data['findings']]
    lines += ['',f'共保存 {data["acceptedInferenceResponses"]} 次成功分析响应（首轮 21 次、重复 6 次）；原生视频能力试请求另计。接口模型别名全部一致。',
      '', '## 与人工保存范围对照','', '| 素材 | 人工保存 | Luna 粗定位 | 密集复核后 | 重复执行后的复核 |', '|---|---|---|---|---|']
    for d in data['samples']:
        if not d['manualRange']:continue
        first=d['first'];repeat=d['repeat']
        lines.append('| '+' | '.join([d['sampleId'],fmt(d['manualRange']),fmt(first.get('coarseRange')) if first else '未完成',fmt(first.get('refinedRange')) if first else '未完成',fmt(repeat.get('refinedRange')) if repeat else '未完成'])+' |')
    lines+=['', '单位为原片秒数，出点排他。人工保存范围只代表已有剪辑选择；不能把它当成每个物理运动变化的唯一正确时刻。',
            '', '| 方式 | 入点平均绝对差 | 出点平均绝对差 | 两端平均绝对差 | 平均多保留头部 / 尾部 | 平均误裁人工保留部分 |',
            '|---|---:|---:|---:|---|---:|']
    for key,m in data['aggregate'].items():
        lines.append(f'| {labels[key]} | {num(m["inAbsoluteErrorSec"])} | {num(m["outAbsoluteErrorSec"])} | {num(m["meanAbsoluteEndpointErrorSec"])} | {num(m["extraHeadSec"])} / {num(m["extraTailSec"])} | {num(m["lostFromManualSec"])} |')
    lines+=['', '以上仅两条样本、四个端点的一致性比较，不是总体准确率。先看具体误差和视频，再看平均值。',
            '', '## 七条结果与模型依据','']
    for d in data['samples']:
        lines+=['### '+d['sampleId']+' · '+d['label'],'']
        first=d['first']
        if not first or first['status']!='ok':lines+=['该样本尚未获得完整结果。',''];continue
        i=first['reviewIn']['analysis']['boundary'];o=first['reviewOut']['analysis']['boundary']
        lines += [f'粗定位 {fmt(first["coarseRange"])} → 密集复核 {fmt(first["refinedRange"])}。',
                  '',f'- 入点：{i["reason"]}',f'- 出点：{o["reason"]}',
                  f'- 自报决定：入点 {i["decision"]}，出点 {o["decision"]}；置信度不等于校准后的准确率。']
        repeat=d['repeat']
        if repeat and repeat['status']=='ok':
            a=first['refinedRange'];b=repeat['refinedRange']
            lines+=[f'- 重复执行：{fmt(b)}；入点变化 {b[0]-a[0]:+.2f} 秒，出点变化 {b[1]-a[1]:+.2f} 秒。']
        if d['auditNote']:lines+=[f'- 结果复查：**{d["auditNote"]}**']
        if d['speechSupplement']:
            s=d['speechSupplement']
            lines+=[f'- ASR 补充结果：**{fmt(s["selectedRangeSec"])} 秒**；实际台词：{s["cleaned"]["text"]}。']
        if d['trimSupplement'] and d['trimSupplement']['trialValid']:
            tr=d['trimSupplement']
            label='仅作诊断，切到 ASR 台词，不替代口播范围' if tr['trialStatus']=='diagnostic_only' else '本轮非口播建议'
            lines+=[f'- 再裁首尾各一秒：**{fmt(tr["trialRangeSec"])} 秒**（{label}）。']
        if d['previews']:
            lines+=['- '+ ' · '.join(f'[{name}预览]({path})' for kind,path in d['previews'].items() for name in [{'coarse':'粗定位','refined':'复核','manual':'人工','speech':'ASR 口播取段','trim':'首尾再裁一秒'}[kind]])]
        lines+=['']
    lines+=['## 实验方法与限制','',
      '- 七条素材与上一轮完全相同。人工参考在上轮推理前已经固定，未给模型；本轮窗口与运动计算不读取人工切点。',
      '- 粗定位：复用全片 4 fps 图片、最长边 960 像素。两阶段都附已有原声转写与词级时间；Luna 没有实际听音轨。',
      '- 复核：从原片重新抽取 10 fps 图片，分别检查入点与出点。窗口为粗定位候选前后 1.5 秒，加原片最前/最后 3 秒，并取并集；补少量中段参照图。',
      '- 复核不显示粗定位答案和人工范围，独立判断每一端，再由程序合并；窗口的位置仍由粗定位影响，不能称为完全盲测。',
      '- 同时提供相邻画面的角点跟踪 / RANSAC 全局运动估计：平移、旋转、缩放及拟合可靠性。密集复核的效果来自更多画面、运动测量与独立判断的组合，不能单独归因于提高帧率。',
      '- 运动幅度或方向改变不直接等同于废片：正常推拉摇移、静止展示、起幅和落幅可以保留。画外闲聊和沉默不决定非口播镜头的起止。',
      '- 时间以真实视频流为上限，避免把比画面更长的音轨尾部算作有效画面。10 fps 对应约 0.1 秒采样步长，不宣称原始逐帧精度。',
      '- Luna 按现有接口要求使用 temperature=1；模型别名依据返回字段核对，不据此证明底层模型权重身份。所有调用的请求提示词、图片哈希、响应、用量与耗时均保留。',
      '- 只有 S01、S02 有人工保存范围。S03 门框开场可能是有意揭示，没有用户确认的边界；本批不能充分证明对“开头连续乱晃数秒”的普遍识别能力。',
      '- 模型出结果后查看时序联系表，只用于定性检查。S01 约 7.8–7.9 秒可见明显尾部变化；人工 7.04 秒更保守。这不是在实验前独立标定的新真值，也不证明人工选择有误。',
      '- S03、S07 的出点时间已裁短，但模型自报 keep_edge。保留原始响应并登记 schemaWarnings，不能直接依赖该枚举自动执行。模型也有忽略所提供帧/测量可靠性说明的情况，自报证据仍需要核查。',
      '- 与上一轮 Gemini 对比同时改变了模型、输入形式及任务设计，只作历史参考；两阶段之间的比较才直接对应本轮方法。',
      '- 独立实验没有写回生产配置、人工范围或素材缓存。预览是从上轮全时长代理按建议范围导出的实验副本。',
      '- 浏览器播放未验证；导出的预览片段通过 ffprobe 时长检查与 FFmpeg 全量解码。',
      '', '## 交付文件','',
      '[视频对照页](index.html) · [比较数据 CSV](comparison.csv) · [结构化汇总](summary.json) · [完整实验提示词](experiment-prompts.md) · [产物校验](validation.json)',
      '', '逐样本请求与响应在 S01–S07 目录，selected.json / selected-repeat1.json 标出本轮采用的结果。预览片段不修改原素材。','']
    (OUT/'report.md').write_text('\n'.join(lines),encoding='utf-8')

def html_page(data):
    cards=[]
    for d in data['samples']:
        f=d['first']
        if not f or f['status']!='ok':continue
        panels=[('原片',str((PREV/d['sampleId']/'full-video.mp4').relative_to(OUT.parent)).replace('\\','/'),[0,d['durationSec']])]
        # Original media lives in a sibling experiment directory.
        panels[0]=(panels[0][0],'../'+panels[0][1],panels[0][2])
        for kind,label in [('coarse','Luna 粗定位'),('refined','Luna 密集复核'),('manual','人工保存')]:
            if kind in d['previews']:panels.append((label,d['previews'][kind],d['manualRange'] if kind=='manual' else f[kind+'Range']))
        if d['speechSupplement'] and 'speech' in d['previews']:
            panels.append(('ASR 口播取段',d['previews']['speech'],d['speechSupplement']['selectedRangeSec']))
        if d['trimSupplement'] and 'trim' in d['previews']:
            tr=d['trimSupplement']
            label='再裁一秒（诊断：切到台词）' if tr['trialStatus']=='diagnostic_only' else 'Luna 后首尾再裁一秒'
            panels.append((label,d['previews']['trim'],tr['trialRangeSec']))
        videos=''.join(f'<div class="panel"><h3>{esc(label)}</h3><p class="range">{fmt(r)} s</p><video controls preload="metadata" playsinline src="{esc(path)}"></video></div>' for label,path,r in panels)
        i=f['reviewIn']['analysis']['boundary'];o=f['reviewOut']['analysis']['boundary']
        rep=d['repeat'];repeat=f'重复执行后：{fmt(rep["refinedRange"])} 秒' if rep and rep['status']=='ok' else '本样本未重复执行'
        audit=f'<p class="note"><b>结果复查：</b>{esc(d["auditNote"])}</p>' if d['auditNote'] else ''
        if d['speechSupplement']:
            s=d['speechSupplement'];c=s['cleaned']
            audit+=f'<p><b>口播补充结果：{fmt(s["selectedRangeSec"])} 秒。</b> 实际台词：{esc(c["text"])}。去掉的开头口令：{esc("、".join(c["removedHead"]) or "无")}；结尾口令：{esc("、".join(c["removedTail"]) or "无")}。</p>'
        if d['trimSupplement'] and d['trimSupplement']['trialValid']:
            tr=d['trimSupplement']
            note='本轮非口播建议' if tr['appliedToSuggestedRange'] else '诊断反例：会切到最后一个词，口播仍采用 ASR'
            audit+=f'<p><b>首尾再裁一秒：{fmt(tr["trialRangeSec"])} 秒。</b> {note}。</p>'
        cards.append(f'<section id="{d["sampleId"]}"><h2>{d["sampleId"]} · {esc(d["label"])}</h2><p class="muted">{esc(repeat)}</p>{audit}<div class="videos">{videos}</div><div class="evidence"><p><b>入点依据：</b>{esc(i["reason"])}</p><p><b>出点依据：</b>{esc(o["reason"])}</p><p class="muted">模型自报：入点 {esc(i["decision"])} / 出点 {esc(o["decision"])}。没有人工范围的样本只作画面复核。</p></div><details><summary>查看两阶段原始分析</summary><pre>{esc(json.dumps({"coarse":f["coarse"]["analysis"],"reviewIn":f["reviewIn"]["analysis"],"reviewOut":f["reviewOut"]["analysis"]},ensure_ascii=False,indent=2))}</pre></details></section>')
    table=''
    for d in data['samples']:
        if d['manualRange'] and d['first'] and d['first']['status']=='ok':
            table+=f'<tr><td>{d["sampleId"]}</td><td>{fmt(d["manualRange"])}</td><td>{fmt(d["first"]["coarseRange"])}</td><td>{fmt(d["first"]["refinedRange"])}</td><td>{fmt(d["repeat"]["refinedRange"]) if d["repeat"] and d["repeat"]["status"]=="ok" else "—"}</td></tr>'
    page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Luna 切点密集复核</title><style>
*{box-sizing:border-box}body{margin:0;background:#f2f4f2;color:#24352f;font:15px/1.7 system-ui,"Microsoft YaHei",sans-serif}main{max-width:1400px;margin:auto;padding:32px 24px}h1{font-size:31px;margin:0 0 12px}h2{font-size:20px;margin:0}h3{font-size:16px;margin:0}.muted{color:#6a7771;font-size:13px}section{background:#fff;border:1px solid #d8e1db;border-radius:9px;padding:22px;margin:24px 0}.videos{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px}video{width:100%;max-height:460px;background:#101a16;border-radius:5px}.range{font-variant-numeric:tabular-nums;margin:5px 0 12px;font-size:20px}.note{padding:14px 18px;border-left:4px solid #b88a3c;background:#fff5db;margin:20px 0}table{width:100%;border-collapse:collapse;background:white}td,th{padding:12px;text-align:left;border-bottom:1px solid #dce4df;font-variant-numeric:tabular-nums}.overflow{overflow-x:auto}nav{display:flex;gap:10px;flex-wrap:wrap;margin:20px 0}a{color:#1f6c50}nav a{padding:5px 12px;background:white;border:1px solid #cfdbd3;border-radius:5px;text-decoration:none}.evidence{max-width:1050px;margin:15px 0}details{margin-top:15px}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;background:#f4f6f4;padding:15px}@media(max-width:1000px){.videos{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:550px){main{padding:20px 12px}section{padding:14px}.videos{grid-template-columns:1fr}video{max-height:520px}}
</style><main><p class="muted">实拍素材实验 · 全程 Luna · 2026.11.16</p><h1>切点附近看得更密，能否更接近人工？</h1><p>同一批 7 条素材：先用全片时序图片粗定位，再分别复核开头与结尾。下方粗定位、复核和人工视频均已按各自范围导出，可独立播放。</p><div class="note">本轮使用图片序列和已有转写，Luna 没有直接读取视频或听音轨。粗定位 4 fps，复核 10 fps，并附相邻画面的全局运动估计。只有两条人工参考；人工范围未进入模型请求。</div><div class="overflow"><table><thead><tr><th>样本</th><th>人工保存</th><th>Luna 粗定位</th><th>密集复核后</th><th>重复执行后</th></tr></thead><tbody>__TABLE__</tbody></table></div><p class="muted">范围为原片秒数，出点排他；每个已裁切播放器从自身 0 秒开始。人工范围代表已有剪辑选择，不是唯一正确答案。</p><nav>__NAV__</nav>__CARDS__<p><a href="report.md">完整报告</a> · <a href="comparison.csv">CSV 数据</a> · <a href="summary.json">完整结果</a> · <a href="experiment-prompts.md">实验提示词</a></p><p class="muted">实验预览通过时长检查与完整解码；浏览器播放尚未验证。原始素材与生产范围保持原样。</p></main></html>'''
    conclusion='<section aria-label="实测结论"><h2>'+esc(data['findings'][0])+'</h2><ul>'+''.join('<li>'+esc(f)+'</li>' for f in data['findings'][1:])+'</ul></section>'
    if data['speechSupplement']:
        conclusion=speech_html(data['speechSupplement'])+'<details><summary>展开首轮 Luna 结果与限制（ASR 修正前）</summary>'+conclusion+'</details>'
        page=page.replace('切点附近看得更密，能否更接近人工？','Luna 画面复核＋ASR 口播取段')
        page=page.replace('实拍素材实验 · 全程 Luna','实拍素材实验 · Luna 画面复核 · 复用既有 ASR')
        page=page.replace('<title>Luna 切点密集复核</title>','<title>Luna 画面复核＋ASR 口播取段</title>')
    if data['trimSupplement']:
        conclusion=trim_html(data['trimSupplement'])+conclusion
        page=page.replace('<h1>Luna 画面复核＋ASR 口播取段</h1>','<h1>Luna 复核后首尾再裁 1 秒</h1>')
        page=page.replace('grid-template-columns:repeat(4,minmax(0,1fr))','grid-template-columns:repeat(auto-fit,minmax(200px,1fr))')
    page=page.replace('<div class="overflow">',conclusion+'<div class="overflow">',1)
    page=page.replace('__TABLE__',table).replace('__NAV__',''.join(f'<a href="#{d["sampleId"]}">{d["sampleId"]}</a>' for d in data['samples'])).replace('__CARDS__',''.join(cards))
    (OUT/'index.html').write_text(page,encoding='utf-8')

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--render',action='store_true');args=p.parse_args();build(args.render)
