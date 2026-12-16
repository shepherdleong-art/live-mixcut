const fs=require('fs'),read=f=>fs.readFileSync(f,'utf8'),root='I:/m7-studio/outputs/team-calendar/';
let page=read(root+'page.txt'),html=read(root+'index.html'),d={},counts={};
for(let row of read('updates.txt').trim().split(/\r?\n/)){
 let [k,i,t,...b]=row.split(' ');(d[k]??=[]).push([+i,t,b.join(' ')])
}
for(let row of read('live.tsv').trim().split(/\r?\n/)){
 let date=new Date(+row.split('\t')[0]*1000+28800000).toISOString().slice(0,10),k=date.slice(5).replace('-','');
 if(date>='2026-11-01'&&date<='2026-12-14')counts[k]=(counts[k]||0)+1
}
require('assert').deepStrictEqual(Object.keys(d),Object.keys(counts))
const p=[[2,'成片质量整改',1112],[3,'素材文件夹与原名导入',1113],[5,'Windows 桌面入口',1115],[6,'批量预览代理',1120],[8,'抖音爆文模板',1123],[9,'素材分析提速',1124],[10,'CUDA 预览转码',1125],[12,'识别升级与架构精简',1209],[13,'脚本提取与写稿重试',1209],[14,'口播名额与位置',1209],[15,'逐句配镜与审片补镜',1210],[16,'批量配镜、生成进度与脚本启动',1214]].map(r=>[...r,true]);
const live={d,p,counts,docs:{}};
function sub(x,y){if(!page.match(x instanceof RegExp?x:new RegExp(x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))))throw Error(x);page=page.replace(x,()=>y)}
sub('林视 · 团队工作台迭代日历','林视 · 工作台迭代日历')
sub('</style>',`
.projects{display:flex;gap:4px;background:#e8edf6;border-radius:12px;padding:4px}
.projects button{padding:6px 14px;font-weight:600;color:#485974;border-radius:9px}
.projects button[aria-pressed=true]{background:#3055cf;color:white;box-shadow:0 2px 5px #102b551f}
#mix[aria-pressed=true]{background:#087569}
body.live{--blue:#087569}
.live .hero{background:linear-gradient(112deg,#093c42,#08786c 60%,#5abdae)}
.live .stats,.live .hero p{color:#e2fff6}
.live .selected{background:#f0fbf8;box-shadow:inset 0 0 0 2px var(--blue)}
.live .logo{background:var(--blue)}
@media(max-width:860px){nav{flex-wrap:wrap;height:auto;gap:8px;padding:10px 0 0}.projects{order:3;width:100%;margin-bottom:9px}.projects button{flex:1;font-size:13px;padding:6px 0}}
@media(max-width:440px){h1{font-size:21px}.stats{gap:6px;font-size:10px}.stats span+span{padding-left:6px}.stats strong{margin-right:3px}nav small{font-size:9px}}
</style>`)
sub('</b></div><small>2026','</b></div><div class="projects" role="group" aria-label="选择项目"><button id="team">M7 团队工作台</button><button id="mix">实拍混剪工作台</button></div><small>2026')
sub('<details>', '<details id="mixInfo" hidden><summary>查看统计口径与数据来源</summary><p>实拍混剪工作台 · live-mixcut 主线截至 2026 年 12 月 14 日（4d61119）。按北京时间汇总 11 月 1 日以来的非合并提交，含测试和文档。记录日含 12 月 6 日的方案，改动数只计新增、优化和修复。摘要结合仓库任务记录与架构决策整理。</p><p>这里只统计主线合并记录中明确标注编号的 PR，按合并日列出。M7 日历按创建日列出 PR。筛选仅影响摘要，出处按整日显示。查看 GitHub 记录需要联网及仓库权限。</p></details><details id="teamInfo">')
sub('const {d,p,counts,docs}=', 'const mixData='+JSON.stringify(live)+';\nconst teamData=')
sub(/const \$=id=>.*?week=/,"let d,p,counts,docs,names,url,keys,m=11,key,f,live;const $=id=>document.getElementById(id),week=")
sub(/\$\('stats'\).innerHTML=.*?const keys=Object.keys\(d\).map\(Number\),prs=/s,`const title=document.querySelector('h1'),intro=document.querySelector('.hero p'),teamIntro=intro.textContent;
function selectProject(){
 live=location.hash==='#mix';
 ({d,p,counts,docs}=live?mixData:teamData);
 keys=Object.keys(d).map(Number);
 names=['新增','优化','修复',live?'方案':'待合并'];
 url='https://github.com/shepherdleong-art/'+(live?'live-mixcut':'creative-studio')+'/';
 closeSide();document.body.classList.toggle('live',live);
 $('team').setAttribute('aria-pressed',!live);$('mix').setAttribute('aria-pressed',live);
 $('teamInfo').hidden=live;$('mixInfo').hidden=!live;
 title.textContent=(live?'实拍混剪工作台':'M7 团队工作台')+'迭代日历';
 document.title='林视 · '+title.textContent;
 intro.textContent=live?'从原片导入到审片补镜，回看素材分析、脚本配镜与成片交付的改进。':teamIntro;
 let stats=live?[[keys.length,'个记录日'],[Object.values(d).flat().filter(r=>r[0]<3).length,'项改动'],[p.length,'个 PR 已合并']]:[[keys.length,'个更新日'],[p.filter(r=>r[3]).length,'个 PR 已合并'],[p.filter(r=>!r[3]).length,'个待合并']];
 $('stats').innerHTML=stats.map(([n,t])=>'<span><strong>'+n+'</strong>'+t+'</span>').join('');
 f=-1;$('q').value='';key=m===12?1214:live?1109:1104;render()
}
const prs=`)
sub("textContent=m===11?", "textContent=live?(m===11?'11 月 · 素材整理与爆文配镜':'12 月 · 导出提速与审片补镜'):m===11?")
sub("list.length+' 个更新日'", "list.length+(live?' 个记录日':' 个更新日')")
sub("key=1104;render()", "key=live?1109:1104;render()")
sub("closeSide()};render()",`closeSide()};
$('team').onclick=()=>location.hash='team';$('mix').onclick=()=>location.hash='mix';
window.onhashchange=selectProject;selectProject()`)
sub("('#'+n+' '+v).toLowerCase().includes(s)","/^#\\d+$/.test(s)?s==='#'+n:('#'+n+' '+v).toLowerCase().includes(s)")
fs.writeFileSync('page.txt',page)
fs.writeFileSync('index.html',page.replace('COUNTS',html.match(/"counts":(\{[^}]+\})/)[1]))
console.log(Object.keys(d).length,Object.values(d).flat().length-1,counts)
