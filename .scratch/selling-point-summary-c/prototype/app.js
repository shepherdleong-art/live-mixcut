const $=s=>document.querySelector(s)
const routes={film:'M3 4h18v16H3z M7 4v16M17 4v16M3 9h4m10 0h4M3 15h4m10 0h4M7 12h10',folder:'M2 6a2 2 0 012-2h5l3 3h8a2 2 0 012 2v9a2 2 0 01-2 2H4a2 2 0 01-2-2z',photo:'M3 4h18v16H3z M3 16l5-5 4 4 4-5 5 6 M9 8a1 1 0 11-2 0 1 1 0 012 0',check:'M4 12l5 5L20 6',right:'M9 6l6 6-6 6',arrow:'M4 12h16m-6-6 6 6-6 6',back:'M20 12H4m6-6-6 6 6 6',close:'M6 6l12 12M6 18 18 6',search:'M16 16l5 5M18 10a8 8 0 11-16 0 8 8 0 0116 0',bolt:'M13 2L4 14h7l-1 8 10-13h-8z',more:'M6 9l6 6 6-6',refresh:'M3 10a9 9 0 11.6 6M3 4v6h6',pause:'M9 5v14M15 5v14',book:'M12 6q-4-3-10-1v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',box:'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z',sliders:'M3 7h6m4 0h8M3 17h11m4 0h3M9 4v6h4V4zM14 14v6h4v-6z',cross:'M12 4v16M4 12h16',play:'M7 4v16l13-8z',clock:'M12 7v5l4 2M21 12a9 9 0 11-18 0 9 9 0 0118 0',spark:'M10 4Q10 13 2 13Q10 13 10 22Q10 13 18 13Q10 13 10 4M19 2v6m-3-3h6',zoom:'M16 16l5 5M18 10a8 8 0 11-16 0 8 8 0 0116 0M6 10h8m-4-4v8'}
const icon=(id,size=16)=>`<svg width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d="${routes[id]}"/></svg>`
const btn=(key,label,cls='btn',symbol='',disabled=false,title='')=>`<button type="button" data-do="${key}" class="${cls}" ${disabled?'disabled':''} ${title?`title="${title}" aria-label="${title}"`:''}>${symbol?icon(symbol):''}${label}</button>`
const pill=(text,t='')=>`<span class="pill ${t}">${text}</span>`
const img=(id,cls='')=>`<img class="${cls}" alt="${names[id]||'详情页缩略图'}" src="${D.img[id]||D.detail}">`
const names={1111:'卧室全景',1158:'床边走道',1182:'低角度看床腿',1175:'手摸实木床边',1181:'圆柱床腿',1173:'手机对比床腿',1174:'床腿近景',1200:'卷尺测量',1119:'床铺全貌',1138:'床头软包',1161:'木框与床品',1176:'手摸床框',1207:'床架全景',1212:'松木排骨架',1211:'排骨架间距',1209:'床架俯拍',1215:'床架运镜',1193:'床上阅读全景',1188:'靠着床头读书',1136:'软包与木框',1150:'床头木边',1169:'置物空间',1177:'放入绘本',1178:'取走绘本',1179:'绘本细节',1184:'后靠体验',1170:'按压软包',1107:'卧室侧全景',1192:'翻看绘本',1206:'原木床架',1191:'睡前阅读',1131:'床尾全景',1213:'排骨架体验'}
const ids=[1177,1178,1111,1181,1170,1212,1192,1158,1173,1169,1184,1136,1207,1150,1206,1119,1107,1131,1182,1175,1174,1200,1138,1161,1176,1211,1209,1215,1193,1188,1179,1191,1213]
const groups=[
['床头置物，绘本随手拿放','手从床头拿书或把书放回，分别标记动作方向。',[1177,1178,1169,1179],'有镜头',['床头可放玩具和绘本']],
['床腿内收，床边留出落脚的位置','床腿相对床沿的位置可见。手机对比只用于展示比例。',[1181,1182,1173,1174],'有镜头',['床腿内收，减少磕碰','圆柱形原木床腿']],
['宽厚软靠背，适合睡前阅读','有人物后靠和手按软包。填充材料需查阅详情页。',[1184,1188,1170,1192,1191,1193],'有镜头',['软包靠背与白鹅毛填充']],
['排骨架与双龙骨支撑','拍到了排骨架，底部龙骨数量需复核。',[1212,1207,1211,1209,1215,1213],'部分匹配',['松木排骨架与固定方式','木条宽度、厚度与间距','双龙骨支撑','龙骨承重标注','床架承重标注']],
['三面齐边，床边方便通行','侧面和床尾都有画面，可以看床身与床垫的关系。',[1158,1131,1111,1119,1107],'有镜头',['床身三面齐边']],
['木床框架与连接工艺','可见木纹和框架。连接处是否为榫卯，需查看近景。',[1175,1176,1150,1161,1206],'待确认',['整床无胶工艺','榉木和木蜡油','床架结构与实木床腿','软包与床身连接工艺','原木整切与拼板','榫卯与五金连接','原木用料','木蜡油与打磨工艺']],
['靠包面料与拆洗','有面料局部，尚未找到拆下布套的动作。',[1138,1136],'部分匹配',['半青皮和雪尼尔可选','面料耐弯折','皮料厚度和取材','面料耐磨与抗勾丝','布套拆洗，仅适用布艺款']],
['床面高度，孩子上下床','需要完整上下床的动作。卷尺画面只能说明尺寸。',[],'缺镜',['床高与适配床垫厚度']],
['规格、认证与检测资料','仅作写稿时的详情页依据，不要求实拍验证。',[],'仅资料',['木材认证资料','检测项目与适用范围','面料等级与检测条件','木材含水率与强度数据']]
]
const shots={1177:'手把绘本放进床头置物槽，松手后封面露在外面。',1178:'手从床头置物槽拿走绘本，不能用来演示放入。',1170:'手指按压软包表面。只能说明按压状态，无法证明填充成分。',1181:'低角度能看到圆柱形床腿与床沿的相对位置。',1200:'卷尺测量局部，未拍到上下床动作。'}
const filters=['全部','有镜头','部分匹配','待确认','缺镜','仅资料']
const folders=['全部素材','氛围开头','卖点过程验证','体验过程验证','未分类']
const folder=id=>[1107,1111,1119,1131,1193,1266].includes(id)?1:[1192,1177,1178,1184,1188,1191,1213,1170,1175,1176].includes(id)?3:id===1200?4:2
const models=['公司 DeepSeek · V4.1 Flash','公司 GPT · Luna']
let s, timer, alarm
const initial=()=>({video:true,detail:true,stage:'ready',time:0,page:1,tab:'media',folder:0,filter:0,id:1177,query:'',group:null,expanded:0,sel:groups.map((g,j)=>g[4].map((_,k)=>j<3||j===3&&k<2||j===4)),model:0,queue:[...ids],frozen:false,failed:false,mode:'',platform:'淘宝信息流',count:3,back:false})
s=initial()
const ready=()=>s.stage==='done',busy=()=>['run','paused','error'].includes(s.stage),pointsReady=()=>s.detail&&(s.time>=5||ready()),proxy=()=>Math.min(Math.max(0,s.time*2-1),33),proc=()=>Math.max(0,Math.min(proxy(),(s.time-(s.detail?5:0))*2,33)), selected=()=>s.sel.slice(0,8).filter(v=>v.some(Boolean)).length
const tone=t=>({'有镜头':'green','部分匹配':'blue','待确认':'amber','缺镜':'red','仅资料':'gray'}[t]||'')
const missing=()=>s.failed?s.queue[32]:null
function notify(msg){clearTimeout(alarm);$('#toast').textContent=msg;$('#toast').className='on';alarm=setTimeout(()=>$('#toast').className='',2600)}
function header(){
 return `<header><div class="brand"><i>${icon('bolt',21)}</i>实拍混剪<span>XQ15A ${icon('right',12)} 批次 02</span></div><nav>${['准备素材','脚本与口播','检查成片','导出成片'].map((t,i)=>btn('page:'+i,`<span>${i===0&&ready()?icon('check',13):i+1}</span>${t}`,s.page===i+1?'step active':'step','',i>1,i>1?'本次原型仅演示前两步，后续沿用原工作台':t)).join(icon('right',13))}</nav>
 <div class="tools">${btn('demo','原型演示'+icon('more',13),'soft','sliders')}${btn('reset','','square','refresh',false,'重置演示')}</div></header>`
}
function title(){
 const a=s.page===1
 return `<div class="title"><h1>${a?'准备素材':'脚本与口播'}</h1><span class="sub">${a?'XQ15A　/　批次 02':(window.scriptSection?.()||'准备脚本　/　AI 写脚本')}</span><div class="sp"></div>${a?`<span class="sub">AI 模型</span><select aria-label="AI 模型" id="model" ${busy()?'disabled':''}>${models.map((m,i)=>`<option value="${i}" ${s.model===i?'selected':''}>${m}</option>`).join('')}</select>`:btn('page:0','返回准备素材','btn','back')}${a?btn('page:1','脚本与口播 '+icon('arrow'),'btn '+(ready()?'primary':''),'',!ready()):''}</div>`
}
function step(name,description,p,action){
 const complete=p>=100
 return `<button class="progress" data-do="${action}"><div class="row"><strong>${name}</strong><div class="sp"></div>${complete?pill('完成','green'):''}${icon('right',15)}</div><div class="muted">${description}</div><div class="track"><i class="${complete?'green':''}" style="width:${Math.min(p,100)}%"></i></div></button>`
}
function prep(){
 if(s.stage==='ready')return `<div class="prepare pane">
 ${[0,1].map((k)=>{const ok=k?s.detail:s.video;return `<button class="source" data-do="${k?'detail':'video'}"><div class="logo">${icon(k?'photo':'folder',22)}</div><div><strong>${k?'商品详情页':'实拍素材'}</strong>　${ok?pill(k?'1 张':'33 条','blue'):pill(k?'选填':'待添加')}<p>${ok?k?'XQ15A · 详情页.jpg':'原路径登记 · 不复制原片':k?'添加后可按卖点找镜头':'选择本机视频或文件夹'}</p></div><span class="sp"></span><span class="link">${ok?'管理':'添加'} ${icon('right',14)}</span></button>`}).join('')}
 <div class="begin">${btn('start',s.detail?'开始准备':'仅分析素材','btn primary wide','play',!s.video)}<small>${s.detail?'提取卖点，同时逐条生成代理':'跳过卖点，按通用方式看画面'}</small></div></div>`
 const n=proc(),p=proxy(),t=s.time
 if(ready())return `<div class="result pane row">${pill(icon('check',14)+' 准备完成','green')}<span>预览代理 33 / 33</span><span>素材分析 33 / 33</span>${s.detail?'<span>28 条资料归纳为 8 个核心卖点</span>':'<span>通用分析 · 未导入详情页</span>'}<div class="sp"></div>${s.back?btn('return','返回准备脚本','link','back'):btn('queue','代理队列','link')}${btn('manage','管理导入','link')}</div>`
 return `<div class="prepare working pane">
 ${step('预览代理',p===33?'33 / 33 条':p+' / 33 条　'+(s.frozen?'已暂停':D.code[s.queue[p]]+' 生成中'),p/33*100,'queue')}
 ${s.detail?step('提取卖点',t>=5?'28 条资料 → 8 个核心卖点':['读取详情页','读取详情页','核验详情页原文','归纳重复卖点','整理画面需求'][t],t*20,'progress'):''}
 ${step(n===33&&s.detail?'卖点对照':'素材分析',!pointsReady()&&s.detail?'等待卖点整理完成':n===33?'正在核对对应镜头':s.failed?'M100 失败 · 已完成 32 / 33 条':n+' / 33 条　'+(s.detail?'按卖点分析':'通用分析'),n===33&&s.detail?82:n/33*100,'progress')}
 <div class="begin">${s.failed?btn('retry','仅重试失败项','btn primary','refresh'):btn('pause',s.frozen?'继续准备':'暂停演示','btn',s.frozen?'play':'pause')} ${s.failed?btn('progress','查看失败原因','link'):btn('finish','直接看结果','link')}</div></div>`
}

const current=()=>s.group===null?null:groups[s.group]
function visible(){
 return ids.filter(i=>(s.group===null||current()[2].includes(i))&&(!s.folder||folder(i)===s.folder)&&(D.code[i]+names[i]+i+(shots[i]||'')).toLowerCase().includes(s.query.trim().toLowerCase()))
}
function mediaContent(){
 if(!s.video)return `<div class="empty"><div>${icon('film',36)}<h2>导入实拍视频</h2><p>选择示例文件夹，模拟登记本机原片。</p>${btn('video','选择文件夹','btn primary','folder')}</div></div>`
 const vis=visible(),g=current()
 if(vis.length&&!vis.includes(s.id))s.id=vis[0]
 let id=s.id, matches=groups.map((x,i)=>x[2].includes(id)?i:null).filter(i=>i!==null)
 return `<div class="media">
 <aside><small>素材文件夹</small>${folders.map((f,i)=>btn('folder:'+i,`${f}<i class="sp"></i><small>${i?ids.filter(id=>folder(id)===i).length:ids.length}</small>`,!g&&s.folder===i?'folder chosen':'folder',i?'folder':'box')).join('')}
 ${ready()&&s.detail?`<small>按卖点筛选</small>${groups.slice(0,8).map((x,i)=>btn('group:'+i,`<span>${x[0].split(/[，、]/)[0]}</span><i class="sp"></i><small>${x[2].length}</small>`,i===s.group?'folder chosen':'folder')).join('')}`:''}</aside>
 <div class="scroller filmgrid">${g?`<div class="crumb row">${s.back?btn('return','返回准备脚本','link','back'):btn('points:'+s.group,'返回卖点','link','back')}<b>${g[0]}</b><small>${vis.length} 条</small></div>`:''}
 ${!vis.length?`<div class="empty"><div><h3>${g?'未找到匹配镜头':'没有符合的素材'}</h3>${btn('folder:0','查看全部素材','btn')}</div></div>`:`<div class="tiles">${vis.map(i=>{
 const k=s.queue.indexOf(i)
 const info=ready()||k<proc()?names[i]:D.code[i]+' · IMG_'+i
 return `<button class="tile ${id===i?'selected':''}" data-do="select:${i}"><div>${img(i)}${id===i?'<b>'+icon('check',12)+'</b>':''}</div><strong>${info}</strong><small>${ready()||k<proc()?D.code[i]+' · IMG_'+i:missing()===i?'分析失败 · 可重试':k===proxy()&&busy()?s.frozen?'已暂停':'正在生成代理':k<proxy()?'待分析':'待处理'}</small></button>`
 }).join('')}</div>`}</div>
 <div class="preview scroller">${vis.length?`<div class="row"><h3>${D.code[id]} · ${ready()?names[id]:'IMG_'+id}</h3><div class="sp"></div>${btn('zoom:'+id,'','square','zoom',false,'放大画面')}</div>
 <button class="viewer" data-do="zoom:${id}">${img(id)}</button>
 <small>IMG_${id}.MP4　·　${ready()?'预览代理':'原片缩略图'}</small>
 ${ready()?`<h4>画面观察</h4><p>${shots[id]||names[id]+'。'+(matches.length?groups[matches[0]][1]:'可在检查时补充描述。')}</p>
 ${s.detail?`<h4>对应卖点</h4>${matches.map(j=>btn('points:'+j,groups[j][0]+icon('right'),'evidence')).join('')||'<p>暂无对应卖点</p>'}`:''}`:`<div class="notice">${busy()?'准备进度可在上方查看。':'开始准备后，这里会显示动作和对应卖点。'}</div>`}`:'<small>尚未选中素材</small>'}</div>
 </div>`
}
function tabs(){
 const media=s.tab==='media'
 return `<main class="pane work"><div class="bar row">
 ${btn('media','素材库 <small>'+(s.video?33:0)+'</small>',media?'tab on':'tab','box')}
 ${btn('points:0','卖点库'+(pointsReady()?' <small>8</small>':''),media?'tab':'tab on','book',!s.detail)}
 <span class="sp"></span>${media?`<label class="search">${icon('search')}<input type="search" placeholder="搜索编号、文件名或动作" aria-label="搜索素材" id="query"></label>`:btn('evidence','查看详情页','link','photo')}</div>
 <div class="content">${media?mediaContent():library()}</div></main>`
}
function checkbox(i,j=-1){
 let box=s.sel[i],checked=j<0?box.every(Boolean):box[j],mix=j<0&&box.some(Boolean)&&!checked
 return `<input type="checkbox" ${mix?'class="partial"':''} ${checked?'checked':''} data-check="${i}:${j}" aria-label="选择${j<0?groups[i][0]:groups[i][4][j]}">`
}
function rows(){
 const visibleGroups=groups.map((x,i)=>i).filter(i=>s.filter===0||groups[i][3]===filters[s.filter])
 return visibleGroups.map(i=>{
 const [title,why,pics,t,facts]=groups[i],open=s.expanded===i
 return `<article class="point ${open?'open':''}">
 <div class="pointtop row">${checkbox(i)}
 <button class="label" data-do="expand:${i}" aria-expanded="${open}"><b>${title}</b><small>${facts.length} 条资料${s.sel[i].some(Boolean)&&!s.sel[i].every(Boolean)?' · 部分勾选':''}</small></button>
 ${pill(ready()||i===8?t:'待对照',ready()||i===8?tone(t):'gray')}
 ${ready()&&pics.length?btn('show:'+i,pics.length+' 条镜头','link count'):''}
 ${btn('expand:'+i,'','square '+(open?'up':''),'more',false,open?'收起':'展开')}</div>
 ${open?`<div class="body"><p>${ready()?why:i===8?why:'整理完成后会自动核对本批素材。'}</p>
 <div class="facts">${facts.map((f,j)=>`<label>${checkbox(i,j)}${f}</label>`).join('')}</div>
 <div class="row wrap">${ready()?pics.map(id=>`<button class="thumb" data-do="shot:${i}:${id}">${img(id)}<span>${D.code[id]}</span></button>`).join(''):''}
 ${ready()&&t==='缺镜'?`<span class="warn">建议补拍孩子从地面上床、再下床的连续动作。</span>`:''}
 <div class="sp"></div>${btn('evidence','详情页依据','link','photo')}</div></div>`:''}</article>`
 }).join('')
}
function library(){
 if(!s.detail||!pointsReady())return `<div class="empty"><div>${icon('book',34)}<h2>${!s.detail?'当前采用通用分析':busy()?'正在整理卖点':'卖点提取尚未开始'}</h2>
 <p>${!s.detail?'可先使用脚本表或手动添加脚本。':busy()?'详情页读取、核验与归纳完成后将在这里显示。':'将从详情页提取产品概括、核心卖点和画面需求。'}</p>
 ${!s.detail?btn('detail','添加详情页','btn primary'):busy()?btn('finish','直接看结果','btn'):btn('start','开始准备','btn primary','play',!s.video)}</div></div>`
 return `<div class="lib scroller"><div class="summary">
 ${img(1111,'hero')}<div><div class="row"><h3>XQ15A · 原木软包床</h3>${pill('第 1 版','gray')}</div><p>这款木床用宽厚软包承托后背，床头可以放绘本。床腿向内收，床身三面齐边，给床边走动留出空间。</p>
 <small>28 条资料　·　8 个核心卖点　·　已选 ${selected()} 项</small></div></div>
 <div class="row subbar wrap">${(ready()?filters:['全部']).map((f,i)=>btn('filter:'+i,f+(i?' '+groups.filter(x=>x[3]===f).length:''),s.filter===i?'chip active':'chip')).join('')}
 <span class="sp"></span>${btn('all',s.sel.slice(0,8).every(a=>a.every(Boolean))?'清空核心卖点':'全选核心卖点','link')}</div>
 ${rows()}<p class="footnote">勾选只影响写稿。展开后可以单独保留或取消一条资料，不会重新分析素材。</p></div>`
}
function script(){
 if(ready()&&s.detail&&window.audiencePage)return window.audiencePage()
 if(!ready()||!s.detail)return `<main class="pane work"><div class="empty"><div>${icon('book',36)}<h2>${!s.detail?'尚未导入详情页':'素材准备尚未完成'}</h2><p>可先导入脚本表或手动添加脚本。按卖点写稿需要完成准备。</p><div class="row wrap">${btn('other','导入脚本表','btn')}${btn('manual','手动添加脚本','btn')}${btn('page:0','返回准备素材','btn primary')}</div></div></div></main>`
 return `<main class="pane work"><div class="bar row"><b class="tab on">准备脚本</b><span class="tab">审脚本表</span><span class="tab">生成设置</span><div class="sp"></div><small>后续流程沿用现有工作台</small></div>
 <div class="script"><div class="scroller left">${library()}</div>
 <div class="config scroller"><h2>AI 写脚本</h2><p>从本批次已勾选的卖点中安排选题。</p>
 <label>投放平台<select id="platform">${['淘宝信息流','抖快','小红书'].map(x=>`<option ${s.platform===x?'selected':''}>${x}</option>`).join('')}</select></label>
 <label>生成条数<div class="amount">${btn('minus','−','square','',s.count<=1)}<strong>${s.count}</strong>${btn('plus','＋','square','',s.count>=5)}</div></label>
 <h4>本次选用 · ${selected()} 个核心卖点</h4>
 ${groups.slice(0,8).map((g,j)=>s.sel[j].some(Boolean)?`<div class="chosenItem row">${icon('check',14)}<span>${g[0]}</span><div class="sp"></div>${pill(g[3],tone(g[3]))}</div>`:'').join('')||'<p>请先勾选核心卖点。</p>'}
 <p>${s.sel[7].some(Boolean)?'缺镜的演示需补拍或更换选题。':'未勾选的细节不会写入文案。'}</p>
 ${btn('plan','查看选题安排','btn primary wide','spark',!selected())}
 <div class="row other">${btn('other','导入脚本表','link')}${btn('manual','手动添加脚本','link')}</div>
 </div></div></main>`
}
function render(keep=false){
 const focused=document.activeElement?.id==='query',caret=focused?$('#query').selectionStart:0
 const top=$('.lib')?.scrollTop||0,mt=$('.filmgrid')?.scrollTop||0,side=$('aside')?.scrollTop||0
 $('#app').innerHTML=header()+`<div class="shell">${title()}${s.page===1?prep()+tabs():script()}<footer class="row"><span>交互原型 · 使用本地样例，模拟进度，不调用 AI</span><div class="sp"></div>${btn('demo','切换演示场景','link','sliders')}</footer></div>`
 document.querySelectorAll('.partial').forEach(x=>x.indeterminate=true)
 if($('#query')){$('#query').value=s.query;if(focused){$('#query').focus();$('#query').setSelectionRange(caret,caret)}}
 if(keep){
 if($('.lib'))$('.lib').scrollTop=top
 if($('.filmgrid'))$('.filmgrid').scrollTop=mt
 if($('aside'))$('aside').scrollTop=side
 }
}

const dialog=$('#dialog')
function close(){dialog.close();s.mode=''}
dialog.addEventListener('cancel',()=>{s.mode=''})
dialog.addEventListener('click',ev=>{if(ev.target===dialog){const r=dialog.getBoundingClientRect();if(ev.clientX<r.left||ev.clientX>r.right||ev.clientY<r.top||ev.clientY>r.bottom)close()}})
function modal(k){
 s.mode=k
 let caption='',body='',buttons='',big=false
 switch(k){
 case 'video':case 'detail':{
 const v=k==='video',has=v?s.video:s.detail
 caption=v?'实拍素材':'商品详情页'
 body=`<p>${v?'按原路径登记，原片保留在原处。开启后每次只生成一条 720p 预览代理。':'详情页属于当前任务。多个批次共享同一份卖点库，重新提取会创建新版本。'}</p>
 ${has?`<div class="row import">${v?img(1111):img(null)}<div><strong>${v?'XQ15A / CLIP':'XQ15A · 详情页.jpg'}</strong><p>${v?'33 条实拍素材':'1 张详情页 · 样例拼图'}</p></div>${v?'':btn('evidence','查看图片','link')}</div>`:`<div class="drop">${icon(v?'folder':'photo',36)}<h3>${v?'选择实拍素材文件夹':'选择详情页图片'}</h3>${btn(v?'addV':'addD',v?'载入 33 条示例素材':'载入 1 张示例详情页','btn primary')}</div>`}
 <p>仅使用页面内置示例，不访问你的文件。</p>`
 buttons=(has?btn(v?'removeV':'removeD','移除示例','link danger'):'')+'<div class="sp"></div>'+btn('close','完成','btn primary')
 break}
 case 'manage':
 caption='管理导入';body=`<p>这里演示换一批输入。变更样例后，需要重新开始准备。</p><div class="actions">${btn('video','实拍素材　33 条','btn','film')}${btn('detail','详情页　'+(s.detail?'1 张':'未添加'),'btn','photo')}</div>`;break
 case 'evidence':
 caption='XQ15A · 详情页依据';big=true;body=`<p>本地示例使用详情页拼图。正式版按事实定位原始切片与限定条件。</p><img alt="XQ15A 商品详情页拼图" src="${D.detail}" class="detailimg">`;break
 case 'zoom':
 caption=D.code[s.id]+' · IMG_'+s.id;body=`<div class="zoom">${img(s.id)}</div><p>${ready()?shots[s.id]||names[s.id]:'原片缩略图'}</p>`;break
 case 'demo':
 caption='切换演示场景'
 body='<p>场景切换会重置样例。所有更改仅在当前页面生效。</p><div class="options">'+[...(window.audiencePage?[['audience','选题策划与审稿','先确定人群和痛点，再写稿审稿']]:[]),['empty','从空批次开始','添加实拍素材和商品详情页'],['ready','已导入，等待开始','两种输入都已就绪'],['running','查看并行进度','一边归纳卖点，一边逐条转码'],['done','直接查看结果','浏览卖点和对应镜头'],['error','单条分析失败','只重试未完成的素材'],['generic','没有详情页','演示通用分析与后续补充']].map(([v,t,h])=>btn('scene:'+v,`<div><b>${t}</b><p>${h}</p></div><i class="sp"></i>${icon('right')}`,'option')).join('')+'</div>';break
 case 'queue':
 caption='预览代理队列';body=queueBody();break
 case 'progress':
 caption='准备进度';body=progressBody();break
 case 'plan':{
 caption='选题安排 · 模拟预览'
 const a=groups.slice(0,8).map((g,i)=>s.sel[i].some(Boolean)?[g,i]:null).filter(Boolean)
 const prompts=['读完的绘本，放哪儿顺手？','床边走动，脚下能留多少位置？','睡前想靠一会儿，后背靠在哪？','掀开床垫，底下是什么结构？','床尾过道够不够宽？','木框的连接处能看到什么？','两种面料，触感有什么区别？','孩子自己上下床方便吗？']
 body=`<p>${s.platform}　·　计划 ${s.count} 条　·　模拟选题，不会生成正式脚本。</p>`+Array.from({length:s.count},(_,j)=>{
 const item=a[j%a.length],g=item[0],i=item[1],isMissing=!g[2].length
 return `<div class="row import">${g[2].length?img(g[2][0]):icon('film',28)}<div><b>0${j+1}　${isMissing?'待补拍或换卖点':j<a.length?prompts[i]:'从已选卖点补充新角度'}</b><p>${g[4].filter((v,k)=>s.sel[i][k]).join('、')}</p></div></div>`}).join('');break}
 case 'other':case 'manual':caption=k==='manual'?'手动添加脚本':'导入脚本表';body='<p>此入口保留原工作台功能，不依赖详情页。本次原型演示到脚本交接，不会写入正式脚本。</p>';break
 }
 dialog.className=big?'big':''
 dialog.innerHTML=`<div class="dialoghead row"><h2>${caption}</h2><div class="sp"></div>${btn('close','','square','close',false,'关闭')}</div><div class="dialogbody">${body}</div><div class="dialogfoot row">${buttons||'<div class="sp"></div>'+btn('close','知道了','btn primary')}</div>`
 if(!dialog.open)dialog.showModal()
}
function queueBody(){
 const p=proxy()
 return `<p>720p H.264 · 一次只处理一条。优先处理会调整下一条，不打断当前任务。</p>
 <h4>已就绪 ${p} / 33　·　${p===33?'队列已完成':s.frozen?'已暂停':'正在生成 1 条'}</h4>
 ${s.queue.map((id,i)=>[i,id]).sort(([a],[b])=>Number(a<p)-Number(b<p)).map(([i,id])=>`<div class="row job">${img(id)}<div><b>${D.code[id]} · IMG_${id}</b><p>${i<p?'可用':i===p?s.frozen?'已暂停':'正在生成':'排队中'}</p></div><span class="sp"></span>${i>p?btn('priority:'+id,i===p+1?'下一条':'优先处理','link','',i===p+1):i<p?icon('check'):pill('当前','blue')}</div>`).join('')}`
}
function progressBody(){
 return `<div class="jobs">${s.detail?`<p>卖点提取　${pointsReady()?'已汇总 · 8 个核心卖点':'读取、核验与全局归纳'}</p>`:''}<p>预览代理　${proxy()} / 33 条</p><p>画面分析　${proc()} / 33 条</p>
 ${s.detail?`<p>卖点对照　${ready()?'已完成':proc()===33?'进行中':'等待画面分析'}</p>`:''}
 ${s.failed?'<p class="warn">M100 的模型请求超时。已保留其余 32 条，重试只处理这一条。</p>':''}</div>
 ${btn('queue','查看预览代理队列','link','film')}</div>`
}
function finish(){
 clearInterval(timer);close()
 Object.assign(s,{stage:'done',time:24,frozen:false,failed:false})
 render(true);notify(s.detail?'准备完成 · 可查看卖点与对应画面':'通用分析完成')
}
function start(){
 close();clearInterval(timer)
 s.stage='run';s.frozen=false;s.failed=false
 render(true)
 timer=setInterval(()=>{
 if(s.frozen)return
 s.time++
 if(s.time>=(s.detail?24:18))return finish()
 render(true)
 if(dialog.open&&['queue','progress'].includes(s.mode)){
 const b=$('.dialogbody'),pos=b.scrollTop
 b.innerHTML=s.mode==='queue'?queueBody():progressBody()
 b.scrollTop=pos
 }
 },650)
}
function reset(mode){
 close();clearInterval(timer);s=initial()
 window.resetAudience?.()
 if(mode==='empty')s.video=s.detail=false
 if(mode==='generic')s.detail=false
 if(mode==='running'){s.time=2;start();return}
 if(mode==='done'){s.tab='points';finish();return}
 if(mode==='error'){s.queue.push(...s.queue.splice(s.queue.indexOf(1193),1));Object.assign(s,{stage:'error',time:21,failed:true,frozen:true})}
 render()
}
function action(key){
 const [cmd,val,last]=key.split(':'),v=Number(val)
 if(window.audienceAction?.(cmd,val,last))return
 switch(cmd){
 case 'reset':return window.resetDemo?window.resetDemo():reset('ready')
 case 'scene':return reset(val)
 case 'close':return close()
 case 'start':return start()
 case 'finish':return finish()
 case 'pause':s.frozen=!s.frozen;s.stage=s.frozen?'paused':'run';break
 case 'retry':s.time=21;start();return notify('已保留 32 条结果，仅重试 M100')
 case 'priority':s.queue.splice(s.queue.indexOf(v),1);s.queue.splice(proxy()+1,0,v);return modal('queue')
 case 'page':
 
 s.page=v+1;s.back=false
 
 return render()
 case 'addV':case 'removeV':case 'addD':case 'removeD':
 close();s[cmd.endsWith('V')?'video':'detail']=cmd.startsWith('add')
 s.page=1;s.back=false;s.time=0;s.stage='ready';s.tab='media';s.group=null;s.folder=0;s.filter=0;s.query='';return render()
 case 'folder':s.folder=v;s.group=null;s.query='';break
 case 'group':s.group=v;s.folder=0;s.query='';break
 case 'select':s.id=v;if(window.innerWidth<=650)return modal('zoom');break
 case 'media':s.tab='media';break
 case 'points':
 s.tab='points';s.back=false;s.filter=0;s.expanded=v
 render()
 if(ready())$('.point.open')?.scrollIntoView({block:'nearest'})
 return
 case 'expand':s.expanded=s.expanded===v?-1:v;render(true);$('.point.open')?.scrollIntoView({block:'nearest'});return
 case 'filter':s.filter=v;s.expanded=-1;render();return
 case 'show':case 'shot':
 s.back=s.page===2;s.page=1;s.tab='media';s.group=v;s.folder=0;s.query='';s.expanded=v;s.id=Number(last)||groups[v][2][0]
 return render()
 case 'return':s.page=2;s.back=false;render();$('.point.open')?.scrollIntoView({block:'nearest'});return
 case 'zoom':s.id=v;return modal('zoom')
 case 'all':{
 const checked=s.sel.slice(0,8).every(x=>x.every(Boolean));s.sel.slice(0,8).forEach(x=>x.fill(!checked));break}
 case 'minus':s.count--;break
 case 'plus':s.count++;break
 default:return modal(cmd)
 }
 render(['select','expand','all','pause','plus','minus'].includes(cmd))
}
document.addEventListener('click',ev=>{
 const b=ev.target.closest('[data-do]')
 if(b&&!b.disabled)action(b.dataset.do)
})
document.addEventListener('change',ev=>{
 const el=ev.target
 if(el.dataset.check){
 window.onPointChange?.()
 const [i,j]=el.dataset.check.split(':').map(Number)
 if(j<0)s.sel[i].fill(el.checked)
 else s.sel[i][j]=el.checked
 render(true)
 }
 if(el.id==='model')s.model=el.selectedIndex
 if(el.id==='platform')s.platform=el.value
})
document.addEventListener('input',ev=>{
 if(ev.target.id==='query'){
 s.query=ev.target.value
 $('.content').innerHTML=mediaContent()
 }
})
render()

