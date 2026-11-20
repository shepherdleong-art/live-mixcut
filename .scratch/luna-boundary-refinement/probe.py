import base64
import datetime
import json
import pathlib
import sqlite3
import time
import requests

ROOT=pathlib.Path(__file__).resolve().parents[2]
PREV=ROOT/'outputs/verification/gemini-material-input-comparison'
OUT=ROOT/'outputs/verification/luna-boundary-refinement'
OUT.mkdir(parents=True,exist_ok=True)

def credentials():
    db=sqlite3.connect(pathlib.Path('I:/LiveMixcutData/data/workbench.db').as_uri()+'?mode=ro',uri=True)
    db.execute('PRAGMA query_only=ON')
    base,key,model,scope=db.execute("SELECT baseUrl,apiKey,model,executionScope FROM script_providers WHERE id='gpt'").fetchone()
    db.close()
    assert 'luna' in model.lower() and key and scope=='company'
    return base.rstrip('/'),key,model

def run():
    base,key,model=credentials()
    record={'requestedModel':model,'endpoint':base,'startedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'probes':[]}
    headers={'Authorization':'Bearer '+key,'Content-Type':'application/json'}
    for path in ['/v1/models','/model/info']:
        p={'path':path}
        try:
            r=requests.get(base+path,headers=headers,timeout=(5,15));p['httpStatus']=r.status_code
            raw=r.json()
            if path=='/v1/models':p['models']=[{k:m.get(k) for k in ['id','owned_by']} for m in raw.get('data',[])]
            else:
                p['models']=[{'name':m.get('model_name'),'model_info':{k:v for k,v in m.get('model_info',{}).items() if k in ['supports_vision','supports_audio_input','supports_video_input','mode','max_input_tokens']}} for m in raw.get('data',[])]
        except Exception as exc:p['error']=type(exc).__name__
        record['probes'].append(p)
    print(json.dumps(record,ensure_ascii=False),flush=True)
    # Direct media pilot: no labels, references or previous model results.
    video=PREV/'S01/full-video.mp4'
    payload={'model':model,'temperature':1,'max_tokens':1000,'messages':[{'role':'user','content':[
        {'type':'text','text':'描述这段视频中的主体，以及开头、中段、结尾的运镜变化。如果没有收到可读取的视频，请明确说明，不能猜测。只输出简短 JSON。'},
        {'type':'video_url','video_url':{'url':'data:video/mp4;base64,'+base64.b64encode(video.read_bytes()).decode()}}
    ]}],'response_format':{'type':'json_object'}}
    p={'type':'video_url_inline','requestedModel':model,'media':'S01/full-video.mp4'};start=time.monotonic()
    try:
        r=requests.post(base+'/v1/chat/completions',headers=headers,json=payload,timeout=(10,120))
        p['httpStatus']=r.status_code;raw=r.json()
        if r.ok:
            p.update({'responseModel':raw.get('model'),'usage':raw.get('usage'),'text':raw.get('choices',[{}])[0].get('message',{}).get('content')})
        else:
            err=raw.get('error',{});p['errorType']=err.get('type') if isinstance(err,dict) else None
            # Error bodies can contain keys/URLs. Keep a short sanitized message only.
            msg=str(err.get('message','')) if isinstance(err,dict) else str(err)
            msg=msg.replace(key,'<REDACTED>')
            import re
            msg=re.sub(r'https?://[^\s\"<>]+','<URL>',msg)
            msg=re.sub(r'data:[^\s\"<>]+','<MEDIA>',msg)
            p['error']=msg[:1800]
    except Exception as exc:p['error']=type(exc).__name__
    p['elapsedSec']=round(time.monotonic()-start,3);record['probes'].append(p)
    (OUT/'capability-probe.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(p,ensure_ascii=False),flush=True)

if __name__=='__main__':run()
