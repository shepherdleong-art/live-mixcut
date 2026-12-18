async page=>{
 await page.goto('http://127.0.0.1:18463/')
 await page.setViewportSize({width:1280,height:720})
 page.setDefaultTimeout(3500)
 const err=[]
 page.on('pageerror',e=>err.push(e.message))
 const click=async code=>{await page.locator('[data-do="'+code+'"]').first().click()}
 const expect=async t=>{await page.getByText(t,{exact:false}).first().waitFor({state:'visible'})}
 const shot=async k=>{await page.screenshot({path:'output/playwright/selling-point-c/'+k+'.png'})}
 const check=async()=>{const bad=await page.evaluate(()=>[...document.querySelectorAll('body, .shell,.media,.lib,.work,.prepare,.config')].filter(x=>x.scrollWidth>x.clientWidth+2).map(x=>x.className||'body'));if(bad.length)throw Error('overflow '+bad)}
 await click('demo');await click('scene:empty');await expect('选择示例文件夹')
 await click('video');await click('addV');await click('detail');await click('addD')
 await click('start');await click('pause');await click('queue');await expect('一次只处理一条')
 await click('priority:1191');await expect('下一条')
 await click('close');await click('pause')
 await page.getByText('28 条资料 → 8 个核心卖点').first().waitFor({timeout:5000})
 await click('pause');await check();await shot('working')
 await click('finish');await click('points:0');await check()
 await click('shot:0:1178');await expect('手从床头置物槽拿走绘本')
 await click('points:0');await click('filter:4');await expect('孩子上下床');await click('expand:7');await expect('建议补拍')
 await click('filter:0');await click('expand:3')
 await page.locator('[data-check="3:0"]').uncheck()
 if(!await page.locator('[data-check="3:-1"]').evaluate(x=>x.indeterminate))throw Error('mixed')
 await click('page:1');await expect('本次选用');await check();await shot('script')
 await click('shot:3:1212');await expect('返回准备脚本');await click('return')
 if(await page.locator('[data-check="3:0"]').isChecked())throw Error('selection lost')
 await click('plus');await click('plan');await expect('计划 4 条');await click('close')
 await click('demo');await click('scene:error');await expect('M100 失败');await click('retry')
 await expect('准备完成')
 await click('demo');await click('scene:generic');await click('start');await click('finish');await expect('通用分析')
 await click('page:1');await expect('尚未导入详情页');await click('page:0');await click('manage');await click('detail');await click('addD')
 await page.setViewportSize({width:1440,height:900});await page.reload()
 await check();await shot('start')
 await click('demo');await click('scene:done');await check();await shot('library')
 await click('page:1');await check();await shot('handoff')
 await click('evidence');await expect('本地示例使用详情页拼图');await click('close')
 await click('reset')
 if(err.length)throw Error(err.join(' / '))
 return 'PASS import, queue, analysis, library, reverse lookup, selection, script, retry, no detail, desktop + laptop'
}
