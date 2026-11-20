import base64
import concurrent.futures
import json
import requests
from compare import OUT, MODEL, credentials

def count(fps, base, key):
    data=base64.b64encode((OUT/'S01/full-video.mp4').read_bytes()).decode()
    body={'contents':[{'role':'user','parts':[{'inlineData':{'mimeType':'video/mp4','data':data},'videoMetadata':{'fps':fps}},{'text':'Describe the camera motion.'}]}]}
    record={'fpsRequested':fps,'requestedModel':MODEL,'endpoint':base+'/v1beta/models/'+MODEL+':countTokens'}
    try:
        res=requests.post(record['endpoint'],headers={'Authorization':'Bearer '+key,'x-goog-api-key':key},json=body,timeout=(20,60),allow_redirects=False)
        raw=res.json()
        safe={k:raw[k] for k in ['modelVersion','usageMetadata','totalTokens','error'] if k in raw}
        safe['responseFields']=list(raw)
        record.update({'httpStatus':res.status_code,'response':json.loads(json.dumps(safe).replace(key,'<REDACTED>'))})
    except Exception as exc:
        record['error']=str(exc).replace(key,'<REDACTED>')[:1000]
    (OUT/'route-diagnostics'/f'fps-{fps}-count.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(record,ensure_ascii=False),flush=True)

if __name__=='__main__':
    base,key=credentials()
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda fps:count(fps,base,key),[1,4]))
