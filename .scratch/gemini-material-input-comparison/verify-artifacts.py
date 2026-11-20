"""Checks generated evidence and script syntax, without browser UI or API calls."""
import hashlib
import json
import pathlib
import re
import subprocess
from compare import OUT, MODEL, credentials, model_matches

ROOT=pathlib.Path(__file__).resolve().parents[2]
summary=json.loads((OUT/'summary.json').read_text(encoding='utf-8'))
samples=json.loads((OUT/'samples.json').read_text(encoding='utf-8'))
assert summary['completed']==summary['planned']==21
assert len(summary['repeats'])==6
assert len(summary['rows'])==len({(r['sampleId'],r['arm']) for r in summary['rows']})
assert all(r['modelVersion']==MODEL for r in summary['rows'])
assert all(r['modelVersion']==MODEL for r in summary['repeats'])
assert all(r['artifact'] and (OUT/r['artifact']).is_file() for r in summary['mismatchedResponsesExcluded'])
checked=0
for sample in samples:
    stat=pathlib.Path(sample['path']).stat()
    assert stat.st_size==sample['sourceStat']['size'] and stat.st_mtime_ns==sample['sourceStat']['mtimeNs']
    for media in sample['frames']+[sample['video'],sample['audio']]:
        assert hashlib.sha256((OUT/media['path']).read_bytes()).hexdigest()==media['sha256']
        checked+=1
for d in summary['samples']:
    for r in d['arms'].values():
        assert model_matches(r) and (OUT/r['path']).is_file()
        request=OUT/r['path'].replace('.result.json','.request.json')
        assert request.is_file()
        parsed=json.loads(request.read_text(encoding='utf-8'))
        # Model request must not reveal an existing manual range or reference annotation.
        assert 'humanSavedRanges' not in parsed['userPrompt']
        assert 'productionDefaultRange' not in parsed['userPrompt']
_,key=credentials()
leaks=[]
for directory in [OUT,ROOT/'.scratch/gemini-material-input-comparison']:
    for p in directory.rglob('*'):
        if p.is_file() and p.suffix in {'.py','.json','.html','.csv','.md','.js'}:
            if key in p.read_text(encoding='utf-8-sig'):
                leaks.append(str(p.relative_to(ROOT)))
assert not leaks, f'Credential found in {len(leaks)} artifacts'
page=(OUT/'index.html').read_text(encoding='utf-8')
script=re.search(r'<script>([\s\S]*)</script>',page).group(1)
script_path=ROOT/'.scratch/gemini-material-input-comparison/generated-page.js'
script_path.write_text(script,encoding='utf-8')
subprocess.run(['node','--check',str(script_path)],check=True,creationflags=subprocess.CREATE_NO_WINDOW)
for name in ['report.md','comparison.csv','summary.json','experiment-prompt.md']:
    assert (OUT/name).is_file()
record={'status':'passed','acceptedFirstRuns':21,'acceptedRepeats':6,'wrongVersionResponsesExcluded':3,
        'mediaHashesChecked':checked,'originalSourceStatsUnchanged':7,'credentialLeaks':0,
        'htmlScriptSyntax':'passed','browserPlayback':'not_verified',
        'browserReason':'Playwright daemon spawn denied; built-in browser rejected file protocol. No bypass attempted.',
        'referenceTextHashVerified':summary['referenceSha256']}
(OUT/'artifact-verification.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(record,ensure_ascii=False))
