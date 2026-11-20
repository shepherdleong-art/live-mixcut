"""Check saved experiment evidence without inference or changes to source media."""
import datetime
import hashlib
import json
import pathlib
import re
import statistics
from html.parser import HTMLParser
from urllib.parse import unquote, urlsplit
from probe import ROOT, PREV, OUT, credentials


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def require(ok, description):
    if not ok:
        raise RuntimeError(description)


class PageLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links=[]
        self.videos=0
        self.ids=[]

    def handle_starttag(self, tag, attrs):
        attrs=dict(attrs)
        if tag=='video':
            self.videos+=1
        if 'id' in attrs:
            self.ids.append(attrs['id'])
        for key in ('href','src'):
            if key in attrs:
                self.links.append(attrs[key])


def main():
    samples=read(OUT/'samples.json')
    summary=read(OUT/'summary.json')
    supplement=summary.get('speechSupplement')
    speech_count=len(supplement['samples']) if supplement else 0
    trim=summary.get('trimSupplement')
    trim_count=sum(s['trialValid'] for s in trim['samples']) if trim else 0
    refs=read(OUT/'references.json')
    frozen=(PREV/'references.sha256').read_text().strip()
    source_ref=(PREV/'references.json').read_text(encoding='utf-8')
    actual_ref_hash=hashlib.sha256(source_ref.encode('utf-8')).hexdigest()
    require(actual_ref_hash==frozen==refs['sourceReferenceTextSha256'], 'Frozen reference text hash mismatch')
    require(refs['samples']==json.loads(source_ref)['samples'], 'Reference content changed')
    require(len(samples)==7 and summary['completedSamples']==7 and summary['completedRepeats']==2, 'Incomplete analysis')
    require(summary['humanReferenceSamples']==2, 'Unexpected human reference count')

    frames={}
    counts={'coarse':0,'dense':0}
    for s in samples:
        st=pathlib.Path(s['sourcePath']).stat()
        require(st.st_size==s['sourceStat']['size'] and st.st_mtime_ns==s['sourceStat']['mtimeNs'], 'Source media stat changed: '+s['sampleId'])
        require(read(OUT/s['sampleId']/'media.json')==s, 'Media manifest mismatch')
        for kind in ('coarse','dense'):
            for frame in s[kind+'Frames']:
                digest=hashlib.sha256(pathlib.Path(frame['file']).read_bytes()).hexdigest()
                require(digest==frame['sha256'], 'Frame hash mismatch: '+frame['frameId'])
                require(0<=frame['timeSec']<s['videoDurationSec'], 'Frame timestamp outside video')
                frames[frame['frameId']]=frame
                counts[kind]+=1
    require(counts=={'coarse':221,'dense':550}, 'Unexpected frame counts')

    results=[read(p) for p in OUT.glob('S*/*.result.json')]
    require(len(results)==27 and all(r['status']=='ok' for r in results), 'Unexpected failed or missing responses')
    selected=[]
    for s in samples:
        for repeat in ([0,1] if s['sampleId'] in ('S01','S02') else [0]):
            suffix=f'-repeat{repeat}' if repeat else ''
            item=read(OUT/s['sampleId']/('selected'+suffix+'.json'))
            require(item['status']=='ok' and 0<=item['range']['inSec']<item['range']['outSec']<=s['videoDurationSec'], 'Invalid selected range')
            used=[read(OUT/item[key]) for key in ('coarse','review_in','review_out')]
            require(all(r['sampleId']==s['sampleId'] and r['repeat']==repeat for r in used), 'Selection points to wrong run')
            require(item['range']['inSec']==used[1]['analysis']['boundary']['timeSec'] and item['range']['outSec']==used[2]['analysis']['boundary']['timeSec'], 'Selected range disagrees with responses')
            selected.append(item)
    require(len(selected)==9, 'Missing selected runs')
    for r in results:
        require(r['responseModel']==r['requestedModel']=='GPT-5-6-Luna-Standard' and r['httpStatus']==200, 'Wrong model alias or HTTP status')
        request=read(OUT/r['requestArtifact'])
        digest=hashlib.sha256((request['system']+'\n'+request['prompt']).encode()).hexdigest()
        require(digest==request['promptSha256'], 'Prompt hash mismatch')
        for f in request['images']:
            require(f['frameId'] in frames and all(f[k]==frames[f['frameId']][k] for k in ('file','timeSec','sha256')), 'Request image differs from fixed manifest')

    calculated={}
    for stage in ('defaultTrim','gemini','coarse','refined','refinedRepeat'):
        ins=[];outs=[]
        for d in summary['samples']:
            if not d['manualRange']:
                continue
            choices={'defaultTrim':d['defaultTrimRange'],'gemini':d['geminiRange'],
                     'coarse':d['first']['coarseRange'],'refined':d['first']['refinedRange'],
                     'refinedRepeat':d['repeat']['refinedRange']}
            a,b=choices[stage];x,y=d['manualRange']
            ins.append(abs(a-x));outs.append(abs(b-y))
        calculated[stage]=round(statistics.mean(ins+outs),4)
        require(calculated[stage]==summary['aggregate'][stage]['meanAbsoluteEndpointErrorSec'], 'Metric mismatch: '+stage)

    if supplement:
        require(speech_count==3 and supplement['newModelCalls']==supplement['newTranscriptionCalls']==0, 'Unexpected speech supplement scope')
        original_samples={s['sampleId']:s for s in read(PREV/'samples.json')}
        for file,digest in supplement['sourceHashes'].items():
            require(hashlib.sha256((ROOT/file).read_bytes()).hexdigest()==digest, 'Reused speech source changed')
        for s in supplement['samples']:
            original=original_samples[s['sampleId']]
            require(original['analysis']['speechObservation']['onCamera']=='yes' and s['onCameraSpeech'], 'ASR applied without speech classification')
            require(read(OUT/s['sampleId']/'speech-range.json')==s, 'Speech supplement manifest mismatch')
            a,b=s['selectedRangeSec'];c=s['cleaned']
            require(0<=a<c['startUs']/1e6<c['endUs']/1e6<b<=s['videoDurationSec'], 'Speech timing or margins invalid')
            require(all(w in original['speech']['words'] for w in c['words']), 'ASR words or times rewritten')
            require(all(a<=w['startUs']/1e6<w['endUs']/1e6<=b for w in c['words']), 'Formal speech clipped')
            removed=[w for w in original['speech']['words'] if w not in c['words']]
            require(all(w['endUs']/1e6<=a or w['startUs']/1e6>=b for w in removed), 'Removed command remains in selected range')
            d=next(d for d in summary['samples'] if d['sampleId']==s['sampleId'])
            require(s['visualRangeSec']==d['first']['refinedRange'] and s==d['speechSupplement'], 'Speech supplement differs from report')
            require(s['visualRangeSec'][0]<=a and s['visualRangeSec'][1]>=b and not s['visualConflict'], 'Unreported visual conflict')

    trim_metrics={}
    if trim:
        require(trim['newModelCalls']==trim['newTranscriptionCalls']==0 and trim['trimEachEndSec']==1, 'Unexpected trim settings')
        require(trim['appliedNonSpeechSamples']==4 and trim['diagnosticSpeechSamples']==0 and trim_count==4, 'Unexpected trim sample count')
        source=trim['commandRuleSource']
        require(hashlib.sha256((ROOT/source['path']).read_bytes()).hexdigest()==source['sha256'], 'Command rule source changed')
        for tr in trim['samples']:
            d=next(d for d in summary['samples'] if d['sampleId']==tr['sampleId'])
            require(d['trimSupplement']==tr==read(OUT/tr['sampleId']/'trim-range.json'), 'Trim artifacts disagree')
            require(tr['sourceLunaRangeSec']==d['first']['refinedRange'], 'Trim based on different Luna result')
            require(hashlib.sha256((OUT/tr['sampleId']/'selected.json').read_bytes()).hexdigest()==tr['inputHashes']['lunaSelection'], 'Luna selection changed')
            if tr['trialValid']:
                a,b=tr['trialRangeSec'];luna=d['first']['refinedRange']
                require([a,b]==[round(luna[0]+1,6),round(luna[1]-1,6)], 'Offset applied to wrong range')
                require(tr['noExplicitCommands'] and not any(tr['filmingCommands'].values()), 'Trim includes explicit command sample')
                require(tr['trialFullOutputFrames']>=13 and 0<=a<b<=d['durationSec'], 'Trim too short or outside video')
            if tr['onCameraSpeech']:
                require(not tr['appliedToSuggestedRange'] and tr['selectedRangeSec']==d['speechSupplement']['selectedRangeSec'], 'ASR speech recommendation overwritten')
                require(tr['trialRangeSec'] is None and tr['preview'] is None and not tr['cutSpeechWords'], 'Speech incorrectly included in inset trial')
            elif tr['appliedToSuggestedRange']:
                require(tr['selectedRangeSec']==tr['trialRangeSec'], 'Non-speech recommendation mismatch')
            if tr['manualRangeSec']:
                require(tr['manualRangeSec']==d['manualRange'], 'Manual reference altered for scoring')
            if tr['repeatTrialRangeSec']:
                r=d['repeat']['refinedRange']
                require(tr['repeatTrialRangeSec']==[round(r[0]+1,6),round(r[1]-1,6)], 'Repeat inset mismatch')
        for stage,key in [('luna','sourceLunaRangeSec'),('trim','trialRangeSec'),('trimRepeat','repeatTrialRangeSec')]:
            errors=[]
            for tr in trim['samples']:
                if tr.get('agreement'):
                    errors.extend(abs(x-y) for x,y in zip(tr[key],tr['manualRangeSec']))
            trim_metrics[stage]=round(statistics.mean(errors),6)
            require(trim_metrics[stage]==trim['aggregate'][stage]['endpointMAESec'], 'Trim score mismatch')

    markers=list(OUT.glob('S*/preview-*.json'))
    require(len(markers)==16+speech_count+trim_count, 'Missing preview renders')
    for p in markers:
        marker=read(p);a,b=marker['identity']['rangeSec']
        require(marker['fullyDecoded'] and abs(marker['actualDurationSec']-(b-a))<.15 and p.with_suffix('.mp4').stat().st_size>1000, 'Invalid preview: '+p.name)
        d=next(d for d in summary['samples'] if d['sampleId']==p.parent.name)
        kind=p.stem.removeprefix('preview-')
        expected=d['trimSupplement']['trialRangeSec'] if kind=='trim' else d['speechSupplement']['selectedRangeSec'] if kind=='speech' else d['manualRange'] if kind=='manual' else d['first'][kind+'Range']
        require(marker['identity']['rangeSec']==expected, 'Preview range differs from report')

    # Compare known credentials in memory; never include matched values in errors or output.
    secrets=[credentials()[1]]
    env_path=pathlib.Path('I:/LiveMixcutData/.env.local')
    if env_path.exists():
        for line in env_path.read_text(encoding='utf-8-sig').splitlines():
            if '=' not in line or line.lstrip().startswith('#'):
                continue
            name,value=line.split('=',1)
            if re.search(r'(secret|token|api.?key|password)',name,re.I):
                value=value.strip().strip('\"\'')
                if len(value)>=8:
                    secrets.append(value)
    text_files=[p for base in (OUT,ROOT/'.scratch/luna-boundary-refinement') for p in base.rglob('*') if p.is_file() and p.suffix in ('.json','.md','.html','.csv','.py','.mjs') and p.name!='validation.json']
    bad_patterns=(r'https?://[^\s\"<>]*(?:q-signature|q-sign-key-time|X-Amz-Signature)=',r'data:(?:video|image)/[^;]+;base64,')
    for p in text_files:
        content=p.read_text(encoding='utf-8-sig')
        # Source code contains literal media-prefix templates, not media payloads.
        patterns=bad_patterns[:1] if p.suffix in ('.py','.mjs') else bad_patterns
        require(not any(secret in content for secret in secrets) and not any(re.search(pattern,content,re.I) for pattern in patterns), 'Secret or signed media payload found; values withheld')

    page=PageLinks();page.feed((OUT/'index.html').read_text(encoding='utf-8'))
    require(page.videos==23+speech_count+trim_count and len(page.ids)==len(set(page.ids)), 'Invalid report structure')
    require({f'S{i:02}' for i in range(1,8)}.issubset(set(page.ids)), 'Missing sample section')
    links=page.links+re.findall(r'\]\(([^)]+)\)',(OUT/'report.md').read_text(encoding='utf-8'))
    if supplement:links+=re.findall(r'\]\(([^)]+)\)',(OUT/'speech-report.md').read_text(encoding='utf-8'))
    if trim:links+=re.findall(r'\]\(([^)]+)\)',(OUT/'trim-report.md').read_text(encoding='utf-8'))
    checked_links=0
    for link in links:
        parsed=urlsplit(link)
        require(not parsed.scheme and not parsed.netloc, 'Unexpected external report link')
        if not parsed.path:
            require(parsed.fragment in page.ids, 'Unknown page anchor')
            continue
        target=(OUT/unquote(parsed.path)).resolve()
        require(target.is_relative_to(OUT.parent.resolve()), 'Link escapes verification outputs')
        # This report is written after all other checks, below.
        require(target==OUT/'validation.json' or target.is_file(), 'Broken local artifact link')
        checked_links+=1
    validation={'checkedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'status':'passed',
        'firstPassSamples':7,'repeatedSamples':2,'acceptedAnalysisCalls':27,'separateCapabilityProbes':1,
        'modelAlias':'GPT-5-6-Luna-Standard','modelIdentityScope':'Configured and returned alias, not underlying model weights',
        'frozenReferenceTextSha256':actual_ref_hash,'referenceHashNormalization':'UTF-8 text with CRLF normalized to LF',
        'originalMediaStatsUnchanged':7,'verifiedFrameHashes':counts,'verifiedPromptHashes':27,
        'selectedRangesWithinVideo':9,'endpointMeanAbsoluteErrorSec':calculated,
        'previewMarkersVerified':len(markers),'previewDecodeEvidence':'Every preview was fully decoded by FFmpeg at render time; cached markers verified here',
        'asrSpeechRangesChecked':speech_count,'asrFormalWordsFullyPreserved':bool(supplement),'asrRemovedCommandsExcluded':bool(supplement),
        'additionalTrimPreviewsChecked':trim_count,'trimEndpointMAESec':trim_metrics,'speechExcludedFromAdditionalTrim':bool(trim),
        'htmlVideoPlayers':page.videos,'existingLocalLinks':checked_links,'textArtifactsScanned':len(text_files),
        'noKnownCredentialsOrSignedMediaUrls':True,'browserPlaybackVerified':False,
        'knownModelOutputSemanticWarnings':summary['schemaWarnings'],
        'notes':['Successful artifact checks do not establish boundary accuracy.',
                 'Only two saved human ranges; qualitative post-response audits are not new ground truth.',
                 'No native Luna video or audio consumption in the analyzed runs.']}
    (OUT/'validation.json').write_text(json.dumps(validation,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(validation,ensure_ascii=False,indent=2))


if __name__=='__main__':
    main()
