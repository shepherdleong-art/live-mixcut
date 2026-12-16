import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import assert from 'node:assert/strict';
const batch='9f991edb-6626-44bf-90e8-90745e6d295b', project='e31a8dc5-7cff-4076-b812-75c2e7e64485';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mixcut-rc005-check-'));
console.log('TEST_ROOT',root);
const live='I:/LiveMixcutData';
const src=new Database(path.join(live,'data/workbench.db'),{readonly:true,fileMustExist:true});
assert.equal(src.prepare("select count(*) as n from live_mixcut_tasks where status in ('queued','running') and expectedState='running'").get().n,0);
fs.mkdirSync(path.join(root,'data'));
const dbfile=path.join(root,'data/workbench.db');
fs.writeFileSync(dbfile,src.serialize(),{flag:'wx'});
src.close();
const db=new Database(dbfile);
const copy=rel=>{
  const orig=path.resolve(live,'storage',rel), dest=path.resolve(root,'storage',rel);
  assert(orig.startsWith(path.resolve(live,'storage')+path.sep) && dest.startsWith(path.resolve(root,'storage')+path.sep));
  if(!fs.existsSync(orig))return false;
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.cpSync(orig,dest,{recursive:true,filter: f=>!fs.lstatSync(f).isSymbolicLink()});
  return true;
};
const tasks=db.prepare("select t.id, t.targetId, v.planId,v.arrangementJson from live_mixcut_tasks t join live_mixcut_output_versions v on t.targetId=v.id where t.batchId=? and t.projectId=? and t.workType='render' and t.targetKind='output_version' and t.status='succeeded'").all(batch,project);
assert.equal(tasks.length,3);
for(const t of tasks){
  const j=JSON.parse(t.arrangementJson);
  const music=[...t.arrangementJson.matchAll(/"(bgm\/[^"]+\.mp3)"/g)].map(x=>x[1]);
  assert(music.length && music.every(copy));
  console.log('music',music.length,'audio',j.audioPlan?.sources?.map(a=>a.kind));
}
for(const a of db.prepare("select resultJson from live_mixcut_task_attempts a join live_mixcut_tasks t on t.id=a.taskId where t.batchId=? and t.workType='render' and t.targetKind='output_version_cover' and a.status='succeeded'").all(batch)) assert(copy(JSON.parse(a.resultJson).coverRelativePath));
console.log('narration',copy('live-mixcut/narration/'+crypto.createHash('sha256').update(project).digest('hex')),'packaging',copy('packaging'));
db.transaction(()=>{
  for(const t of tasks){
    db.prepare('update live_mixcut_output_plans set currentArtifactId=NULL where id=?').run(t.planId);
    db.prepare('delete from live_mixcut_artifacts where outputPlanId=?').run(t.planId);
    db.prepare('delete from live_mixcut_task_attempts where taskId=?').run(t.id);
    db.prepare('delete from live_mixcut_tasks where id=?').run(t.id);
  }
})();
db.close();
console.log('READY',root);

