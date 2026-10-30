// Throwaway diagnostic: replay only UI formal export against a clone of the failed real dataset.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createProductionFixture, poll } from '/Users/liangpeijian/.codex/worktrees/mixcut-review-fixes/实拍混剪-AI-movie-cutting/scripts/live-mixcut-production-fixture.mjs';
const driver='/Users/liangpeijian/.codex/worktrees/mixcut-review-fixes/实拍混剪-AI-movie-cutting';
const require=createRequire(path.join(driver,'package.json')); const { chromium }=require('@playwright/test');
const relocation=process.env.LIVE_MIXCUT_DIAG_BUILD_ROOT || '/private/tmp/live-mixcut-portable-U1yq3M';
const payload=path.join(relocation,'.next/standalone');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mixcut-publish-loop-'));
assert.equal(spawnSync('/bin/cp',['-cR','/private/tmp/live-mixcut-portable-U1yq3M/independent-data/.',root],{encoding:'utf8'}).status,0);
const fixture=await createProductionFixture({buildRoot:relocation,root,launcher:'runtime-entry',evidence:path.join(root,'evidence'),env:{
 CREATIVE_STUDIO_PACKAGING_DIR:'',CREATIVE_STUDIO_FFMPEG:'',CREATIVE_STUDIO_FFPROBE:'',CREATIVE_STUDIO_PACKAGING_NODE:'',
 CREATIVE_STUDIO_SERVER_ROOT:payload,CREATIVE_STUDIO_STANDALONE_SERVER:path.join(payload,'server.js'),
}});
const projectId='f70bc725-8616-4330-9c72-75fc3b7b9d03', batchId='d45389b7-f23c-4b05-aa40-32968641f2d7',planId='78100049-cdcb-445e-88ec-ffa36d447b19';
const base=`/api/live-mixcut/batches/${batchId}`,q=`?projectId=${projectId}`;
const report={root,buildId:fs.readFileSync(path.join(payload,'.next/BUILD_ID'),'utf8').trim(),pageWorkspaceRequests:[],exports:[],phase:'setup'};
let browser,page; const started=Date.now();
try {
 await fixture.start();
 let arrangement=await fixture.request(`${base}/outputs/${planId}/arrangement${q}`);
 const edit=await fixture.request(`${base}/outputs/${planId}/clips${q}`,{type:'set_narration_gain',gainDb:-7,
  expectedOutputVersionId:arrangement.outputVersionId,expectedEditRevision:arrangement.editRevision});
 if(process.env.LIVE_MIXCUT_DIAG_NO_PACKAGING==='1'){
  arrangement=await fixture.request(`${base}/outputs/${planId}/arrangement${q}`);
  await fixture.request(`${base}/outputs/${planId}/clips${q}`,{type:'set_packaging',config:{...arrangement.packaging,enabled:false},
   expectedOutputVersionId:arrangement.outputVersionId,expectedEditRevision:arrangement.editRevision});
 }
 await poll(async()=>{const w=await fixture.request(`${base}/workspace${q}`);return w.cards.find(c=>c.planId===planId)?.approvable;},'public edit check',30_000);
 arrangement=await fixture.request(`${base}/outputs/${planId}/arrangement${q}`);
 const approval=await fixture.request(`${base}/outputs/review${q}`,{decision:'approved',items:[{planId,...arrangement.reviewContext}]});
 assert.equal(approval.results[0].status,'saved');
 browser=await chromium.launch({headless:true,executablePath:path.join(payload,'packaging/runtime/chrome-headless-shell/chrome-headless-shell')});
 page=await browser.newPage({viewport:{width:1760,height:1150}});
 page.on('request',r=>{if(r.url().includes(`${base}/workspace`))report.pageWorkspaceRequests.push(Date.now()-started);});
 page.on('response',async r=>{if(r.url().includes(`${base}/exports?`)&&r.request().method()==='POST')report.exports.push({at:Date.now()-started,response:await r.json()});});
 await page.goto(`${fixture.origin}/live-mixcut/${projectId}`,{waitUntil:'networkidle'});
 await page.getByRole('button',{name:'导出成片',exact:true}).click();
 await page.getByRole('checkbox',{name:'选择成片 1',exact:true}).check();
 if(process.env.LIVE_MIXCUT_DIAG_DEFER_WORKSPACE==='1'){
  let deferred=false;
  await page.route(`**${base}/workspace?**`,async route=>{
   if(deferred)return route.continue();deferred=true;report.deferredWorkspace=true;
   await poll(async()=>{const w=await fixture.request(`${base}/workspace${q}`);
    return w.cards.find(c=>c.planId===planId)?.fullRenderTask?.status==='succeeded';},'defer one real browser GET until render succeeds',60_000);
   await route.continue();
  });
 }
 const trigger=Date.now(); await page.getByRole('button',{name:'正式导出选中项（1）',exact:true}).click();
 report.phase='queued'; report.triggerMs=trigger-started;
 const rendered=await poll(async()=>{const w=await fixture.request(`${base}/workspace${q}`);const c=w.cards.find(c=>c.planId===planId);
  if(c.fullRenderTask?.status==='failed')throw Error(JSON.stringify(c.fullRenderTask));
  return c.fullRenderTask?.status==='succeeded'?c:null;},'real formal render finishes',60_000);
 report.renderSeconds=(Date.now()-trigger)/1000; report.backendRender=rendered.fullRenderTask;
 report.phase='rendered';
 const deadline=Date.now()+6_000; let current;
 do { current=(await fixture.request(`${base}/workspace${q}`)).cards.find(c=>c.planId===planId);
  if(current.exportStatus==='exported')break;
  await new Promise(r=>setTimeout(r,250));
 }while(Date.now()<deadline);
 report.exportStatus=current.exportStatus;report.artifact=current.currentFormalArtifact;
 report.uiStillRendering=await page.getByText('正在渲染',{exact:true}).count();
 await page.screenshot({path:path.join(fixture.evidence,'result.png'),fullPage:true});
 assert.equal(current.exportStatus,'exported','UI must automatically publish after its queued formal render succeeds');
 assert(current.currentFormalArtifact?.video&&current.currentFormalArtifact?.cover);
 assert.equal(fixture.calls.length,0,'this isolated replay performs no AI call');
 report.phase='passed'; console.log('PASS automatic UI publication after real render',JSON.stringify({root,renderSeconds:report.renderSeconds,exports:report.exports.length}));
}catch(e){report.failure=e.stack;console.error('RED automatic UI publication',JSON.stringify({root,phase:report.phase,renderSeconds:report.renderSeconds,exportStatus:report.exportStatus,pageWorkspaceRequests:report.pageWorkspaceRequests,exports:report.exports}));throw e;}
finally{report.elapsedSeconds=(Date.now()-started)/1000;report.fixtureCalls=fixture.calls;fs.writeFileSync(path.join(fixture.evidence,'report.json'),JSON.stringify(report,null,2));if(browser)await browser.close();await fixture.close({keep:true});console.log('DIAGNOSTIC_REPORT='+path.join(fixture.evidence,'report.json'));}
