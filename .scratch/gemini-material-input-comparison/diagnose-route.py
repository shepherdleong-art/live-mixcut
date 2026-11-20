import concurrent.futures
import datetime
import json
import time
import requests
from compare import OUT, MODEL, credentials

def probe(kind, base, key):
    started=time.monotonic()
    record={'probe':kind,'requestedModel':MODEL,'startedAt':datetime.datetime.now(datetime.timezone.utc).isoformat()}
    headers={'Authorization':'Bearer '+key,'x-goog-api-key':key,'Content-Type':'application/json'}
    try:
        if kind in ['models_compat','models_native']:
            url=base+('/v1/models' if kind=='models_compat' else '/v1beta/models')
            res=requests.get(url,headers=headers,timeout=(20,60),allow_redirects=False)
        elif kind=='tiny_compat':
            url=base+'/v1/chat/completions'
            payload={'model':MODEL,'messages':[{'role':'user','content':'Return only JSON: {"ok":true}'}],
                     'temperature':0,'max_tokens':64,'response_format':{'type':'json_object'}}
            record['request']=payload
            res=requests.post(url,headers=headers,json=payload,timeout=(20,90),allow_redirects=False)
        else:
            url=base+'/v1beta/models/'+MODEL+':generateContent'
            payload={'contents':[{'role':'user','parts':[{'text':'Return only JSON: {"ok":true}'}]}],
                     'generationConfig':{'temperature':0,'maxOutputTokens':64,'responseMimeType':'application/json'}}
            record['request']=payload
            res=requests.post(url,headers=headers,json=payload,timeout=(20,90),allow_redirects=False)
        record.update({'endpoint':url,'httpStatus':res.status_code})
        data=res.json()
        if kind.startswith('models') and res.ok:
            record['geminiModels']=[m for m in data.get('data',data.get('models',[])) if 'gemini' in str(m.get('id',m.get('name',''))).lower()]
        else:
            record['response']=json.loads(json.dumps(data).replace(key,'<REDACTED>'))
    except Exception as exc:
        record['error']=str(exc).replace(key,'<REDACTED>')[:1000]
    record['elapsedSec']=round(time.monotonic()-started,3)
    directory=OUT/'route-diagnostics';directory.mkdir(exist_ok=True)
    (directory/(kind+'.json')).write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(record,ensure_ascii=False),flush=True)

if __name__=='__main__':
    base,key=credentials()
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda name:probe(name,base,key),['models_compat','models_native','tiny_compat','tiny_native']))
