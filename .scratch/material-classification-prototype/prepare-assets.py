from pathlib import Path
import sqlite3,json,subprocess,concurrent.futures
out=Path(__file__).parent/'assets'
root=Path.home()/'Library/Application Support/LiveMixcut'
c=sqlite3.connect((root/'data/workbench.db').as_uri()+'?immutable=1',uri=True)
rows=c.execute('select f.sourceName,s.locationJson from live_mixcut_formula_asset_bindings f join live_mixcut_asset_sources s on s.assetId=f.assetId where s.health="healthy" group by f.sourceName').fetchall()
c.close()
codes=['G1','G12','G17','G19','G23','P10','P14','S10','S15','VO11','VO13','G20']
records=[]
for i,code in enumerate(codes):
 name,loc=next((n,l) for n,l in rows if n.startswith(code+'_'))
 src=root/json.loads(loc)['relativePath']
 if not src.exists(): raise FileNotFoundError(src)
 info=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','json',str(src)]))
 duration=min(10,float(info['format']['duration']))
 records.append(dict(id=i+1,code=code,sourceName=name,source=str(src),duration=round(duration,2)))
def render(r):
 ident=f"m{r['id']:02d}"
 subprocess.run(['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-i',r['source'],'-t',str(r['duration']),'-vf','scale=480:-2','-c:v','libx264','-preset','veryfast','-crf','27','-c:a','aac','-b:a','64k','-movflags','+faststart','-y',str(out/(ident+'.mp4'))],check=True)
 subprocess.run(['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-ss',str(min(r['duration']*.5,2)),'-i',str(out/(ident+'.mp4')),'-frames:v','1','-q:v','3','-y',str(out/(ident+'.jpg'))],check=True)
 print(ident,r['code'],r['duration'],flush=True)
with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:list(pool.map(render,records))
(out/'manifest.json').write_text(json.dumps([{k:v for k,v in r.items() if k!='source'} for r in records],ensure_ascii=False,indent=2))
(out/'sample.jpg').unlink(missing_ok=True)
