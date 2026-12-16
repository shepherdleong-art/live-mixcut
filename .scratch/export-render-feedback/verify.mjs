import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { chromium } from '@playwright/test';
import { packagedChromium } from '../../scripts/live-mixcut-playwright-runtime.mjs';
const batch='9f991edb-6626-44bf-90e8-90745e6d295b', project='e31a8dc5-7cff-4076-b812-75c2e7e64485';
const root=fs.realpathSync(process.argv[2]);
assert(path.dirname(root)===fs.realpathSync(os.tmpdir()) && /^mixcut-rc005-check-\w{6}$/.test(path.basename(root)));
const dir=path.resolve('.scratch/export-render-feedback');
const cwd=path.resolve('.next/standalone');
const build=fs.readFileSync('.next/BUILD_ID','utf8').trim();
const db=new Database(path.join(root,'data/workbench.db'),{readonly:true,fileMustExist:true});
const read=()=>db.prepare(`select p.seq,t.status,t.attemptCount, a.startedAt,a.finishedAt,a.progressJson,a.errorMessage, a.resultJson
from live_mixcut_tasks t join live_mixcut_output_versions v on t.targetId=v.id join live_mixcut_output_plans p on p.id=v.planId
left join live_mixcut_task_attempts a on a.taskId=t.id and a.attemptNumber=t.attemptCount
where t.batchId=? and t.workType='render' and t.targetKind='output_version' order by p.seq`).all(batch);
assert.equal(read().length,0);
const report={build,progress:[],requests:[],errors:[],captures:[],post:[]};
const save=()=>fs.writeFileSync(path.join(dir,'speed.json'),JSON.stringify(report,null,2));
const server=spawn(process.execPath,['runtime/server-entry.js'],{cwd,env:{...process.env,
 LIVE_MIXCUT_DATA_ROOT:root,CREATIVE_STUDIO_DATA_ROOT:root,CREATIVE_STUDIO_APPLICATION_ROOT:process.cwd(),
 CREATIVE_STUDIO_PACKAGING_DIR:path.resolve('packaging'),CREATIVE_STUDIO_SERVER_ROOT:cwd,
 HOSTNAME:'127.0.0.1',NEXT_TELEMETRY_DISABLED:'1'},windowsHide:true,stdio:['ignore','pipe','pipe']});
let origin, browser, page, t0, text='';
const seconds=()=>Math.round((Date.now()-t0)/100)/10;
server.stdout.on('data',data=>{
 text=(text+data).slice(-4000);
 const m=text.match(/__CREATIVE_STUDIO_READY__ (\{[^\n]+\})/);
 if(m&&!origin)origin='http://127.0.0.1:'+JSON.parse(m[1]).port;
 for (const item of String(data).matchAll(/\[export-video\] encoder=(\w+)/g))console.log('encoder',item[1]);
});
server.stderr.on('data',()=>{});
const capture=async name=>{
 await page.screenshot({path:path.join(dir,name+'.png'),timeout:15000});
 report.captures.push({name,sec:seconds()});
};
try {
 for(let i=0;i<120;i++){
   if(server.exitCode!==null)throw Error('test server exited '+server.exitCode);
   if(origin && await fetch(origin,{signal:AbortSignal.timeout(5000)}).then(r=>r.ok).catch(()=>false))break;
   await sleep(500);
 }
 assert(origin);
 console.log('Isolated production server ready',build);
 browser=await chromium.launch({executablePath:packagedChromium,headless:true});
 page=await browser.newPage({viewport:{width:1536,height:960},locale:'zh-CN'});
 page.setDefaultTimeout(60000);
 page.on('pageerror',err=>report.errors.push(err.message.slice(0,160)));
 page.on('response',async response=>{
    if(!t0)return;
    const u=new URL(response.url()),s=u.pathname.split('/').at(-1);
    if(!['tasks','exports','workspace','batches'].includes(s))return;
    const r={sec:seconds(),route:s,scope:u.searchParams.get('scope'),status:response.status()};
    report.requests.push(r);
    if(s==='exports'){
      const j=await response.json().catch(()=>({}));
      report.post.push({...r,pending:j.pending,published:j.published,failed:j.failed,skipped:j.skipped,alreadyPublished:j.alreadyPublished});
      console.log('export response',report.post.at(-1));
    }
 });
 await page.goto(origin+'/live-mixcut/'+project,{waitUntil:'domcontentloaded'});
 const btn=name=>page.getByRole('button',{name,exact:true});
 await btn('导出成片').click();
 await btn('全选可导出（3）').click();
 const start=btn('正式导出选中项（3）');
 await start.waitFor();
 assert(await start.isEnabled());
 t0=Date.now();
 await start.click();
 console.log('click',new Date(t0).toISOString());
 let last='',failed=false;
 while(seconds()<600){
   const ui=await page.evaluate(()=>{
     const cards=[...document.querySelectorAll('[data-testid=batch-export-card]')];
     const main=document.querySelector('main')?.innerText||document.body.innerText;
     const b=[...document.querySelectorAll('button')].find(x=>/^(导出中…|正式导出选中项)/.test(x.innerText));
     return {label:b?.innerText,disabled:b?.disabled,selectedLocked:cards.every(c=>c.querySelector('input')?.disabled),
       done:main.includes('已导出 3 条'),queue:main.match(/正在处理.*排队.*/)?.[0],
       cards:cards.map(c=>c.innerText.slice(0,155)),progress:cards.map(c=>c.querySelector('progress')?.getAttribute('value')??null),
       alert:document.querySelector('[role=alert]')?.innerText?.slice(0,180)};
   });
   const row={sec:seconds(),...ui};
   const key=JSON.stringify(ui);
   if(last!==key){
     last=key;report.progress.push(row);
     console.log(row.sec,ui.label,ui.disabled,ui.cards.map(c=>c.split('\n').at(-1)).join(' / '));
     save();
   }
   if(ui.done){report.totalSec=row.sec;await capture('published');break;}
   if(ui.alert)console.log('alert',ui.alert);
   if(ui.cards.some(c=>c.includes('渲染失败'))||(!ui.disabled && row.sec>2)){failed=true;await capture('error');break;}
   if(ui.queue && !report.captures.some(x=>x.name==='queue'))await capture('queue');
   if(ui.progress.some(x=>Number(x)>0 && Number(x)<1) && ui.cards.some(x=>x.includes('编码视频')) && !report.captures.some(x=>x.name==='encoding'))await capture('encoding');
   if(ui.queue?.includes('已渲染 1/3') && !report.captures.some(x=>x.name==='second'))await capture('second');
   await sleep(350);
 }
 report.renders=read().map(({seq,status,attemptCount,startedAt,finishedAt,errorMessage,resultJson})=>({
   seq,status,attemptCount,startedAt,finishedAt,errorMessage:errorMessage?.slice(0,220),sec:(Date.parse(finishedAt)-Date.parse(startedAt))/1000,
   cache:JSON.parse(resultJson||'{}').segmentCache}));
 console.log('Renders',report.renders);
 const arts=db.prepare('select kind,relativePath,checksum from live_mixcut_artifacts where batchId=?').all(batch);
 report.files=arts.map(a=>{
   const file=path.resolve(root,'storage',a.relativePath);
   assert(file.startsWith(root+path.sep));
   return {kind:a.kind,bytes:fs.statSync(file).size,verified:a.checksum.endsWith(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'))};
 });
 save();
 assert(!failed && report.totalSec && report.renders.length===3 && report.renders.every(x=>x.status==='succeeded'&&x.attemptCount===1));
 assert(report.files.length===6&&report.files.every(x=>x.verified));
 assert.equal(report.post.length,2);
 assert.equal(report.post[1].published,3);
 assert(report.progress.filter(x=>!x.done).every(x=>x.disabled&&x.selectedLocked));
 assert(report.progress.some(x=>x.cards.filter(c=>c.includes('排队中')).length===2));
 assert(report.progress.some(x=>x.progress.some(v=>Number(v)>0&&Number(v)<1)));
 console.log('PASS',report.totalSec,'seconds, polls',report.requests.filter(x=>x.scope==='export').length);
} catch(e) {
 if(page){console.log('page', (await page.locator('main').last().innerText({timeout:4000}).catch(()=>'' )).slice(0,330));}
 throw e;
} finally {
 db.close();
 save();
 if(browser)await browser.close();
 if(origin && server.exitCode===null)await fetch(origin+'/api/shutdown',{method:'POST',signal:AbortSignal.timeout(20000)}).catch(()=>{});
 for(let i=0;i<100 && server.exitCode===null;i++)await sleep(200);
 if(server.exitCode===null)server.kill();
}
