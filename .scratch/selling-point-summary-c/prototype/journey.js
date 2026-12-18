;(()=>{
const oldAction=action,oldPrep=prep,oldScript=script,oldTabs=tabs
const phases=['等待配镜','逐句配镜','生成配音','排时间','准备预览','可审片']
const options=[
 ['audio','声音方式',['统一配音','原声优先，其余配音']],
 ['speaker','配音音色',['自然女声','温暖男声','导入整篇录音']],
 ['speed','配音语速',['1.0 倍','0.9 倍','1.1 倍','1.2 倍']],
 ['music','配乐',['轻柔钢琴','轻快木吉他','不加配乐']],
 ['aspect','画幅',['3:4','9:16','16:9']],
 ['style','包装',['整批统一包装','随机分配包装','不加包装']],
 ['captions','字幕',['白字黑描边','暖白底条','关闭字幕']],
 ['cover','封面',['优先产品全景','选取首帧','手动选帧']],
 ['lut','调色 LUT',['不使用 LUT','暖调样例','自然样例']]
]
const setup=()=>Object.fromEntries(options.map(([k,,opts])=>[k,opts[0]]))
let flow,workTimer,exportTimer,thinkTimer
function clearAll(){
 clearInterval(timer);clearInterval(workTimer);clearInterval(exportTimer);clearTimeout(thinkTimer)
 close();s=initial();s.video=false;s.detail=false;a=newAudience()
 flow={stage:'setup',tab:0,insights:false,films:[],cfg:setup(),index:0,part:0,working:false,paused:false,exporting:false,progress:0,editTab:0,issue:false}
}
const approved=()=>flow.films.filter(f=>f.approved)
const available=()=>flow.films.filter(f=>f.state===5)
const printable=()=>approved().filter(f=>f.choose)
const percent=p=>`<div class="track"><i style="width:${p}%"></i></div>`
const steps=['准备素材','脚本与口播','检查成片','导出成片']
function head(){
 const enabled=[true,ready()||!!a.drafts.length,available().length>0,!!flow.films.length]
 return `<header><div class="brand"><i>${icon('bolt',21)}</i>实拍混剪<span>XQ15A ${icon('right',12)} 批次 02</span></div>
 <nav>${steps.map((x,i)=>btn('page:'+i,`<span>${[ready(),flow.films.length>0,approved().length===flow.films.length&&!!flow.films.length,flow.films.length>0&&flow.films.every(f=>f.output===f.ver)][i]?icon('check',13):i+1}</span>${x}`,s.page===i+1?'step active':'step','',!enabled[i],x)).join(icon('right',13))}</nav>
 <div class="tools">${btn('guide','流程导航','soft','sliders')}${btn('restart','','square','refresh',false,'重新体验')}</div></header>`
}
function emptyStart(){
 return `<main class="pane emptyJourney"><div class="row"><div><h2>添加这一批的素材</h2><p>两种文件可以按任意顺序添加。试用时直接载入本地样例。</p></div><i class="sp"></i>${btn('both','一键载入两类样例','btn','bolt')}</div>
 <div class="sources">
 ${[false,true].map(d=>{
 const present=d?s.detail:s.video
 return `<section><div class="row"><div class="logo">${icon(d?'photo':'folder',22)}</div><div><h3>${d?'商品详情页':'实拍素材'}</h3><small>${d?'同一任务的批次共享':'只登记本批原片路径'}</small></div><i class="sp"></i>${pill(present?(d?'1 张':'33 条'):(d?'建议添加':'必填'),present?'green':'gray')}</div>
 <div class="sampleRow ${d?'sampleDetail':''}">${d?img(null):[1111,1177,1184].map(i=>img(i)).join('')}<div>${present?'已载入样例':'样例预览'}</div></div>
 <p>${d?'按顺序添加商品长图。可继续添加或删除，系统会从中提取卖点。':'从电脑选择视频或整个文件夹。原片保留在原处，预览代理逐条生成。'}</p>
 <div class="row wrap">${present?btn(d?'detail':'video','管理已导入的文件','btn',d?'photo':'folder'):d?btn('pickD','选择详情页图片','btn','photo'):btn('pickV','选择视频','btn','film')+btn('pickDir','选择文件夹','btn','folder')}</div></section>`}).join('')}</div>
 <div class="row startFoot"><div><b>${s.video?s.detail?'两类输入已就绪':'可以先做通用分析':'请先选择实拍素材'}</b><p>${s.detail?'开始后同步提取卖点与准备代理，已就绪的素材逐条进入分析。':'想按卖点写稿，请一并添加详情页。已有脚本可走通用分析。'}</p></div><i class="sp"></i>${btn('start',s.video&&!s.detail?'仅分析素材':'开始准备','btn primary','play',!s.video)}</div></main>`
}
function pick(type){
 const v=type!=='pickD'
 expandDialog(v?type==='pickV'?'选择视频':'选择文件夹':'选择详情页图片',
 `<p>${v?'桌面版会打开系统选择器。这里使用已内嵌的 XQ15A 示例，保留原片编号。':'桌面版可多选 JPG、PNG 或 WebP 长图，每张最多 32 MiB。已有版本可以直接复用。'}</p><div class="import row">${img(v?1111:null)}<div><b>${v?'XQ15A / CLIP':'XQ15A · 商品详情页.jpg'}</b><p>${v?'33 条 · 原路径登记':'1 张 · 样例拼图'}</p></div></div>`,
 `${btn('close','取消')}<i class="sp"></i>${btn(v?'addV':'addD',v?'载入 33 条样例':'载入详情页样例','btn primary')}`)
}
function sourceCard(){
 return `<section class="result pane row aiAdvice"><div class="logo">${icon('spark',20)}</div><div><strong>人群和痛点从哪里来？</strong><p>先看已选卖点和实拍能说明什么，再推测谁会在什么场景下需要它。也可以直接填运营给的目标人群。</p></div><i class="sp"></i>${btn('audSources',flow.insights?'查看人群依据':'查看推导示例','link','book')}</section>`
}
function explain(){
 const items=[
 ['亲子共读家庭','床头置物','M84 放入绘本、M85 取走绘本','讲完故事，孩子刚睡着，家长不想再起身收书。'],
 ['小卧室家庭','床腿内收、三面齐边','M65 床边过道、M88 圆柱床腿','床和衣柜离得近，侧身拿衣服时担心踢到床脚。'],
 ['睡前阅读者','宽厚软包','M95 靠着床头读书、M77 按压软包','看书时靠枕老往下滑，希望坐靠更省事。'],
 ['注重用料的人','排骨架结构','M117 松木排骨架、M116 木条间距','样床铺好床垫后，很难看到下方支撑。']
 ]
 expandDialog('人群建议怎么得到的？',`<p>从产品事实与镜头推测使用场景。这些是可调整的创作方向，没有读取顾客资料、成交记录或投放数据。</p>
 ${items.map(([person,point,shot,pain],i)=>`<div class="sourceCase"><div class="row">${img([1177,1181,1188,1212][i])}<div><small>详情页卖点 · ${point}</small><p>实拍依据 · ${shot}</p></div></div><div class="row">${icon('arrow')}<b>${person}</b>${pill('AI 建议','blue')}</div><p>${pain}</p></div>`).join('')}
 <small>示例展示推导方式。正式选题只使用当前勾选的卖点及适用画面。运营输入优先，缺少画面时提醒核对。</small>`,btn('close','返回','btn primary'),true)
}
function prepareIdeas(){
 a.view='plan'
 if(flow.insights||!s.detail)return
 if(!selected()){s.tab='points';render();notify('先勾选至少一个核心卖点');return}
 expandDialog('准备选题建议',`<div class="writing"><p>正在根据 ${selected()} 个已选卖点与本批实拍，整理可能的使用场景和人群…</p><progress></progress><small>本地模拟 · 可在下一步修改建议</small></div>`,btn('close','取消'))
 const token=dialog.querySelector('.writing')
 thinkTimer=setTimeout(()=>{if(!dialog.open||!dialog.contains(token))return;flow.insights=true;close();s.page=2;render()},1350)
}
function guide(){
 expandDialog('全流程导航',`<p>这是方案 C 的流程提案。使用本地样例演示，不发送文件，不调用模型。当前可用的步骤可以直接进入。</p>
 <div class="options">${[
 ['准备素材','导入视频和详情页，同时生成代理、整理卖点。','page:0',true],
 ['选题策划','先看人群建议来自哪里，再调整痛点、卖点和模板。','page:1',ready()&&s.detail],
 ['审脚本表','写好后自动进入，改正文、勾选要制作的稿件。','goAudit',a.drafts.length],
 ['生成设置','核对声音、画幅、配乐、字幕、包装与封面。','goConfig',picked().length],
 ['制作进度','可先审已就绪的成片。这里看到的是时间轴进度。','goTasks',flow.films.length],
 ['检查成片','检查每条时间轴，换镜、改字幕、确认通过。','page:2',available().length],
 ['导出成片','只导出已通过的版本，渲染后才能拿到正式文件。','page:3',flow.films.length]
 ].map(([t,p,k,ok],i)=>btn(k,`<b>${i+1}</b><div><strong>${t}</strong><p>${p}</p></div><i class="sp"></i>${icon('right')}`,'option','',!ok)).join('')}</div>`,
 `${btn('demo','切换准备场景','link')}<i class="sp"></i>${btn('close','继续体验','btn primary')}`,true)
}
function statusBar(){
 const n=flow.films.length
 let tip=busy()?`准备中 · 代理 ${proxy()}/33　分析 ${proc()}/33`:n?`可审片 ${available().length}/${n}　·　已通过 ${approved().length}　·　已导出 ${flow.films.filter(f=>f.output===f.ver).length}`:a.drafts.length?'已写稿 '+a.drafts.length+' 条　·　已选 '+picked().length+' 条':s.video?'已登记 33 条素材':'空白批次'
 if(s.failed)tip='准备需处理 · 1 条失败'
 if(flow.exporting)tip='正式渲染演示 · '+flow.progress+'%'
 return `<footer class="row"><small>全流程原型 · 本地模拟，不调用 AI，不生成文件</small><i class="sp"></i>${btn(n?'goTasks':busy()?'progress':'guide',tip,'link','clock')}</footer>`
}
function sectionTitle(){
 const i=s.page-1
 if(i===0)return `<div class="title"><h1>准备素材</h1>${btn('create','任务信息','link')}${pill('XQ15A · 批次 02')}<i class="sp"></i><span class="sub">AI 模型</span><select aria-label="AI 模型" id="model" ${busy()?'disabled':''}>${models.map((m,i)=>`<option value="${i}" ${s.model===i?'selected':''}>${m}</option>`).join('')}</select>
 ${ready()?btn('page:1',s.detail?flow.insights?'进入选题策划':'生成选题建议':'脚本与口播','btn primary','arrow',s.detail&&!selected()):''}</div>`
 const hint=i===1?flow.tab===1?'生成设置':flow.tab===2?'制作进度':window.scriptSection():i===2?'修改后请重新审核':'通过审核后，才能渲染正式文件'
 return `<div class="title"><h1>${steps[i]}</h1><span class="sub">${hint}</span><i class="sp"></i>
 ${i===1?btn('page:0','返回准备素材','btn','back')+(flow.insights&&flow.tab===0?btn('audSources','人群依据','btn','book'):''):i===2?btn('goTasks','制作进度','btn','clock')+btn('page:3','导出成片','btn primary','arrow'):btn('page:2','返回检查成片','btn','back')}</div>`
}
function sourcePanel(){
 if(s.stage==='ready')return emptyStart()
 return oldPrep()+(ready()&&s.detail&&!s.back?sourceCard():'')+oldTabs()
}
function configOptions(opts){
 return opts.map(([key,title,values])=>`<label class="setLine">${title}<select data-setting="${key}" ${flow.working?'disabled':''}>${values.map(v=>`<option ${v===flow.cfg[key]?'selected':''}>${v}</option>`).join('')}</select></label>`).join('')
}
function settings(){
 return `<main class="work pane"><div class="row bar">${btn('aud-plan','准备脚本','tab')}${btn('aud-review','审脚本表','tab')}<span class="tab on">生成设置</span><i class="sp"></i>${flow.films.length?btn('goTasks','查看制作进度','link','clock'):''}</div>
 <div class="settingsGrid scroller">
 <section><div class="row"><h3>已选脚本 · ${picked().length} 条</h3><i class="sp"></i>${btn('aud-review','调整选择','link')}</div>
 <p>${esc(a.platform)} · 每份 AI 脚本生成 1 条</p>
 ${picked().map(d=>`<div class="scriptInfo"><div class="row"><b>${no(a.drafts.indexOf(d))}　${esc(d.goal)}</b>${pill('1 份','gray')}</div><p>${esc(d.text.trim().slice(0,62))}${d.text.length>62?'…':''}</p></div>`).join('')}
 <div class="notice">检查正文、平台和份数。要修改文字或删减条数，请回审脚本表。</div></section>
 <section><h3>${icon('sliders')} 声音与配乐</h3>${configOptions(options.slice(0,4))}<p>选择原声优先时，有可用口播的片段保留原声，其余部分使用配音。</p><h3 class="groupTitle">画面</h3>${configOptions([options[4],options[8]])}</section>
 <section><h3>${icon('film')} 包装与封面</h3>${configOptions(options.slice(5,8))}<div class="mockCover">${img(1111)}<div><small>封面预览 · 示意</small><b>${esc(picked()[0]?.question||'原木软包床')}</b></div></div><p>这里设置整批默认值，检查成片时可单独调整。示例不会合成真实声音或包装。</p></section></div>
 <div class="bar row actionBar">${btn('aud-review','返回审脚本表','btn','back')}<i class="sp"></i><small>生成后先检查时间轴，正式视频在导出时渲染</small>${btn('make',flow.working?'制作中':'生成 '+picked().length+' 条','btn primary','play',!picked().length||flow.working||flow.exporting)}</div></main>`
}
function generate(){
 clearInterval(workTimer);close()
 flow.films=picked().map((d,i)=>{
 const g=focusNames.indexOf(d.goal),images=g<0?[1111,1177,1184]:[...refs[g]]
 const sections=d.text.trim().split(/\n+/).filter(Boolean)
 const captions=images.map((id,j)=>sections[j]||'')
 if(sections.length>images.length)captions[images.length-1]=sections.slice(images.length-1).join(' ')
 const stop=sections.at(-1)?.indexOf('明晚')??-1
 if(g===0&&stop>0&&sections.length===3){captions[0]=sections.slice(0,2).join(' ');captions[1]=sections[2].slice(0,stop);captions[2]=sections[2].slice(stop)}
 const bad=g===0&&i===0&&captions[1].includes('往里一放')
 if(bad)images[1]=1178
 return {question:d.question,goal:d.goal,images,captions,g,ver:1,output:0,approved:false,choose:false,state:0,changes:[],warn:bad,config:{...flow.cfg},number:a.drafts.indexOf(d)+1}
 })
 flow.index=0;flow.part=0;flow.tab=2;s.page=2;flow.working=true;flow.paused=false;flow.issue=false
 let t=0
 workTimer=setInterval(()=>{
  if(flow.paused)return
  t++
  flow.films.forEach((f,i)=>{f.state=Math.min(5,Math.max(0,t-2*i))})
  if(available().length===flow.films.length){flow.working=false;clearInterval(workTimer)}
  paintProgress()
 },1100)
 render()
}
function paintProgress(){
 if(s.page===2&&flow.tab===2)render(true)
 else{
 const foot=$('footer')
 if(foot)foot.outerHTML=statusBar()
 const h=$('header')
 if(h)h.outerHTML=head()
 const list=$('.filmList')
 if(list)list.innerHTML=filmList()
 }
}
function tasks(){
 const total=flow.films.length
 return `<main class="work pane stages"><div class="bar row"><h3>${flow.working?flow.paused?'制作已暂停':'正在制作时间轴':'可以检查成片'}</h3>${pill('已就绪 '+available().length+' / '+total,'green')}<i class="sp"></i>
 ${flow.working?btn('hold',flow.paused?'继续制作':'暂停制作','btn',flow.paused?'play':'pause')+btn('fast','演示到完成','link'):btn('goConfig','查看生成设置','link')}</div>
 <div class="scroller tasks"><p>每条单独推进。先做好的可以先审，其他条继续制作。</p>
 ${flow.films.map((f,i)=>`<div class="taskLine">${img(f.images[0])}<div><strong>${no(f.number-1)}　${esc(f.question)}</strong>
 <div class="taskDots">${phases.slice(1).map((n,j)=>`<span class="${j+1<f.state||f.state===5?'passed':j+1===f.state?'here':''}">${j+1<f.state||f.state===5?icon('check',13):''}${n}</span>`).join('')}</div></div><span>${f.approved?pill('已通过','green'):pill(phases[f.state],f.state===5?'green':'blue')}</span>${btn('film:'+i,'检查这条','btn','',f.state!==5)}</div>`).join('')}
 <div class="notice">正式工作台还会显示原声核对、待补镜和失败原因。配音失败可单条重试，缺镜句可进入检查成片补画面。</div></div>
 <div class="bar row actionBar">${btn('goConfig','返回设置','link','back')}<i class="sp"></i>${btn('page:2','查看已就绪成片（'+available().length+'）','btn primary','arrow',!available().length)}</div></main>`
}
function filmList(){
 return flow.films.map((f,i)=>`<button class="movieItem ${i===flow.index?'on':''}" data-do="film:${i}" ${f.state!==5?'disabled':''}>${img(f.images[0])}<div><b>${no(f.number-1)}　${esc(f.goal)}</b>${f.approved?pill('已通过','green'):f.state!==5?pill(phases[f.state]):f.warn?pill('方向待核对','amber'):pill('待审核','blue')}</div></button>`).join('')
}
function film(){
 const f=flow.films[flow.index],j=flow.part,id=f.images[j]
 const poolIds=[...new Set([...(f.g>=0?groups[f.g][2]:[]),...f.images,1177,1178,1111,1184,1158,1212])]
 const tools=[
 `<h4>替换第 ${j+1} 镜</h4><p>${f.warn&&j===1?'这里要展示把绘本放回去，当前镜头是取走。建议改用 M84。':'点击候选图替换当前镜头。字幕和其他镜头保持不变。'}</p>
 <div class="poolPics">${poolIds.map(x=>`<button data-do="replace:${x}" ${x===id?'disabled':''}>${img(x)}<small>${D.code[x]} · ${names[x]}</small></button>`).join('')}</div>`,
 `<h4>第 ${j+1} 镜字幕</h4><p>只修改当前字幕，不改变配音。</p><textarea id="lineEdit" rows="5" maxlength="300">${esc(f.captions[j])}</textarea>${btn('saveLine','保存字幕','btn primary')}`,
 `<h4>单条设置</h4><p>修改后请重新审核本条。仅演示参数记录。</p>${['music','captions','style','cover','lut'].map(k=>{const opt=options.find(o=>o[0]===k);return `<label class="setLine">${opt[1]}<select data-filmopt="${k}">${opt[2].map(x=>`<option ${f.config[k]===x?'selected':''}>${x}</option>`).join('')}</select></label>`}).join('')}`]
 return `<main class="work pane">
 <div class="cutMain"><aside class="cutLeft"><div class="row"><b>成片列表</b><i class="sp"></i><small>已通过 ${approved().length}/${flow.films.length}</small></div><div class="filmList">${filmList()}</div>
 <p>先选成片，再点时间轴里的镜头。修改只影响当前这条。</p>${btn('sample','播放同产品参考样片','link','play')}</aside>
 <section class="cutCenter"><div class="bar row"><strong>脚本 ${no(f.number-1)}　·　第 ${j+1} 镜</strong><i class="sp"></i>${pill('分镜示意')}${btn('undoFilm','撤销','btn','refresh',!f.changes.length)}</div>
 <div class="shotStage">${img(id)}<span>${D.code[id]}　${names[id]}</span></div>
 <div class="caption">${esc(f.captions[j]||'此镜无字幕')}</div>
 <div class="stripShots">${f.images.map((x,k)=>`<button class="${j===k?'on':''}" data-do="cut:${k}">${img(x)}<span>${k+1}　${names[x]}</span></button>`).join('')}</div></section>
 <div class="cutRight scroller"><div class="row">${['换镜','字幕','单条设置'].map((t,i)=>btn('tools:'+i,t,flow.editTab===i?'chip active':'chip')).join('')}</div>
 ${f.warn?`<div class="notice alert">第 2 镜动作方向待确认。${btn('cut:1','定位','link')}</div>`:''}
 ${tools[flow.editTab]}</div></div>
 <div class="bar row actionBar">${f.warn?btn('fix','换成放入绘本','btn','refresh'):pill(f.approved?'审核已通过':'等待审核',f.approved?'green':'blue')}<small>第 ${f.ver} 版${f.output&&f.output!==f.ver?' · 当前修改尚未导出':''}</small><i class="sp"></i>${btn('pass',f.approved?'撤回通过':'通过本条','btn primary','check',flow.exporting)}${btn('page:3','去导出（'+approved().length+'）','btn','arrow')}</div></main>`
}
function changeFilm(fn,part=flow.part){
 if(flow.exporting)return notify('请等待导出模拟完成')
 const f=flow.films[flow.index]
 f.changes.push({part,images:[...f.images],captions:[...f.captions],config:{...f.config},warn:f.warn})
 fn(f)
 f.ver++;f.approved=f.choose=false
 render();notify('已在本页更新，需重新审核本条')
}
function exportPage(){
 return `<main class="work pane"><div class="bar row"><h3>已通过 ${approved().length} / ${flow.films.length} 条</h3><i class="sp"></i>${btn('checkAll',printable().length===approved().length?'取消全选':'全选可导出','btn','',!approved().length||flow.exporting)}</div>
 <div class="scroller tasks">
 <p>只导出已审核通过的当前版本。正式工作台在这里读取原片渲染，完成后可查看成品文件夹、下载视频与封面。</p>
 ${flow.films.map((f,i)=>`<div class="exportLine row"><input aria-label="选择脚本${f.number}" type="checkbox" data-export="${i}" ${f.approved&&f.choose?'checked':''} ${!f.approved||flow.exporting?'disabled':''}>${img(f.images[0])}<div><b>${no(f.number-1)}　${esc(f.question)}</b><p>${f.config.aspect}　·　${f.config.audio}　·　${f.config.style}　·　第 ${f.ver} 版</p>${f.output&&f.output!==f.ver?'<span class="warn">当前修改尚未导出</span>':''}</div><i class="sp"></i>${pill(f.state!==5?'制作中':!f.approved?'待审核':flow.exporting&&f.choose?'渲染中':f.output===f.ver?'已导出 · 模拟':'可导出',f.approved?'green':'amber')}${btn('film:'+i,f.approved?'返回修改':'去审核','link','',flow.exporting||f.state!==5)}</div>`).join('')}
 ${flow.exporting?`<div class="notice">模拟渲染 ${flow.progress}%　·　请保留此页${percent(flow.progress)}</div>`:flow.films.some(f=>f.output===f.ver)?`<div class="notice successBox"><b>模拟导出完成 · ${flow.films.filter(f=>f.output===f.ver).length} 条当前版本</b><p>正式交付为 MP4 与封面图。演示未写入文件。</p>${btn('sample','播放同产品参考样片','link','play')}</div>`:''}</div>
 <div class="bar row actionBar"><small>演示路径　成品文件夹 / XQ15A / 批次 02</small><i class="sp"></i>${btn('exportNow',flow.exporting?'渲染中…':'导出所选（'+printable().length+'）','btn primary','arrow',!printable().length||flow.exporting)}</div></main>`
}
function runExport(){
 if(!printable().length||flow.exporting)return
 const batch=printable()
 flow.progress=0;flow.exporting=true;render()
 exportTimer=setInterval(()=>{
 flow.progress+=20
 if(flow.progress>=100){
 clearInterval(exportTimer);flow.exporting=false
 for(const f of batch){f.output=f.ver;f.choose=false}
 }
 if(s.page===4)render(true)
 else paintProgress()
 },550)
}
function create(){
 expandDialog('新建实拍混剪任务',`<p>新任务填写店铺、型号和剪辑师。同一型号再做一批，可以在原任务下新建批次。</p>
 <div class="demoFields"><label>店铺<input readonly value="K 店"></label><label>型号<input readonly value="XQ15A"></label><label>剪辑师<input readonly value="示例剪辑师"></label></div><p>示例使用固定任务和空白批次，不创建真实数据。</p>`,btn('close','进入空白批次','btn primary','arrow'))
}
function openSimple(mode){
 expandDialog(mode==='other'?'导入脚本表 · 示例':'手动添加脚本',mode==='other'?'<p>正式工作台选择脚本表并确认表头。这里提供 1 条示例稿，载入后可直接审稿。</p>':'<label>脚本正文<textarea id="manualText" rows="5" placeholder="输入已经写好的文案"></textarea></label>',
 `${btn('close','取消')}<i class="sp"></i>${btn('loadScript:'+mode,'加入审脚本表','btn primary')}`)
}
function openPage(page){
 if(page===2&&s.detail&&ready()&&!flow.insights&&!a.drafts.length)return prepareIdeas()
 if(page===3&&!available().length)return notify('首条时间轴就绪后才能进入审片')
 if(page===4&&!flow.films.length)return
 if(page===3&&flow.films[flow.index]?.state!==5)flow.index=flow.films.findIndex(f=>f.state===5)
 s.page=page;s.back=false;render()
}
header=head;title=sectionTitle
render=function(keep=false){
 const n=$('.lib')?.scrollTop||0,mt=$('.filmgrid')?.scrollTop||0
 const focused=document.activeElement?.id==='query',caret=focused?$('#query').selectionStart:0
 const content=s.page===1?sourcePanel():s.page===3?film():s.page===4?exportPage():flow.tab===2?tasks():flow.tab===1?settings():a.view==='review'&&a.drafts.length?reviewPage():oldScript()
 $('#app').innerHTML=head()+`<div class="shell">${sectionTitle()}${content}${statusBar()}</div>`
 document.querySelectorAll('.partial').forEach(x=>x.indeterminate=true)
 if($('#query')){$('#query').value=s.query;if(focused){$('#query').focus();$('#query').setSelectionRange(caret,caret)}}
 if(keep){if($('.lib'))$('.lib').scrollTop=n;if($('.filmgrid'))$('.filmgrid').scrollTop=mt}
}
action=function(key){
 const [cmd,val]=key.split(':'),n=+val
 if(!dialog.open){clearTimeout(alarm);$('#toast').className=''}
 if(s.mode==='aud'&&['page','goAudit','goConfig','goTasks','demo'].includes(cmd))close()
 switch(cmd){
 case 'page':openPage(n+1);return
 case 'restart':expandDialog('重新体验？','<p>清空本页的演示选择，从空白批次重新开始。</p>',btn('close','取消')+btn('resetAll','重新开始','btn primary'));return
 case 'resetAll':clearAll();render();return
 case 'guide':guide();return
 case 'scene':clearAll();if(val==='audience')flow.insights=true;return oldAction(key)
 case 'audSources':explain();return
 case 'create':create();return
 case 'pickV':case 'pickDir':case 'pickD':pick(cmd);return
 case 'both':s.video=true;s.detail=true;render();return
 case 'video':if(!s.video)return pick('pickDir');break
 case 'detail':if(!s.detail)return pick('pickD');break
 case 'addV':case 'addD':case 'removeV':case 'removeD':flow.insights=false;flow.tab=0;break
 case 'aud-settings':case 'goConfig':
 if(!picked().length)return notify('请先勾选要制作的脚本')
 s.page=2;flow.tab=1;render();return
 case 'goTasks':s.page=2;flow.tab=2;render();return
 case 'aud-plan':case 'aud-review':case 'goAudit':
 flow.tab=0;s.page=2
 if(cmd==='goAudit')return oldAction('aud-review')
 break
 case 'manual':case 'other':openSimple(cmd);return
 case 'loadScript':{
 const text=val==='other'?'读完一本绘本，床头就有放书的位置。用完往里一放，下次伸手就能拿。':$('#manualText').value.trim()
 if(!text)return notify('请填写脚本正文')
 const d=makeDraft(topics[0]);Object.assign(d,{label:'自备脚本',goal:'自备脚本',question:text.slice(0,22),text,texts:[text,text],info:{scene:'用户提供',pain:'未指定',angle:'原稿',solution:'沿用原文'}})
 a.drafts.push(d);a.platform=s.platform;a.writtenStyle='用户提供';a.view='review';a.draftIndex=a.drafts.length-1;flow.tab=0;s.page=2;close();render();return}
 case 'make':
 if(flow.films.length){
 expandDialog('重新生成示例时间轴？','<p>本地演示将替换上轮时间轴、审片和导出状态。正式工作台保留已有版本。</p>',btn('close','取消')+btn('again','重新生成','btn primary'));return}
 generate();return
 case 'again':generate();return
 case 'hold':flow.paused=!flow.paused;render();return
 case 'fast':clearInterval(workTimer);flow.films.forEach(f=>f.state=5);flow.working=false;flow.paused=false;render();return
 case 'film':flow.index=n;flow.part=flow.films[n].warn?1:0;flow.editTab=0;openPage(3);return
 case 'cut':flow.part=n;flow.editTab=0;render();return
 case 'tools':flow.editTab=n;render();return
 case 'fix':flow.part=1;flow.editTab=0;changeFilm(f=>{f.images[1]=1177;f.warn=false});return
 case 'replace':changeFilm(f=>{f.images[flow.part]=n;f.warn=f.g===0&&f.images[1]===1178});return
 case 'saveLine':changeFilm(f=>f.captions[flow.part]=$('#lineEdit').value);return
 case 'undoFilm':{
 const f=flow.films[flow.index]
 if(!f.changes.length||flow.exporting)return
 const {part,...old}=f.changes.pop()
 Object.assign(f,old,{approved:false,choose:false,ver:f.ver+1})
 flow.part=part;render();return}
 case 'pass':{
 const f=flow.films[flow.index]
 if(f.warn&&!f.approved){expandDialog('仍有动作方向疑点','<p>文案说放回绘本，画面是取走。可先换镜再审。</p>',btn('close','返回核对')+btn('accept','仍然通过','btn primary'));return}
 f.approved=!f.approved;f.choose=f.approved;render();return}
 case 'accept':close();flow.films[flow.index].approved=true;flow.films[flow.index].choose=true;render();return
 case 'checkAll':{
 const next=printable().length!==approved().length;approved().forEach(f=>f.choose=next);render();return}
 case 'exportNow':runExport();return
 case 'sample':expandDialog('XQ15A · 已有参考样片',`<video controls muted playsinline src="${D.sample}" style="width:100%;max-height:48vh;background:#141f30"></video><p>用于了解成片效果。这是之前制作的样片，不随本页的改字、换镜和设置变化。</p>`,btn('close','关闭','btn primary'));return
 }
 oldAction(key)
}
document.addEventListener('change',ev=>{
 const el=ev.target
 if(el.dataset.setting){flow.cfg[el.dataset.setting]=el.value;render(true)}
 if(el.dataset.filmopt)changeFilm(f=>f.config[el.dataset.filmopt]=el.value)
 if(el.dataset.export!==undefined){flow.films[+el.dataset.export].choose=el.checked;render(true)}
})
dialog.addEventListener('close',()=>dialog.querySelectorAll('video').forEach(v=>v.pause()))
document.title='实拍混剪 · 方案 C 全流程演示'
clearAll();render()

})()
