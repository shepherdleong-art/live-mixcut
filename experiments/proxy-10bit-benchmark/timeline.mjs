import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { _electron } from '@playwright/test';
import { FFMPEG } from './shared.mjs';

const root = path.resolve(process.argv[2]);
const dir = fs.mkdtempSync(path.join(root, 'timeline-'));
const rounds = JSON.parse(fs.readFileSync(path.join(root, 'rounds.json')));
const b = rounds.find(r => r.mode === 'B');
const job = JSON.parse(fs.readFileSync(path.join(b.dataRoot, '../job.json')));
const env = { ...process.env, LIVE_MIXCUT_DATA_ROOT:dir, CREATIVE_STUDIO_DATA_ROOT:dir };
// Bundle the checked-out player without starting a web server or loading application data.
const modules = new Map();
function bundle(file) {
  if (modules.has(file)) return modules.get(file).id;
  const entry = { id: modules.size };
  modules.set(file, entry);
  const resolve = createRequire(file);
  let code = fs.readFileSync(file,'utf8');
  if (file.endsWith('.css')) {
    code = 'module.exports = {};';
    fs.writeFileSync(path.join(dir,'style.css'),fs.readFileSync(file));
  } else if (/\.tsx?$/.test(file)) {
    code = ts.transpileModule(code,{fileName:file,compilerOptions:{
      jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true
    }}).outputText;
  }
  entry.code = code.replace(/process\.env\.NODE_ENV/g,'"production"').replace(/require\(['"]([^'"]+)['"]\)/g,(_,name)=>{
    if(name.startsWith('@/')) name = path.resolve(name.slice(2));
    let target;
    for(const suffix of ['','.ts','.tsx','/index.ts']) {
      try { target = resolve.resolve(name+suffix); break; } catch {}
    }
    if(!target) throw Error(file+' '+name);
    return 'load('+bundle(target)+')';
  });
  return entry.id;
}
bundle(path.resolve('experiments/proxy-10bit-benchmark/player.tsx'));
fs.writeFileSync(path.join(dir,'bundle.js'), 'const modules=['+[...modules.values()].map(m=>'function(module,exports){'+m.code+'\n}').join(',')+'],cache={};function load(i){if(!cache[i]){let m=cache[i]={exports:{}};modules[i](m,m.exports)}return cache[i].exports}load(0)');
fs.writeFileSync(path.join(dir,'index.html'), '<meta charset="utf-8"><link rel="stylesheet" href="style.css"><style>canvas{max-height:600px}video{width:1px;position:absolute}</style><div id="root"></div><script src="bundle.js"></script>');
fs.writeFileSync(path.join(dir,'main.cjs'), `
const {app,BrowserWindow}=require('electron');
app.setPath('userData', __dirname);
app.whenReady().then(()=>{global.win=new BrowserWindow({width:900,height:900,webPreferences:{backgroundThrottling:false}}); win.loadFile('index.html')});
`);
for (const [i,item] of job.items.slice(0,2).entries()) {
  fs.copyFileSync(b.rows[i].savedPath,path.join(dir,i+'.mp4'));
}
for(const hz of [330,550]) {
  const proc = spawnSync(FFMPEG,['-f','lavfi','-i','sine=f='+hz+':d=7','-af','volume=0.01',path.join(dir,hz+'.wav')]);
  if(proc.status) throw Error(proc.stderr);
}
async function run(label) {
  const app = await _electron.launch({args:['--user-data-dir='+dir,path.join(dir,'main.cjs')],env});
  try {
    const page = await app.firstWindow();
    page.on('pageerror',console.error);
    page.on('console',m=>{if(m.type()==='error')console.error(m.text())});
    const cdp = await page.context().newCDPSession(page);
    const properties = [];
    cdp.on('Media.playerPropertiesChanged',e=>properties.push(e));
    await cdp.send('Media.enable');
    await page.reload();
    await page.waitForFunction(()=>window.start,null,{timeout:10000});
    const result = await page.evaluate(()=>window.start());
    fs.writeFileSync(path.join(dir,label+'.json'),JSON.stringify({result,properties},null,2));
    console.log(label,result.summary);
  } finally { await app.close(); }
}
console.log(dir);
await run('idle');
const data = path.join(dir,'data-root');
job.round='busy';
for(const item of job.items){
  const copy=path.join(dir,path.basename(item.path));
  fs.linkSync(item.path,copy);
  item.path=copy;
}
const file=path.join(dir,'job.json');
fs.writeFileSync(file,JSON.stringify(job));
const worker=spawn(process.execPath,['experiments/proxy-10bit-benchmark/worker.mjs'],{env:{...env,BENCH_JOB:file,BENCH_DATA_ROOT:data,BENCH_EVIDENCE:dir},stdio:'inherit'});
const done=new Promise(resolve=>worker.once('exit',resolve));
while(!(fs.existsSync(dir+'/proxy') && fs.readdirSync(dir+'/proxy').length) && worker.exitCode===null) await new Promise(r=>setTimeout(r,100));
await run('busy');
if(await done!==0) throw Error('busy worker failed');
