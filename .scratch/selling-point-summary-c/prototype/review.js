const plans=[
 ['孩子听完故事刚睡着，家长还坐在床边。','从哄睡后轻轻收书讲起，最后回到第二晚怎么找到同一本绘本。','床头留有置物空间，伸手就能收好绘本，封面朝外方便辨认。'],
 ['早上侧身走到衣柜前，床边只够一个人通过。','先看过道，再蹲下看脚尖和床腿的距离。','支撑腿收在床沿里面，给脚尖留出位置。'],
 ['晚上坐在床上看书，双手都在翻书。','从反复扶枕头的麻烦，引到试床时的坐姿。','宽厚软包固定在床头，坐起来就能往后靠。'],
 ['挑样床时，床垫挡住了底下的结构。','从掀开床垫这个动作开始，依次看木条排列和固定处。','通过床架实拍看清支撑结构，不凭外观推断承重。'],
 ['小卧室布置床和衣柜，还要给柜门留出开合位置。','把量床垫的尺寸和实际床身占地放在一起看。','床尾和两侧齐边，规划过道时可少算一圈外凸的床框。'],
 ['床和衣柜之间没有多余的位置摆床头柜。','从柜门打不开的困扰切入，寻找不占地的收书位置。','用床头的置物空间收书，床边过道留给走动和开柜门。'],
 ['关灯前只读几页，第二晚还要接着读。','从找不到上次读的书切入，强调合上、放回和再取。','把书竖放在床头，封面留在外面，下一次容易找到。'],
 ['睡前陪孩子读绘本，双手忙着托书和翻页。','从腾不出手扶枕头切入，演示后背怎样靠住。','靠着床头软包，把手留给翻书。'],
 ['陪读后从床沿起身，双脚要往回收。','从坐到站的落脚动作切入，观察床腿的位置。','内收的床腿为床沿下方留出落脚位置。'],
 ['儿童房里，床边还想铺一块阅读地垫。','从地垫能否铺开切入，提醒量床身的实际宽度。','三面齐边能减少床框外凸，方便规划阅读区。'],
 ['读完书下床关灯，被角挡住视线。','从坐在床沿准备站起时的视角切入。','床腿向内收，给床沿外侧留下空间。'],
 ['卧室床边准备放带底座的阅读灯。','从灯座占地切入，比较床垫和床框的边缘。','三面齐边，量过床边的剩余宽度再选灯座。'],
 ['到店挑木床，想比较支撑腿的外形和位置。','从看粗细转到看床腿与床沿的位置关系。','内收的圆柱床腿给脚旁留出空间。'],
 ['挑床时习惯用手按两下靠背。','对比手按和身体后靠两个动作，引导按日常坐姿体验。','软包可以靠坐，实际支撑感适合亲自坐下感受。'],
 ['想在卧室读书，又没地方加一把休闲椅。','从卧室少一把椅子切入，展示坐在床上看书的场景。','床头自带软包，床边也能成为阅读角。']
]
const secondLines=['从书的收放动作讲便利','低机位交代床腿内收','坐靠体验与手按对照','移开床垫看木条排列','对照床垫与床框边缘']
const alternate=[
 '看床头这一小段，书竖着放进去，封面还能露出来。第二天想找哪本，伸手就能拿到。',
 '绕到床边蹲下来看看，支撑腿藏在床沿里面，靠近床边的那点地方，正好留给脚尖。',
 '试床的时候，拿本书坐一会儿，往后靠一靠。比起用手按两下，后背更知道这块软包合不合适。',
 '站在床边看不清楚，可以先把床垫抬一下。木条怎么排，两边怎么固定，这时候就能看明白。',
 '顺着床尾往两侧看，边框跟床垫齐平。把房间和床身的尺寸都记好，剩下的过道就好安排了。'
]
const auxGroups=[2,4,0,1,1]
const auxFor=t=>usable(auxGroups[t.g])?auxGroups[t.g]:null
const planKey=t=>JSON.stringify([who()[t.p],t.g,t.pain])
const detailsFor=t=>{
 const [scene,angle,solution]=plans[topics.indexOf(t)]||['自定义使用场景',secondLines[t.g],t.copy[2]]
 const edit=a.notes[planKey(t)]
 return {scene,pain:t.pain,angle,solution,...edit}
}
const no=i=>String(i+1).padStart(2,'0')
window.scriptSection=()=>typeof a!=='undefined'&&a.view==='review'?'审脚本表　/　核对文案':'准备脚本　/　选题策划'
function audHeader(){
 const review=a.view==='review'
 return `<div class="bar row">
 ${btn('aud-plan','准备脚本','tab'+(!review?' on':''))}
 ${btn('aud-review','审脚本表'+(a.drafts.length?' <small>'+a.drafts.length+'</small>':''),'tab'+(review?' on':''),'',!a.drafts.length,!a.drafts.length?'写完脚本后可审稿':'审脚本表')}
 ${btn('aud-settings','生成设置','tab','',!a.drafts.length)}
 <i class="sp"></i>${review?`<small>${esc(a.platform)}　·　${esc(a.writtenStyle)}</small>`:btn('other','导入脚本表','link')+btn('manual','手动添加脚本','link','cross')}</div>`
}
function planningDetail(t,list){
 if(!t)return `<div class="empty"><div>${icon('book',30)}<h3>等待选题</h3><p>请先选择合适的人群和有画面依据的卖点。</p></div></div>`
 const others=allTopics().filter(x=>x.g===t.g&&(!a.mode||a.people.includes(x.p))&&!list.some((z,i)=>i!==a.index&&z.g===x.g&&z.p===x.p))
 const info=detailsFor(t),aux=auxFor(t)
 return `<section class="aud-preview scroller">
 <div class="row topLine"><h3>选题策划</h3>${pill(no(a.index),'blue')}<span class="sp"></span>${btn('aud-adjust','修改策划','link','sliders')}</div>
 <div class="planCard">
 <div class="row wrap">${pill(esc(who()[t.p]),'blue')}<small>主卖点 · ${focusNames[t.g]}</small></div>
 <h2>${esc(t.q)}</h2>
 <p>${escText(info.scene)}</p>
 </div>
 <div class="planFacts">
 ${[['具体痛点',info.pain],['解决方案',info.solution],['切入角度',info.angle],['辅助卖点',aux==null?'只讲主卖点':groups[aux][0]]].map(([k,v])=>`<div><b>${k}</b><p>${escText(v)}</p></div>`).join('')}
 </div>
 <div class="row swap wrap"><span>同一卖点，换人群</span>${others.length>1?others.map(x=>`<button data-do="aud-switch:${x.p}" class="swapButton" aria-pressed="${t.p===x.p}">${esc(who()[x.p])}</button>`).join(''):btn('aud-compare','查看其他人群','link','refresh')}</div>
 <div class="row stripLabel"><b>候选实拍</b><small>点击查看素材</small><i class="sp"></i>${pill(groups[t.g][3],tone(groups[t.g][3]))}</div>
 <div class="row pics">${refs[t.g].map(i=>`<button class="audThumb" data-do="shot:${t.g}:${i}">${img(i)}<span>${D.code[i]} · ${names[i]}</span></button>`).join('')}</div>
 </section>`
}
function editPlan(){
 const t=planList()[a.index],d=detailsFor(t)
 expandDialog('修改第 '+(a.index+1)+' 条选题',`<form id="planEdit">
 <div class="row">${pill(esc(who()[t.p]),'blue')}<b>${focusNames[t.g]}</b></div>
 ${[['scene','生活场景'],['pain','具体痛点'],['angle','切入角度']].map(([k,v])=>`<label>${v}<textarea rows="2" name="${k}" required maxlength="120">${esc(d[k])}</textarea></label>`).join('')}
 <small>修改只作用于本条策划。原型用预设内容模拟写稿。</small><p id="editError" role="alert"></p></form>`,`${btn('aud-restore','恢复默认','link')}<i class="sp"></i>${btn('close','取消')}<button form="planEdit" type="submit" class="btn primary">保存策划</button>`)
}
document.addEventListener('submit',ev=>{
 if(ev.target.id!=='planEdit')return
 ev.preventDefault()
 const form=new FormData(ev.target),entry=Object.fromEntries([...form].map(([k,v])=>[k,v.trim()]))
 if(Object.values(entry).some(v=>!v)){ $('#editError').textContent='请填写完整的场景、痛点和切入角度。';return }
 a.notes[planKey(planList()[a.index])]=entry
 close();render(true);notify('本条策划已更新')
})
function makeDraft(t){
 const info=detailsFor(t)
 const label=who()[t.p],key=planKey(t),edit=a.notes[key]
 const lines=t.copy.slice()
 if(edit){
  if(edit.pain!==t.pain)lines[0]=edit.pain
  const orig=plans[topics.indexOf(t)]
  if(edit.scene!==(orig?.[0]??'自定义使用场景'))lines[1]=edit.scene
 }
 const first=a.template==='选购问答'?[t.q,lines[1],lines[2]]:lines
 return {label,goal:focusNames[t.g],question:t.q,info,aux:auxFor(t),texts:[first.join('\n'),[t.q,edit?.pain||t.pain,alternate[t.g]].join('\n')],text:first.join('\n'),version:0,checked:true,edited:false,previous:null}
}
function startWriting(){
 const topicsNow=planList()
 if(!topicsNow.length||topicsNow.length!==s.count)return
 close()
 const total=topicsNow.length
 expandDialog('AI 写脚本',`<div class="writing"><div class="row"><strong>${s.platform} · ${total} 条选题</strong>${pill('原型模拟','blue')}</div><progress max="${total}" value="0"></progress><p role="status">正在整理选题和卖点…</p></div>`,btn('close','取消写稿','btn'))
 let i=0
 const drafts=[]
 const stop=()=>{clearInterval(tick);dialog.removeEventListener('close',stop)}
 const tick=setInterval(()=>{
  if(!dialog.open||!$('.writing'))return stop()
  drafts.push(makeDraft(topicsNow[i]));i++
  $('.writing progress').value=i
  $('.writing p').textContent=`已完成 ${i} / ${total} 条`
  if(i===total){
   stop()
   a.drafts=drafts;a.draftIndex=0;a.platform=s.platform;a.writtenStyle=a.template
   a.confirmed=false;a.view='review';a.library=false
   close();render();notify('已写好 '+total+' 条示例脚本，可以开始审稿')
  }
 },460)
 dialog.addEventListener('close',stop)
}

const picked=()=>a.drafts.filter(d=>d.checked&&d.text.trim())
function reviewPage(){
 const d=a.drafts[a.draftIndex],all=picked().length===a.drafts.length
 return `<main class="pane work aud">${audHeader()}<div class="reviewShell">
 <div class="reviewHead row"><h2>审脚本表</h2>${pill('本地示例','blue')}<small>共 ${a.drafts.length} 条</small><i class="sp"></i><small>修改仅保留在当前页面</small></div>
 <div class="auditGrid"><div class="reviewList"><div class="reviewToolbar row"><label class="row"><input id="pickAll" type="checkbox" ${!all&&picked().length?'class="partial"':''} ${all?'checked':''}>全选</label><i class="sp"></i><small>按首句选稿</small></div>
 <div class="scroller">${a.drafts.map((x,i)=>`<div class="draftRow ${i===a.draftIndex?'on':''}">
 <input type="checkbox" data-draft="${i}" aria-label="勾选第 ${i+1} 条" ${x.checked?'checked':''}>
 <button data-do="aud-draft:${i}"><div class="row"><small>${no(i)}</small><b>${esc(x.label)}</b><i class="sp"></i>${x.edited?pill('已修改','green'):''}</div>
 <span>${esc(x.text.split('\n')[0]||'待填写文案')}</span><small>${x.goal}　·　${x.text.trim().length} 字</small></button></div>`).join('')}</div></div>
 <div class="reader scroller">
 <div class="pagePaper">
 <div class="row paperHead"><h3>第 ${a.draftIndex+1} 条</h3>${pill(esc(d.label),'blue')}${pill(d.goal,'gray')}<div class="sp"></div>${d.previous?btn('aud-undo','撤销重写','link'):''}${btn('aud-rewrite','重写本条','btn','refresh')}</div>
 <details class="context"><summary>查看选题依据　${esc(d.question)}</summary>
 ${[['生活场景',d.info.scene],['具体痛点',d.info.pain],['切入角度',d.info.angle],['解决方案',d.info.solution]].map(([k,v])=>`<p><b>${k}</b>　${escText(v)}</p>`).join('')}</details>
 <div class="row textLabel"><b>脚本全文</b><i class="sp"></i><small id="length">${d.text.trim().length} 字</small></div>
 <textarea id="fullText" spellcheck="false" aria-label="脚本全文" rows="7" placeholder="输入脚本正文">${esc(d.text)}</textarea>
 <div class="row editFoot"><small id="saveNote">${d.edited?'已修改 · 保存在本页':'可以直接修改正文'}</small><i class="sp"></i>${btn('aud-draft:'+(a.draftIndex-1),'上一条','btn','back',!a.draftIndex)}${btn('aud-draft:'+(a.draftIndex+1),'下一条','btn','arrow',a.draftIndex===a.drafts.length-1)}</div>
 </div></div></div>
 <div class="row auditFoot"><strong id="selectedCount">已选 ${picked().length} / ${a.drafts.length} 条</strong><span class="sp"></span>${btn('aud-plan','返回准备脚本','btn','back')}${btn('aud-settings','进入生成设置 '+icon('arrow'),'btn primary','',!picked().length)}</div>
 </div></main>`
}
function handoff(){
 if(!picked().length){notify('请先在审脚本表勾选有正文的脚本');return}
 const selected=picked()
 expandDialog('生成设置 · 交接预览',`<b>${esc(a.platform)}　·　已选 ${selected.length} 条脚本</b>${selected.map(x=>`<div class="variant">${pill(x.goal,'blue')}　${esc(x.label)}<p>${escText(x.text)}</p></div>`).join('')}<small>原型演示到这里。后续配音、字幕、包装和画面设置沿用现有工作台。</small>`,btn('close','返回审脚本表','btn primary'))
}
function reviewAction(cmd,val){
 switch(cmd){
 case 'aud-adjust':editPlan();break
 case 'aud-restore':delete a.notes[planKey(planList()[a.index])];close();render(true);break
 case 'aud-write':
  if(a.drafts.length){
   expandDialog('重新写这一批脚本？',`<p>新的 ${s.count} 条脚本写好后，会替换审脚本表里的 ${a.drafts.length} 条稿件，包括已修改的内容和勾选状态。</p>`,`${btn('close','取消')}<i class="sp"></i>${btn('aud-replace','重新写稿','btn primary')}`)
  }else startWriting()
  break
 case 'aud-replace':close();setTimeout(startWriting,40);break
 case 'aud-draft':a.draftIndex=Number(val);render();break
 case 'aud-settings':handoff();break
 case 'aud-rewrite':{
  const d=a.drafts[a.draftIndex]
  d.previous={version:d.version,text:d.text,edited:d.edited}
  d.version=1-d.version;d.text=d.texts[d.version];d.edited=false
  render();notify('本条已切换为另一版示例，可撤销');break
 }
 case 'aud-undo':{
  const d=a.drafts[a.draftIndex];Object.assign(d,d.previous);d.previous=null;render();break
 }
 default:return false
 }
 return true
}
document.addEventListener('change',ev=>{
 const x=ev.target
 if(x.id==='pickAll'){a.drafts.forEach(d=>d.checked=x.checked&&!!d.text.trim());render()}
 if(x.dataset.draft!==undefined){
 const d=a.drafts[+x.dataset.draft]
 if(!d.text.trim()){notify('请先填写脚本正文');x.checked=false;return}
 d.checked=x.checked;render()
 }
})
document.addEventListener('input',ev=>{
 if(ev.target.id!=='fullText')return
 const d=a.drafts[a.draftIndex]
 d.text=ev.target.value;d.edited=true
 const n=d.text.trim().length
 if(!n){d.checked=false;$('.draftRow.on input').checked=false}
 $('#length').textContent=n+' 字'
 $('#saveNote').textContent=n?'已修改 · 保存在本页':'正文为空，已取消勾选'
 $('.draftRow.on button>span').textContent=d.text.split('\n')[0]||'待填写文案'
 $('.draftRow.on button>small').textContent=d.goal+'　·　'+n+' 字'
 if(!$('.draftRow.on .pill'))$('.draftRow.on .row').insertAdjacentHTML('beforeend',pill('已修改','green'))
 const c=picked().length
 $('#pickAll').indeterminate=!!c&&c!==a.drafts.length
 $('#pickAll').checked=c===a.drafts.length
 $('#selectedCount').textContent=`已选 ${c} / ${a.drafts.length} 条`
 $('.auditFoot .primary').disabled=!c
})

