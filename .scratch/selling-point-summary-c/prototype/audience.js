const esc=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const people=['亲子共读家庭','小卧室家庭','睡前阅读者','注重用料的人']
const needs=['哄睡后收书，尽量少折腾','床边过道窄，家具难摆','靠坐久了，枕头容易滑','想看清床垫下面的结构']
const focusNames=['床头置物','床腿内收','软包靠背','排骨架支撑','三面齐边','木框与连接','靠包拆洗','上下床高度']
const refs=[[1192,1177,1179],[1158,1182,1181],[1188,1170,1184],[1207,1212,1211],[1111,1158,1131],[1206,1175,1176],[1138,1136],[]]
const topics=[
[0,0,'孩子刚睡着，绘本往哪儿放？','陪孩子读完故事，手里还捧着书。起身放回书架，又怕惊动刚睡着的孩子。','故事讲完了，孩子刚闭上眼，手里的绘本怎么办？','这时候最不想做的，就是掀开被子，再摸黑走到书架边。','看软包后面这道木边。书一合，顺手往里一放，封面还露着一截。明晚孩子说“还要听昨天那本”，一眼就找到了。'],
[1,1,'床和衣柜之间，脚往哪儿落？','床边只剩一条窄过道，侧身去开衣柜时，脚尖容易碰到床腿。','床边这条过道，拿尺子量着够宽，真走起来呢？','早上侧着身去衣柜拿衣服，脚尖最容易碰上的，是下面这根床腿。','蹲下来从侧面看，床腿往里收了一截。沿着床边迈步，脚尖就多了点落脚的地方。'],
[2,2,'晚上看书，为什么总在扶枕头？','坐在床上看书时，临时垫在后背的枕头容易往下滑。','一章书还没读完，先得把身后的枕头往上拽两回。','睡前喜欢坐着看书，挑床的时候，记得也试试坐起来的姿势。','这张床把宽厚的软包直接做在了床头。把枕头移开，像这样往后一靠，双手就能腾出来翻书了。'],
[3,3,'床垫铺好以后，看不见的地方怎么挑？','看样床时床垫盖住了底下的支撑结构，难以比较用料。','去店里看床，记得让店员帮你把床垫抬起来。','床品一铺，底下到底怎么托住床垫，站在旁边很难看明白。','这张床横着铺的是一排松木条。镜头拉近一点，看木条怎么排、两头怎么固定，下次对比就知道该看哪里了。'],
[1,4,'衣柜门打开，床尾还能过人吗？','卧室要同时放下床和衣柜，床尾多伸出来一点就会挤占过道。','衣柜门打开以后，床尾还剩几步路？','挑床只记床垫尺寸，有时会漏掉四周凸出来的床框。','看这张床，床尾和两侧都跟床垫齐边。量房时再把柜门打开要占的位置算进去，给自己留条路。'],
[1,0,'床边放不下柜子，书放哪儿？','床和衣柜离得近，放个床头柜会挡住柜门，书又不想堆在枕边。','床头柜一摆，旁边的衣柜门就开不全了。','可晚上读的那几页书，总得有个伸手能放的地方。','这张床把位置留在了床头。看软包后面，薄薄一本书竖着放进去，床边就不用专门为它再挤一张小柜子。'],
[2,0,'明晚接着读的那本，怎么顺手留在床边？','睡前每天只读几页，合上书随手一放，第二天常得翻开被子找书。','关灯前读到一半的书，你习惯把它放哪儿？','搁在枕头边，一翻身就压着了。收回书架，明晚又得下床拿。','看这张床的软包后面，有一道能竖着放书的位置。封面露在外头，伸手抽出来，就能接着读了。'],
[0,2,'陪孩子读两页，后背怎么靠？','睡前给孩子讲故事，两手翻着书，还得腾出手来调整靠枕。','讲到最有意思的一页，手还得伸到背后去捡枕头。','给孩子讲故事的时候，一只手托书，一只手翻页，真没空一直调整坐姿。','看床头这块软包，坐起来就能靠。去试床的时候，不妨也拿本书，照着平时讲故事的样子坐一会儿。'],
[0,1,'坐在床边陪读，起身时脚往哪儿收？','床边陪读后想起身，脚往回收时容易抵住外凸的床腿。','陪孩子读完书，坐在床沿准备起身，脚总要先往里收一点。','这时候床腿在哪儿，就很有关系。','顺着床沿往下看，支撑腿往里面让了一截，脚有地方落，起身时也好借力。'],
[0,4,'儿童房想留一块铺地垫的地方','房间里既要放床，又想留出铺地垫、坐下来读书的位置。','儿童房里，这块地垫能不能铺开，有时就差床边这一截。','选好床垫的宽度，别忘了再看看床框会多出来多少。','这张床三面齐边。顺着床尾看过去，边框没再往外伸。把实际占地量清楚，就好规划床边那块阅读区了。'],
[2,1,'半夜下床，脚尖先碰到哪儿？','读完书想下床关灯，脚下视线被被角挡住。','看完书，准备下床去关灯，脚往床沿一放，先碰到什么？','被角垂下来，床腿藏在哪儿就不太看得清。','从这个低角度看，床腿收在床沿里面。靠近床边那一小段位置，能留给脚尖。'],
[2,4,'想在床边留个阅读角，怎么量位置？','卧室还想放一盏落地阅读灯，床边地面要给灯座留下空间。','给卧室添一盏阅读灯，别只量床垫到墙的距离。','落地灯的底座，正好占的是床框伸出来的那块地方。','这款床三面齐边，床框和床垫边缘对齐。量一量剩下的空地，再去挑灯座的大小。'],
[3,1,'看床腿，除了粗细还要看哪里？','只看床腿外观，不容易发现支撑件会不会挡住脚。','看木床腿，光看这根柱子有多粗，容易漏掉一个细节。','绕到床的侧面，把视线放低，看看它和床沿是不是在一条线上。','这款床的腿往内收，外侧留出一小段空位。贴着床走的时候，这点位置就用得上了。'],
[3,2,'试软包，手按一下就够了吗？','用手按压和身体后靠的感受不一样，买前想知道怎么试。','试床头软包，按一下就走了吗？','手掌只能试到一小块，坐起来后，靠到的却是整个后背。','你看这块宽厚软包，先用手感受一下，再像平时看书那样坐着往后靠。两个动作都试过，才好判断自己喜不喜欢。'],
[1,2,'卧室放不下单人椅，晚上想靠哪儿？','小卧室没有位置再放阅读椅，床也得兼顾坐着看书。','小卧室里，挤不下一把单人椅，晚上还想坐着读会儿书。','这时候挑床，我会多试一个动作。把枕头挪开，直接靠着床头坐。','这张床的软包从床头铺过来，后背有地方靠。书一打开，这里就是睡前的阅读角。']
].map(([p,g,q,pain,hook,scene,body])=>({p,g,q,pain,copy:[hook,scene,body]}))
const isOn=i=>s.sel[i]?.some(Boolean)
const usable=i=>isOn(i)&&([1,3].includes(i)?s.sel[i][0]:true)&&i<5
const who=()=>[...people,...a.custom.map(x=>x.name)]
const newAudience=()=>({mode:0,people:[0,1,2],index:0,custom:[],library:false,overrides:{},view:'plan',drafts:[],draftIndex:0,platform:null,notes:{},template:'生活分享',confirmed:false})
let a=newAudience()
const allTopics=()=>[...a.custom.map((x,j)=>({p:people.length+j,g:x.g,q:x.pain,pain:x.pain,copy:[x.pain,'这种情况下，挑床时可以留意'+focusNames[x.g]+'。',x.text]})),...topics].filter(x=>usable(x.g))
const escText=txt=>esc(txt).replaceAll('\n','<br>')
function planList(){
 const source=allTopics().sort((x,y)=>Number(y.g===a.firstGoal)-Number(x.g===a.firstGoal)||Number(y.p===a.prefer)-Number(x.p===a.prefer)).filter(x=>a.mode===0?x.p<people.length:a.people.includes(x.p))
 const list=[],used=new Set(),usedPeople=new Set(),usedGoals=new Set()
 for(let i=0;i<s.count;i++){
  const allowed=source.filter(t=>!used.has(t.p+'-'+t.g))
  let chosen=allowed.find(t=>!usedPeople.has(t.p)&&!usedGoals.has(t.g))||allowed.find(t=>!usedPeople.has(t.p))||allowed.find(t=>!usedGoals.has(t.g))||allowed[0]
  if(!chosen)break
  list.push(chosen);used.add(chosen.p+'-'+chosen.g);usedPeople.add(chosen.p);usedGoals.add(chosen.g)
 }
 // 切换当前选题的人群时，其他选题的主卖点和画面保持不动。
 const assigned=new Set()
 return list.map((t,i)=>{
  const choices=source.filter(x=>x.g===t.g&&!assigned.has(x.p+'-'+x.g))
  const item=choices.find(x=>x.p===a.overrides[i])||choices.find(x=>x.p===t.p)||choices[0]
  assigned.add(item.p+'-'+item.g)
  return item
 })
}
function config(){
return `<aside class="aud-config scroller">
<h3>选题设置</h3>
<div class="row setrow"><label for="platform">投放平台</label><i class="sp"></i><select id="platform">${['淘宝信息流','抖快','小红书'].map(x=>`<option ${s.platform===x?'selected':''}>${x}</option>`).join('')}</select></div>
<div class="row setrow"><span>计划条数</span><i class="sp"></i><div class="amount">${btn('minus','−','square','',s.count<=1,'减少一条')}<b>${s.count}</b>${btn('plus','＋','square','',s.count>=5,'增加一条')}</div></div>
<div class="row setrow"><label for="tmpl">爆文模板</label><i class="sp"></i><select id="tmpl">${["生活分享","选购问答"].map(t=>`<option ${t===a.template?"selected":""}>${t}</option>`).join("")}</select></div>
<div class="row inset">${icon('book')}<strong>核心卖点</strong><i class="sp"></i>${btn('aud-lib',`已选 ${selected()} 项 ${icon('right',14)}`,'link')}</div>
<div class="rule"></div><div class="row"><h3>目标消费人群</h3><i class="sp"></i>${a.mode?pill('已选 '+a.people.length,'blue'):''}</div>
<div class="seg">${['AI 自动分配','指定人群'].map((name,i)=>`<button data-do="aud-mode:${i}" aria-pressed="${a.mode===i}">${name}</button>`).join('')}</div>
<p class="hint">${a.mode?'只给勾选的人群写。可多选。':'按卖点和实拍分配，也可点选下方人群。'}</p>
<div class="people">${who().map((n,i)=>{
 const has=allTopics().some(x=>x.p===i),active=a.mode?a.people.includes(i):planList().some(x=>x.p===i)
 const desc=has?(needs[i]||a.custom[i-people.length]?.pain):'请先勾选对应卖点'
 const item=`<div><b>${esc(n)}</b><small>${esc(desc)}</small></div>`
 return `<div class="person row ${active?'has':''}">${a.mode?`<label class="personBody"><input type="checkbox" data-person="${i}" ${a.people.includes(i)?'checked':''}>${item}</label>`:btn('aud-only:'+i,`<i></i>${item}`,'personBody')}${i>=people.length?btn('aud-edit:'+i,'编辑','link'):''}</div>`
}).join('')}</div>
${btn('aud-new','自定义人群与痛点','link addCustom','cross')}
</aside>`
}
function queueList(list){
 return `<div class="aud-list"><div class="row topLine"><h3>选题安排</h3>${pill(list.length+' / '+s.count,'blue')}<i class="sp"></i>${btn('aud-lib','调整卖点','link','sliders')}</div>
 <div class="scroller topics">${list.map((t,i)=>`<button data-do="aud-pick:${i}" class="topic ${a.index===i?'on':''}" aria-pressed="${a.index===i}">
 ${img(refs[t.g][0])}
 <div class="ti"><div class="row"><small>0${i+1}</small><strong>${esc(who()[t.p])}</strong></div>
 <b>${esc(t.q)}</b>
 <small>${icon('film',13)} ${focusNames[t.g]} · ${groups[t.g][2].length} 条素材</small></div></button>`).join('')}
 ${list.length<s.count?`<div class="warningBox"><strong>还有 ${s.count-list.length} 条待安排</strong><p>${!selected()?'请先勾选要讲的核心卖点。':a.mode&&!a.people.length?'请勾选人群或新增一类人群。':'当前可用的人群和卖点组合不足。可多选人群或补充卖点。'}</p>${btn('aud-lib','查看卖点库','link')}</div>`:''}
 ${s.sel.slice(0,8).some((b,i)=>b.some(Boolean)&&!usable(i))?'<p class="hint callout">部分已选卖点需要补充画面或核对配置，暂未安排选题。</p>':''}
 </div><div class="row queueFoot"><small>写完自动进入审脚本表</small><i class="sp"></i>${btn('aud-write','AI 写脚本','btn primary','spark',list.length!==s.count)}</div></div>`
}
function audiencePageView(){
 if(a.view==='review'&&a.drafts.length)return reviewPage()
 const list=planList()
 a.index=Math.max(0,Math.min(a.index,list.length-1))
 const main=a.library?`<div class="aud-library"><div class="libTitle row"><h3>勾选核心卖点</h3><i class="sp"></i>${btn('aud-back','返回人群与选题','btn primary','back')}</div>${library()}</div>`:
 `<div class="aud-main">${config()}${queueList(list)}${planningDetail(list[a.index],list)}</div>`
 return `<main class="pane work aud">${audHeader()}${main}</main>`
}
function expandDialog(caption,content,foot='',wide=false){
 s.mode='aud'
 dialog.className=wide?'big audDialog':'audDialog'
 dialog.innerHTML=`<div class="dialoghead row"><h2>${caption}</h2><div class="sp"></div>${btn('close','','square','close',false,'关闭')}</div><div class="dialogbody">${content}</div>${foot?`<div class="dialogfoot row">${foot}</div>`:''}`
 if(!dialog.open)dialog.showModal()
}
function customForm(g,edit=-1){
 const choices=focusNames.map((label,i)=>usable(i)?`<option value="${i}" ${g===i?'selected':''}>${label}</option>`:'').join('')
 const old=a.custom[edit-people.length]
 if(!choices)return expandDialog('先勾选可用卖点','<p>选中有实拍依据的核心卖点，再添加自定义人群。</p>',btn('aud-lib','查看卖点','btn primary'))
 expandDialog(edit<0?'自定义人群与痛点':'修改人群与痛点',`<form id="audForm" data-edit="${edit}">
 <label>消费人群<input required maxlength="22" name="name" placeholder="例如，二胎家庭" value="${esc(old?.name||'')}"></label>
 <label>生活场景和具体痛点<textarea name="pain" rows="3" required maxlength="96" placeholder="例如，哄睡小宝后，大宝还想接着看书，又不敢起身去书架上拿。">${esc(old?.pain||'')}</textarea></label>
 <label>想讲的主卖点<select name="goal">${choices}</select></label>
 <small>原型只把你的输入接入本地示例。不会调用模型或保存到工作台。</small>
 <p id="audError" role="alert"></p></form>`,`${edit>=0?btn('aud-remove:'+edit,'删除','link danger'):''}<div class="sp"></div>${btn('close','取消')}<button type="submit" class="btn primary" form="audForm">应用到选题</button>`)
}
function clearPlan(){a.firstGoal=null;a.prefer=null;a.index=0;a.overrides={}}
function redraw(){
 const scroll=['.aud-config','.topics'].map(x=>$(x)?.scrollTop||0)
 render(true)
 ;['.aud-config','.topics'].forEach((x,i)=>{if($(x))$(x).scrollTop=scroll[i]})
 const queue=$('.topics'),t=$('.topic.on')
 if(t&&queue&&(t.offsetTop<queue.scrollTop||t.offsetTop+t.offsetHeight>queue.scrollTop+queue.clientHeight))t.scrollIntoView({block:'nearest'})
}
window.audienceAction=(cmd,val)=>{
 if(reviewAction(cmd,val))return true
 if(cmd==='all'){a.overrides={};return false}
 if(cmd==='plus'||cmd==='minus'){
  s.count=Math.max(1,Math.min(5,s.count+(cmd==='plus'?1:-1)));redraw();return true
 }
 if(cmd==='page'&&val==='1')a.library=false
 if(cmd==='scene'&&val==='audience'){openAudience();return true}
 if(!cmd.startsWith('aud-'))return false
 const value=Number(val)
 switch(cmd){
 case 'aud-lib':close();a.library=true;s.filter=0;s.expanded=0;break
 case 'aud-back':a.library=false;break
 case 'aud-plan':a.view='plan';a.library=false;break
 case 'aud-pick':close();a.index=value;a.library=false;break
 case 'aud-review':if(a.drafts.length)a.view='review';break
 case 'aud-switch':a.overrides[a.index]=value;break
 case 'aud-only':a.mode=1;a.people=[value];clearPlan();break
 case 'aud-mode':if(value!==a.mode){a.mode=value;clearPlan()}break
 case 'aud-new':customForm(planList()[a.index]?.g??0);return true
 case 'aud-edit':customForm(a.custom[value-people.length].g,value);return true
 case 'aud-custom':customForm(value);return true
 case 'aud-remove':
  a.custom.splice(value-people.length,1)
  a.people=a.people.filter(v=>v!==value).map(v=>v>value?v-1:v)
  close();clearPlan();break
 case 'aud-compare':{
  const curr=planList()[a.index],others=allTopics().filter(x=>x.g===curr.g)
  expandDialog('同一卖点 · '+focusNames[curr.g],others.map(t=>`<div class="variant"><b>${esc(who()[t.p])}</b><p>${escText(t.pain)}</p>${btn('aud-use:'+t.p+':'+t.g,'仅选择这类人群','link')}</div>`).join('')+btn('aud-custom:'+curr.g,'自定义人群与痛点','link','cross'))
  return true
 }
 case 'aud-use':{
  const goal=planList()[a.index].g
  a.mode=1;a.people=[value];close();clearPlan()
  const idx=planList().findIndex(t=>t.g===goal)
  a.index=Math.max(0,idx)
  if(idx<0){a.firstGoal=goal}
  break
 }
 }
 redraw();return true
}
document.addEventListener('change',ev=>{
 const input=ev.target

 if(input.id==='tmpl')a.template=input.value
 if(input.dataset.person===undefined)return
 const p=Number(input.dataset.person)
 if(input.checked)a.people.push(p)
 else a.people=a.people.filter(x=>x!==p)
 clearPlan();redraw()
})
document.addEventListener('submit',ev=>{
 if(ev.target.id!=='audForm')return
 ev.preventDefault()
 const form=ev.target,data=new FormData(form),name=data.get('name').trim(),pain=data.get('pain').trim(),g=Number(data.get('goal')),id=Number(form.dataset.edit)
 if(!name||!pain||who().some((x,i)=>i!==id&&x===name)){
  $('#audError').textContent='请填写人群和具体痛点，并使用不同的人群名称。';return
 }
 const text=[
 '软包后面留了放绘本的位置。看，书合起来往里一放，封面还露在外面。下次要拿的时候，伸手就能够到。',
 '从侧面看，床腿收在床沿里面。走近床边，外侧给脚尖留了一点位置。',
 '去试床时，把枕头挪开，直接往这块宽厚的软包上靠一靠，感受一下后背靠在哪里。',
 '把床垫掀开，横向铺着一排木条。看看木条如何排列，两头固定在哪里，心里就有底了。',
 '床尾和两侧都跟床垫齐边。对照房间实际尺寸，先给床边过道留出位置。'
 ][g]
 const target=id<0?people.length+a.custom.length:id
 a.custom[target-people.length]={name,pain,g,text}
 a.people=[target,...a.people.filter(v=>v!==target)]
 a.mode=1;clearPlan();a.prefer=target;close();redraw();notify('已加入指定人群 · 本地示例')
})
function openAudience(){
 clearInterval(timer);close();a=newAudience();s=initial()
 Object.assign(s,{page:2,tab:'points',stage:'done',time:24})
 render()
}
window.onPointChange=()=>clearPlan()
window.resetAudience=()=>{a=newAudience()}
window.resetDemo=openAudience
window.audiencePage=audiencePageView
document.title='实拍混剪 · 选题策划与审脚本表'
openAudience()

