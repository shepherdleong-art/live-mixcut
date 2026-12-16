const {chromium}=require('playwright'),assert=require('assert');
(async()=>{const b=await chromium.launch();try{
let p=await b.newPage(),errors=[];p.setDefaultTimeout(3000);p.on('pageerror',e=>errors.push(e.message));
await p.goto(require('url').pathToFileURL(process.argv[2]||process.cwd()+'/index.html').href);
for(let width of [1440,1150,390,320]){
 await p.setViewportSize({width,height:860})
 for(let id of ['team','mix']){
 await p.click('#'+id);await p.waitForSelector('#'+id+'[aria-pressed=true]');
 for(let month of ['nov','dec']){
 await p.click('#'+month);let result=await p.evaluate(()=>[document.body.scrollWidth,document.querySelectorAll('[data-k]').length,document.querySelector('#stats').innerText,...Array.from(document.querySelectorAll('.tag')).filter(x=>x.scrollWidth>x.clientWidth+1).map(x=>x.textContent)])
 console.log(width,id,month,...result);assert(result[0]<=width&&result[1]>0&&result.length===3)
 }
 await p.fill('input','#16');await p.click('[data-k]');assert((await p.locator('#side a').first().getAttribute('href')).includes(id==='mix'?'/live-mixcut/':'/creative-studio/'));await p.keyboard.press('Escape');await p.fill('input','')
 }
 await p.fill('input','90.2');assert.equal(await p.locator('[data-k]').count(),1);await p.fill('input','')
}assert.deepEqual(errors,[]);console.log('PASS')
}finally{await b.close()}})()
