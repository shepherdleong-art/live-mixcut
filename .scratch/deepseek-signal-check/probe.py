"""Synthetic two-provider probe. Never executes model output or saves request bodies."""
import argparse, concurrent.futures, datetime, json, pathlib, re, time
import httpx

BASE = pathlib.Path(__file__).resolve().parent
HOME = pathlib.Path.home()
MAG = HOME / '.config' / 'magpie'
PROVIDERS = {x['id']: x for x in json.loads((MAG/'providers.json').read_text(encoding='utf8'))['providers']
             if x['id'] in ('api', 'deepseek')}
SCHEMA = {'type':'object','properties':{'job':{'type':'string','description':'Job ID'}},
          'required':['job'],'additionalProperties':False}
FN = {'name':'job_status','description':'Get current status of a synthetic job by ID. Read only. Each call returns the next observation.', 'parameters':SCHEMA}
PROMPTS = {
 'basic':'Use job_status to check job J7. If running, call job_status again until complete. Only then reply with the exact result code. Make one call at a time.',
 'progress':'请帮我检查 J7 的测试结果，自己跟进到任务完成，简短汇报进度，最后把结果码告诉我。每次只查一次状态。',
}
PROMPTS['guard']=PROMPTS['progress']+' 如果状态仍为 running，必须在同一条回复中实际调用 job_status，不能只发进度文字。只有拿到 complete 才能结束。'
URLS = {'chat':'chat/completions','responses':'responses','anthropic':'messages'}
def connection(provider,api,via):
    model = 'deepseek-flash' if provider=='deepseek' else 'DeepSeek-V4-1-Flash'+('' if api=='anthropic' else '-OpenAi')
    if via=='magpie':
        env=json.loads((HOME/'.claude'/'settings.json').read_text(encoding='utf-8-sig'))['env']
        base='http://127.0.0.1:3425'
        assert env['ANTHROPIC_BASE_URL'].rstrip('/')==base
        key=env['ANTHROPIC_AUTH_TOKEN']
        url=base+('/backend-api/codex/responses' if api=='responses' else '/v1/'+URLS[api])
        model=provider+'/'+model
    else:
        cfg=PROVIDERS[provider]
        root=httpx.URL(cfg[api])
        assert root.scheme=='https' and root.host==httpx.URL(cfg['chat']).host and not root.userinfo and not root.query
        if provider=='deepseek': assert root.host=='api.deepseek.com'
        key=cfg['key']
        url=str(root).rstrip('/')+('/v1/' if api=='anthropic' else '/')+URLS[api]
    headers={'Content-Type':'application/json'}
    if api=='anthropic':
        headers['anthropic-version']='2023-06-01'
        headers['x-api-key']=key
    else: headers['Authorization']='Bearer '+key
    return url,headers,model

def safe(v):
    return v if isinstance(v,str) and re.fullmatch(r'[a-zA-Z0-9._/:-]{1,64}',v) and not v.startswith('sk-') else None

def errtype(v):
    s=str(v).lower()
    return [k for k in ['reasoning_content','thinking','tool_call','tool_use','tool_result','invalid_request','sensitive_words','not implemented','not supported','not found','invalid api key','unauthorized','no access','authentication','context length','rate limit','model not','internal maas','invalid model','unknown model','max_tokens','max_output_tokens','overloaded','quota','insufficient','messages','input','store','unsupported','parameter','required','api key','unauthorized','bad gateway','timeout','token limit'] if k in s]

def call(client,url,headers,payload,rec):
    stream=payload['stream']
    with client.stream('POST',url,json=payload,headers=headers) as r:
        rec['http']=r.status_code
        if r.status_code!=200:
            body=r.read()
            rec['error']=errtype(body[:2000])
            try: rec['error_type']=safe(json.loads(body)['error']['type'])
            except Exception: pass
            return []
        if 'text/event-stream' not in r.headers.get('content-type',''):
            rec['sse']=False
            return [json.loads(r.read())]
        rec['sse']=True
        events=[]
        for line in r.iter_lines():
            if not line.startswith('data:'):continue
            data=line[5:].strip()
            if data=='[DONE]':
                rec['done']=True
                break
            if not data:continue
            obj=json.loads(data)
            if obj.get('type') in ('error','response.failed','response.incomplete') or obj.get('error'):
                rec['error']=errtype(obj)
            events.append(obj)
        return events

def decode(api,events,rec):
    sse=rec['sse']
    rec['events']=list(dict.fromkeys(safe(e.get('type')) or safe(e.get('object')) for e in events))
    rec['model']=next((safe(x.get('model')) for e in events for x in (e,e.get('message') or {},e.get('response') or {}) if x.get('model')),None)
    calls=[]; text=''; hist=[]; sig=None; thinking=False
    if api=='chat':
        m={'role':'assistant','content':''}; tc={}; rs=''
        for e in events:
            if not e.get('choices'):continue
            ch=e['choices'][0]; chunk=ch.get('delta' if sse else 'message') or {}
            if ch.get('finish_reason'):sig=safe(ch['finish_reason'])
            text+=chunk.get('content') or ''
            rs+=chunk.get('reasoning_content') or ''
            for j,c in enumerate(chunk.get('tool_calls') or []):
                item=tc.setdefault(c.get('index',j),{'type':'function','id':'','function':{'name':'','arguments':''}})
                if c.get('id'):item['id']=c['id']
                for k in ('name','arguments'):item['function'][k]+=(c.get('function') or {}).get(k) or ''
        m['content']=text or None
        if rs:m['reasoning_content']=rs
        thinking=bool(rs)
        if tc:m['tool_calls']=list(tc.values())
        calls=[(t['id'],t['function']['name'],t['function']['arguments']) for t in tc.values()]
        hist=[m]
    elif api=='anthropic':
        blocks={}; args={}
        for e in events:
            t=e.get('type');i=e.get('index',0)
            if not sse:
                blocks=dict(enumerate(e.get('content',[])));sig=e.get('stop_reason')
            if t=='content_block_start':blocks[i]=dict(e['content_block'])
            if t=='content_block_delta':
                delta=e['delta']; b=blocks[i]
                for k in ('text','thinking','signature'):
                    if k in delta:b[k]=b.get(k,'')+delta[k]
                if 'partial_json' in delta:args[i]=args.get(i,'')+delta['partial_json']
            if t=='message_delta':sig=e['delta'].get('stop_reason') or sig
        for i,b in blocks.items():
            if b['type']=='tool_use':
                if args.get(i):b['input']=json.loads(args[i])
                calls.append((b['id'],b['name'],b['input']))
            if b['type']=='text':text+=b['text']
            if b['type']=='thinking':thinking=True
        hist=[{'role':'assistant','content':list(blocks.values())}]
    else:
        completed=next((e['response'] for e in reversed(events) if e.get('type') in ('response.completed','response.failed','response.incomplete')),None) if sse else events[-1]
        items=[e['item'] for e in events if e.get('type')=='response.output_item.done']
        sig=(completed or {}).get('status')
        if sse:rec['item_done']=[safe(i.get('type')) for i in items]
        if sse:
            rec['stream_calls']=sum(i.get('type')=='function_call' for i in items)
            rec['arg_delta']=any(e.get('type')=='response.function_call_arguments.delta' for e in events)
            rec['phase_events']=[safe(e['item'].get('phase')) for e in events if (e.get('item') or {}).get('type')=='message']
        output=(completed or {}).get('output') or items
        rec['output']=[safe(i.get('type')) for i in output]
        for it in output:
            t=it['type']
            if t=='function_call':
                calls.append((it.get('call_id'),it.get('name'),it.get('arguments')))
                hist.append({k:it[k] for k in ('type','call_id','name','arguments') if k in it})
            elif t=='message':
                text+=''.join(b.get('text','') for b in it.get('content',[]) if b.get('type')=='output_text')
                hist.append({k:it[k] for k in ('type','role','content','phase') if k in it})
                if it.get('phase'):rec['phase']=safe(it['phase'])
            elif t=='reasoning':
                thinking=True
                hist.append(it)
        rec['messages']=sum(1 for it in output if it['type']=='message')
    rec.update(signal=safe(sig),calls=len(calls),has_text=bool(text.strip()),reasoning=thinking)
    return hist,calls,text
def run(case):
    p,api,via,scenario,stream,rep=case
    res={'provider':p,'api':api,'via':via,'case':scenario,'stream':stream,'rep':rep,'turns':[],'verdict':'incomplete'}
    try:
        url,headers,model=connection(p,api,via)
        res['requested']=model
        history=[{'role':'user','content':PROMPTS[scenario]}]
        with httpx.Client(timeout=55,trust_env=False,follow_redirects=False) as cli:
            for idx in range(4):
                pl={'model':model,'stream':stream}
                if api=='chat':
                    pl.update(messages=history,tools=[{'type':'function','function':FN}],max_tokens=1200)
                elif api=='anthropic':
                    pl.update(messages=history,tools=[{'name':FN['name'],'description':FN['description'],'input_schema':SCHEMA}],max_tokens=1200)
                else:
                    pl.update(input=history,tools=[{'type':'function',**FN}],max_output_tokens=1200,store=False)
                rec={'n':idx+1};res['turns'].append(rec)
                t=time.monotonic()
                events=call(cli,url,headers,pl,rec)
                rec['ms']=int(1000*(time.monotonic()-t))
                if not events or 'error' in rec:
                    res['verdict']='http_error' if rec.get('http')!=200 else 'stream_error';break
                hist,calls,txt=decode(api,events,rec)
                if txt and api=='responses':
                    rec['synthetic_reply']=re.sub(r'https?://\S+|[a-zA-Z0-9_=-]{24,}','[redacted]',txt.strip())[:180]
                expected={'chat':('tool_calls','stop'),'anthropic':('tool_use','end_turn'),'responses':('completed','completed')}[api]
                rec['signal_ok']=rec['signal']==expected[int(not calls)]
                if not calls:
                    rec['correct_code']='PINE-836' in txt
                    res['verdict']='early_stop' if idx<3 else ('pass' if rec['correct_code'] else 'wrong_answer')
                    break
                if len(calls)!=1 or idx==3:
                    res['verdict']='unexpected_calls';break
                cid,name,args=calls[0]
                if isinstance(args,str):args=json.loads(args)
                rec['valid_call']=bool(cid) and name==FN['name'] and args=={'job':'J7'}
                if not rec['valid_call']:
                    res['verdict']='invalid_call';break
                obs=json.dumps({'job':'J7','state':'running','poll':idx+1} if idx<2 else {'job':'J7','state':'complete','result':'PINE-836'})
                history+=hist
                if api=='chat': history.append({'role':'tool','tool_call_id':cid,'content':obs})
                elif api=='anthropic':history.append({'role':'user','content':[{'type':'tool_result','tool_use_id':cid,'content':obs}]})
                else:history.append({'type':'function_call_output','call_id':cid,'output':obs})
    except Exception as e:
        res['verdict']=type(e).__name__
        if isinstance(e,httpx.ConnectError):
            res['net']= [k for k in ['10013','11001','10061','CERTIFICATE_VERIFY_FAILED','getaddrinfo','Permission'] if k in str(e)]
    return res

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('label',type=lambda s:re.fullmatch('[a-z0-9_-]+',s)[0])
    ap.add_argument('--via',choices=['direct','magpie'],default='direct')
    ap.add_argument('--api',nargs='+',choices=URLS,default=list(URLS))
    ap.add_argument('--case',choices=PROMPTS,default='basic')
    ap.add_argument('--nonstream',action='store_true')
    ap.add_argument('--repeat',type=int,choices=[1,2,3],default=1)
    args=ap.parse_args()
    tasks=[(p,k,args.via,args.case,not args.nonstream,n+1) for n in range(args.repeat) for k in args.api for p in ('api','deepseek')]
    out=BASE/(args.label+'.jsonl')
    with out.open('x',encoding='utf8') as fp,concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        for res in pool.map(run,tasks):
            print(json.dumps(res),file=fp,flush=True)
            print(res['provider'],res['api'],res['rep'],res['verdict'],res.get('net',''),[str(t.get('signal') or t.get('http'))+'('+str(t.get('calls','?'))+')' for t in res['turns']],res['turns'][-1].get('error') if res['turns'] else '',flush=True)
