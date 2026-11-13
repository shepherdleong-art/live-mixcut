// v2: all imported materials are available. Folder edits never depend on per-item approval.
Object.assign(iconPaths, {
  expand:'<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M8 8 3 3m13 5 5-5M8 16l-5 5m13-5 5 5"/>',
});
const STORAGE='live-mixcut-material-prototype-v2';
const LEGACY='live-mixcut-material-prototype-v1';
function cleanMaterial(m) {
  const {review,issue,...asset}=m;
  return {...asset,cats:Array.isArray(m.cats)?m.cats.filter(cat=>CATS.includes(cat)):[]};
}
let materials=fresh().map(cleanMaterial), stage='materials', folder='all', query='', view='grid';
let tileSize='medium', activeId=1, selected=new Set(), multi=false, undoState=null, toastTimer;
try {
  const stored=JSON.parse(localStorage.getItem(STORAGE));
  if (stored?.version===2&&Array.isArray(stored.materials)&&stored.materials.length) {
    materials=stored.materials.map(cleanMaterial);
    view=stored.view==='list'?'list':'grid';
    tileSize=['small','medium','large'].includes(stored.tileSize)?stored.tileSize:'medium';
  } else {
    const old=JSON.parse(localStorage.getItem(LEGACY));
    if(old?.version===1&&Array.isArray(old.materials)&&old.materials.length) {
      materials=old.materials.map(m=>{
        const base=fresh().find(x=>x.id===m.id);
        const changed=base&&(JSON.stringify(m.cats)!==JSON.stringify(base.cats)||m.start!==base.start||m.end!==base.end||m.description!==base.description);
        return {...cleanMaterial(m),manual:!!changed};
      });
    }
  }
} catch {}
function save() {
  try {
    localStorage.setItem(STORAGE,JSON.stringify({version:2,materials,view,tileSize}));
    $('#saved').innerHTML=icon('circlecheck')+' 已自动保存';
  } catch { $('#saved').textContent='修改仅保留在当前页面'; }
}
function snapshot() { undoState=JSON.stringify(materials); }
function toast(message) {
  clearTimeout(toastTimer); $('#toast').textContent=message; $('#toast').classList.add('show');
  toastTimer=setTimeout(()=>$('#toast').classList.remove('show'),2600);
}
function scoped() {
  return materials.filter(m=>folder==='all'||folder==='uncategorized'&&!m.cats.length||m.cats.includes(folder));
}
function visible() {
  return scoped().filter(m=>!query||`${m.title} ${m.filename} ${m.description} ${m.cats.join(' ')}`.toLowerCase().includes(query.toLowerCase()));
}
function current() { return materials.find(m=>m.id===activeId); }
function shortName(m) { return m.filename.replace(/^2026_\d+_\d+_\d+_\d+_/,''); }
function folderName() { return folder==='all'?'全部素材':folder==='uncategorized'?'未分类':folder; }
function renderSteps() {
  $('#steps').innerHTML=['素材文件夹','脚本与配镜','自动剪辑','成片检查'].map((label,i)=>`${i?`<span class="step-separator">${icon('next')}</span>`:''}<button class="step ${i===(stage==='materials'?0:1)?'active':''}" data-step="${i}" aria-current="${i===(stage==='materials'?0:1)?'step':'false'}"><span class="num">${i+1}</span>${label}</button>`).join('');
  $('#steps').querySelectorAll('button').forEach(button=>button.onclick=()=>{
    const n=+button.dataset.step;
    if(n===0) {stage='materials';render();}
    else if(n===1) enterScript();
    else toast('本版原型演示到脚本交接。');
  });
  $('#nextStep').textContent=stage==='materials'?'进入脚本':'返回素材';
}
function renderSidebar() {
  const entries=[['all','全部素材','grid',materials.length],...CATS.map(cat=>[cat,cat,'folder',materials.filter(m=>m.cats.includes(cat)).length]),['uncategorized','未分类','folder',materials.filter(m=>!m.cats.length).length]];
  $('#sidebar').innerHTML='<div class="side-label">素材文件夹</div>'+entries.map(([id,name,ic,n],i)=>`${i===1||id==='uncategorized'?'<div class="side-sep"></div>':''}<button class="folder ${folder===id?'active':''}" data-folder="${esc(id)}" aria-pressed="${folder===id}">${icon(ic)}<span>${name}</span><span class="count">${n}</span></button>`).join('')+'<div class="sidebar-foot"><p>浏览各个文件夹，<br>分错的直接修改所属文件夹。</p><button id="addSample" class="btn">'+icon('plus')+'补入演示素材</button></div>';
  $('#sidebar').querySelectorAll('[data-folder]').forEach(button=>button.onclick=()=>{
    folder=button.dataset.folder;query='';$('#search').value='';selected.clear();multi=false;
    activeId=visible()[0]?.id??null;
    $('#assetScroll').scrollTop=0;renderLibrary();renderViewer();
  });
  $('#addSample').onclick=addSample;
}
function renderGrid() {
  const items=visible();
  $('#assetGrid').className=`grid size-${tileSize}${view==='list'?' list':''}`;
  $('#assetGrid').innerHTML=items.length?items.map(m=>`<article class="asset-card ${activeId===m.id?'focused':''} ${selected.has(m.id)?'selected':''}" tabindex="0" role="button" aria-label="预览：${esc(m.title)}" data-id="${m.id}">
    <div class="thumb"><img src="${esc(m.media)}.jpg" alt="${esc(m.title)}" loading="lazy">${multi?`<label class="card-check"><input type="checkbox" data-select="${m.id}" aria-label="选择 ${esc(m.title)}" ${selected.has(m.id)?'checked':''}></label>`:''}<span class="play-overlay">${icon('play')}</span><span class="duration">${m.duration.toFixed(1)}s</span></div>
    <div class="card-info"><div class="card-title" title="${esc(m.title)}">${esc(m.title)}</div>${view==='list'?`<div class="list-file">${esc(m.filename)}</div>`:''}<div class="card-bottom"><span class="card-cat">${m.cats[0]||'未分类'}</span>${m.cats.length>1?`<span class="extra-cats" title="${esc(m.cats.slice(1).join('、'))}">+${m.cats.length-1}</span>`:''}${m.manual?'<span class="manual-marker">已调整</span>':''}</div></div></article>`).join(''):`<div class="empty">${icon('folder')}<p>${query?'没有找到匹配的素材':'这个文件夹暂时没有素材'}</p><p>${query?'试试其他关键词。':'素材归类到这里后，就会显示在此处。'}</p></div>`;
  $('#assetGrid').querySelectorAll('[data-id]').forEach(card=>{
    card.onclick=event=>{if(event.target.closest('.card-check'))return;openAsset(+card.dataset.id,!multi);};
    card.ondblclick=event=>{if(event.target.closest('.card-check'))return;openAsset(+card.dataset.id,false);openLightbox();};
    card.onkeydown=event=>{if(event.target.closest('input'))return;if(event.key==='Enter'||event.key===' '){event.preventDefault();openAsset(+card.dataset.id,true);}};
  });
  $('#assetGrid').querySelectorAll('[data-select]').forEach(input=>input.onchange=()=>{
    const id=+input.dataset.select;input.checked?selected.add(id):selected.delete(id);updateSelection();
  });
  updateSelection();
}
function updateSelection() {
  const items=visible();
  $('#batchbar').classList.toggle('hidden',!multi);
  $('#multiToggle').setAttribute('aria-pressed',String(multi));
  $('#selectedCount').textContent=`已选 ${selected.size} 段`;
  $('#batchCategory').disabled=!selected.size;
  $('#selectAll').checked=items.length>0&&items.every(m=>selected.has(m.id));
  $('#selectAll').indeterminate=items.some(m=>selected.has(m.id))&&!$('#selectAll').checked;
  $('#assetGrid').querySelectorAll('[data-id]').forEach(card=>{
    card.classList.toggle('selected',selected.has(+card.dataset.id));
    const check=card.querySelector('input');if(check)check.checked=selected.has(+card.dataset.id);
  });
}
function renderLibrary() {
  renderSidebar();
  $('#folderTitle').textContent=folderName();$('#folderTotal').textContent=`${visible().length} 段`;
  $('#gridView').classList.toggle('active',view==='grid');$('#listView').classList.toggle('active',view==='list');
  $('#tileSize').value=tileSize;$('#tileSize').disabled=view==='list';
  renderGrid();updateStatus();
}
function updateStatus() {
  $('#libraryStatus').textContent=`${materials.length} 段素材 · 双击放大预览`;
  $('#undo').disabled=!undoState;
}
function focusCards() {
  $('#assetGrid').querySelectorAll('[data-id]').forEach(card=>card.classList.toggle('focused',+card.dataset.id===activeId));
}
function openAsset(id,play=false) {
  activeId=id;focusCards();renderViewer(play);
  if(matchMedia('(max-width:1080px)').matches)$('#inspector').classList.add('open');
}
function setVideo(video,m,play=false) {
  if(!m) {video.pause();video.removeAttribute('src');video.removeAttribute('poster');video.dataset.id='';video.load();return;}
  if(video.dataset.id!==String(m.id)) {
    video.pause();delete video.dataset.rangeEnd;video.dataset.id=String(m.id);video.src=m.media+'.mp4';video.poster=m.media+'.jpg';
    video.onloadedmetadata=()=>{if(play)video.currentTime=m.start;};video.load();
  }
  if(play)video.play().catch(()=>toast('点击播放器的播放按钮即可预览。'));
}
function renderViewer(play=false) {
  const m=current();
  $('#previewTitle').textContent=m?.title||'素材预览';$('#previewFilename').textContent=m?shortName(m):'';
  $('#previewEmpty').classList.toggle('hidden',!!m);$('#preview').classList.toggle('hidden',!m);
  ['#expandPreview','#playRange','#editDetails'].forEach(s=>$(s).disabled=!m);
  $('#classPanel').classList.toggle('hidden',!m);
  setVideo($('#preview'),m,$('#lightbox').open?false:play);
  if($('#lightbox').open) {
    $('#largeTitle').textContent=m?.title||'素材预览';$('#largeFilename').textContent=m?.filename||'';
    setVideo($('#largeVideo'),m,play);
  }
  updateCategoryPanels();updateNavigation();
}
function updateNavigation() {
  const list=visible(),index=list.findIndex(m=>m.id===activeId);
  const position=index>=0?`${index+1} / ${list.length}`:'—';
  $('#previewPosition').textContent=position;$('#largePosition').textContent=position;
  ['#prevAsset','#largePrev'].forEach(s=>$(s).disabled=!list.length||index===0);
  ['#nextAsset','#largeNext'].forEach(s=>$(s).disabled=!list.length||index===list.length-1);
}
function updateCategoryPanels() {
  const m=current();
  const focused=document.activeElement?.matches('[data-cat]')?{parent:document.activeElement.closest('[id]').id,cat:document.activeElement.dataset.cat}:null;
  ['#categoryOptions','#largeCategories'].forEach(container=>{
    $(container).innerHTML=m?CATS.map(cat=>`<label class="category-option"><input type="checkbox" data-cat="${cat}" value="${cat}" ${m.cats.includes(cat)?'checked':''}>${cat}</label>`).join(''):'';
    $(container).querySelectorAll('input').forEach(input=>input.onchange=()=>{
      snapshot();
      m.cats=input.checked?[...new Set([...m.cats,input.value])]:m.cats.filter(cat=>cat!==input.value);
      m.manual=true;save();renderLibrary();updateCategoryPanels();updateNavigation();
    });
  });
  $('#categorySaved').textContent=m?.manual?'已自动保存，可多选':'勾选即保存，可多选';
  const moved=m&&folder!=='all'&&!scoped().some(item=>item.id===m.id);
  $('#movedHint').classList.toggle('hidden',!moved);
  $('#movedHint').textContent=moved?`已移出「${folderName()}」，可继续修改或切换下一条。`:'';
  if(focused)document.getElementById(focused.parent)?.querySelector(`input[data-cat="${focused.cat}"]`)?.focus({preventScroll:true});
}
function navigate(delta) {
  const list=visible();if(!list.length)return;
  const index=list.findIndex(m=>m.id===activeId),next=index<0?0:index+delta;
  if(next<0||next>=list.length)return;
  const video=$('#lightbox').open?$('#largeVideo'):$('#preview');const playing=!video.paused;
  activeId=list[next].id;focusCards();renderViewer(playing);
  // Scroll just the library viewport, keeping the app header and preview in place.
  const card=$(`#assetGrid [data-id="${activeId}"]`),scroller=$('#assetScroll');
  if(card) {
    const a=card.getBoundingClientRect(),b=scroller.getBoundingClientRect();
    if(a.top<b.top)scroller.scrollTop-=b.top-a.top+12;
    else if(a.bottom>b.bottom)scroller.scrollTop+=a.bottom-b.bottom+12;
  }
}
function openLightbox() {
  const m=current();if(!m)return;$('#preview').pause();
  $('#largeTitle').textContent=m.title;$('#largeFilename').textContent=m.filename;
  $('#lightbox').showModal();setVideo($('#largeVideo'),m,true);updateCategoryPanels();updateNavigation();
}
function modal(title,body,actions) {
  $('#dialog').innerHTML=`<div class="modal-head"><h2 id="dialogTitle">${title}</h2><span class="spacer"></span><button id="closeDialog" class="btn ghost iconbtn" aria-label="关闭弹窗">${icon('close')}</button></div><div class="modal-body">${body}</div><div class="modal-footer">${actions}</div>`;
  if(!$('#dialog').open)$('#dialog').showModal();
  $('#closeDialog').onclick=()=>$('#dialog').close();
  $('#dialog').querySelectorAll('[data-close]').forEach(button=>button.onclick=()=>$('#dialog').close());
}
function openBatchCategories() {
  const ids=[...selected];if(!ids.length)return;
  modal(`修改 ${ids.length} 段素材的所属文件夹`,`<p>设置选中素材的用途，可同时归入多个文件夹。</p><div class="category-options">${CATS.map(cat=>`<label class="category-option"><input type="checkbox" name="batchcat" value="${cat}" ${ids.every(id=>materials.find(m=>m.id===id)?.cats.includes(cat))?'checked':''}>${cat}</label>`).join('')}</div><p class="muted">保存后替换这些素材的原有分类。未选择用途时归入「未分类」。</p>`,`<button class="btn" data-close>取消</button><button id="applyBatchCats" class="btn primary">保存分类</button>`);
  $('#applyBatchCats').onclick=()=>{
    const cats=[...document.querySelectorAll('[name=batchcat]:checked')].map(input=>input.value);snapshot();
    materials.filter(m=>ids.includes(m.id)).forEach(m=>{m.cats=[...cats];m.manual=true;});
    selected.clear();multi=false;save();$('#dialog').close();renderLibrary();updateCategoryPanels();updateNavigation();toast(`已修改 ${ids.length} 段素材的所属文件夹。`);
  };
}
function editDetails() {
  const m=current();if(!m)return;
  modal('有效片段与画面说明',`<p>${esc(m.title)} · 预览片段 ${m.duration.toFixed(1)} 秒</p><div class="range-fields"><label>开始 / 秒<input id="rangeIn" type="number" min="0" max="${m.duration}" step="0.1" value="${m.start.toFixed(1)}"></label><label>结束 / 秒<input id="rangeOut" type="number" min="0" max="${m.duration}" step="0.1" value="${m.end.toFixed(1)}"></label></div><label class="detail-label" for="description">画面说明</label><textarea id="description">${esc(m.description)}</textarea><div id="rangeError" class="field-error" role="alert"></div>`,`<button class="btn" data-close>取消</button><button id="saveDetails" class="btn primary">保存修改</button>`);
  $('#saveDetails').onclick=()=>{
    const start=+$('#rangeIn').value,end=+$('#rangeOut').value,description=$('#description').value.trim();
    if(!$('#rangeIn').value||!$('#rangeOut').value||!Number.isFinite(start)||!Number.isFinite(end)||start<0||end>m.duration||end<=start) {$('#rangeError').textContent=`片段须在 0–${m.duration.toFixed(1)} 秒之间，结束晚于开始。`;return;}
    if(!description) {$('#rangeError').textContent='请填写画面说明。';return;}
    snapshot();Object.assign(m,{start,end,description,manual:true});save();$('#dialog').close();renderLibrary();updateCategoryPanels();toast('片段与说明已保存。');
  };
}
function addSample() {
  if(materials.some(m=>m.id===13))return toast('补入的演示素材已经在「氛围结尾」中。');
  snapshot();materials.push({...cleanMaterial(fresh()[7]),id:13,title:'补拍：客厅氛围镜头',filename:'2026_11_13_10_32_IMG_0921.MP4',manual:false});
  folder='氛围结尾';query='';$('#search').value='';activeId=13;selected.clear();multi=false;
  save();renderLibrary();renderViewer();toast('已补入并归类，可以直接浏览或修改分类。');
}
function enterScript() {
  if(!materials.length)return toast('先导入素材后，再进入脚本。');
  $('#preview').pause();$('#largeVideo').pause();if($('#lightbox').open)$('#lightbox').close();
  stage='script';$('#inspector').classList.remove('open');render();
}
function renderScript() {
  $('#scriptPage').innerHTML=`<div class="script-intro"><div><h1>脚本与配镜</h1><p>${materials.length} 段素材已带入，使用当前文件夹归类和人工修改。</p></div><span class="spacer"></span><button id="backToMaterials" class="btn">返回素材</button></div><div class="script-layout"><section class="script-card"><label class="form-field"><span>投放平台</span><select id="platform"><option>抖音</option><option>小红书</option><option>淘宝信息流</option><option>详情页</option></select></label><label class="form-field"><span>脚本数量</span><input id="scriptCount" type="number" min="1" max="30" value="3"></label><label class="form-field"><span>本次想重点表达什么</span><textarea id="scriptIntent" placeholder="例如：日常坐卧体验，重点展示人物使用镜头。"></textarea></label><button id="mockScript" class="btn primary">预览脚本交接</button><p class="demo-note">原型仅展示交接内容，不会生成实际脚本或成片。</p></section><aside class="script-card"><h2>本次素材 ${materials.length} 段</h2><div style="margin-top:12px">${[...CATS,'未分类'].map(cat=>`<div class="category-summary"><span>${cat}</span><span>${materials.filter(m=>cat==='未分类'?!m.cats.length:m.cats.includes(cat)).length} 段</span></div>`).join('')}</div><p class="demo-note">同一素材可属于多个文件夹，实际只计算一份。</p></aside></div>`;
  $('#backToMaterials').onclick=()=>{stage='materials';render();};
  $('#mockScript').onclick=()=>{
    const n=+$('#scriptCount').value;if(!Number.isInteger(n)||n<1||n>30)return toast('演示脚本数量请输入 1–30 的整数。');
    modal('脚本环节将收到这些输入',`<div class="gate-row">投放平台<span>${esc($('#platform').value)}</span></div><div class="gate-row">脚本数量<span>${n} 条</span></div><div class="gate-row">素材总数<span>${materials.length} 段</span></div><p style="margin-top:18px">${esc($('#scriptIntent').value.trim()||'未填写额外表达要求。')}</p><p class="muted">当前分类、有效片段和画面说明一同带入。</p>`,`<button class="btn primary" data-close>知道了</button>`);
  };
}
function render() {
  if(activeId!==null&&!current())activeId=materials[0]?.id??null;
  renderSteps();$('#workarea').classList.toggle('hidden',stage!=='materials');$('#scriptPage').classList.toggle('hidden',stage!=='script');
  if(stage==='materials') {renderLibrary();renderViewer();}else renderScript();
}
$('#appmark').innerHTML=icon('clip');$('#searchIcon').innerHTML=icon('search');
$('#gridView').innerHTML=icon('grid');$('#listView').innerHTML=icon('list');
$('#expandPreview').innerHTML=icon('expand');$('#closeInspector').innerHTML=icon('close');$('#closeLarge').innerHTML=icon('close');
$('#prevAsset').innerHTML=icon('back');$('#nextAsset').innerHTML=icon('next');
$('#prevAsset').onclick=()=>navigate(-1);$('#nextAsset').onclick=()=>navigate(1);
$('#largePrev').onclick=()=>navigate(-1);$('#largeNext').onclick=()=>navigate(1);
$('#expandPreview').onclick=openLightbox;$('#closeLarge').onclick=()=>{$('#largeVideo').pause();$('#lightbox').close();};
$('#lightbox').oncancel=()=>$('#largeVideo').pause();
$('#lightbox').onclose=()=>$('#largeVideo').pause();
$('#closeInspector').onclick=()=>{$('#preview').pause();$('#inspector').classList.remove('open');};
$('#editDetails').onclick=editDetails;
$('#search').oninput=event=>{
  query=event.target.value;selected.clear();const items=visible();
  if(!items.some(m=>m.id===activeId))activeId=items[0]?.id??null;
  renderLibrary();renderViewer();
};
$('#gridView').onclick=()=>{view='grid';save();renderLibrary();};$('#listView').onclick=()=>{view='list';save();renderLibrary();};
$('#tileSize').onchange=event=>{tileSize=event.target.value;save();renderGrid();};
$('#multiToggle').onclick=()=>{multi=!multi;selected.clear();renderGrid();};
$('#exitMulti').onclick=()=>{multi=false;selected.clear();renderGrid();};
$('#selectAll').onchange=event=>{visible().forEach(m=>event.target.checked?selected.add(m.id):selected.delete(m.id));updateSelection();};
$('#batchCategory').onclick=openBatchCategories;
$('#undo').onclick=()=>{
  if(!undoState)return;materials=JSON.parse(undoState);undoState=null;
  if(activeId!==null&&!current())activeId=visible()[0]?.id??null;
  selected.clear();save();renderLibrary();renderViewer();toast('已撤销上次修改。');
};
$('#playRange').onclick=()=>{
  const m=current();if(!m)return;const video=$('#preview');
  video.dataset.rangeEnd=String(m.end);video.currentTime=m.start;
  video.play().catch(()=>toast('点击播放器的播放按钮即可预览。'));
};
$('#preview').ontimeupdate=()=>{
  const video=$('#preview');if(video.dataset.rangeEnd&&video.currentTime>=+video.dataset.rangeEnd){video.pause();delete video.dataset.rangeEnd;}
};
$('#nextStep').onclick=()=>{if(stage==='materials')enterScript();else {stage='materials';render();}};
$('#reset').onclick=()=>{
  modal('重置演示状态？','<p>恢复最初的 12 段演示素材与分类，清除本原型中保存的修改。</p>','<button class="btn" data-close>取消</button><button id="doReset" class="btn primary">重置演示</button>');
  $('#doReset').onclick=()=>{
    materials=fresh().map(cleanMaterial);stage='materials';folder='all';query='';$('#search').value='';view='grid';tileSize='medium';activeId=1;selected.clear();multi=false;undoState=null;
    $('#dialog').close();$('#inspector').classList.remove('open');save();render();toast('已恢复初始演示。');
  };
};
window.addEventListener('keydown',event=>{
  if(stage!=='materials'||$('#dialog').open||event.ctrlKey||event.metaKey||event.altKey||event.target.closest('input,textarea,select,[contenteditable=true]'))return;
  if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();navigate(event.key==='ArrowLeft'?-1:1);}
  else if(event.code==='Space'&&!event.target.closest('button,[role=button]')) {
    event.preventDefault();const video=$('#lightbox').open?$('#largeVideo'):$('#preview');
    if(current())video.paused?video.play().catch(()=>{}):video.pause();
  }
});
matchMedia('(max-width:1080px)').addEventListener('change',()=>$('#inspector').classList.remove('open'));
save();render();
