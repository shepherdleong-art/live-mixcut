const fs=require('node:fs'),path=require('node:path')
const dest=path.resolve('outputs/selling-point-summary-c')
const sample=JSON.parse(fs.readFileSync('outputs/mixcut-ui-prototype/data.json','utf8'))
const imgs=Object.fromEntries(Object.entries(sample.images).filter(([key])=>/^\d+$/.test(key)))
const detail='data:image/jpeg;base64,'+fs.readFileSync('outputs/2026-12-17-compare9/detailXQ15A.jpg').toString('base64')
const demo={img:imgs,code:sample.codes,detail}
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8')
fs.mkdirSync(dest,{recursive:true})
const journey=process.argv.includes('--journey')
const audience=journey||process.argv.includes('--audience')
if(journey)demo.sample=sample.movies[2]
const html=read('index.tpl').replace('__STYLE__',()=>read('style.css')+(audience?read('audience.css')+read('review.css'):'')+(journey?read('journey.css'):'')).replace('__DATA__',()=>JSON.stringify(demo)).replace('__APP__',()=>read('app.js')+(audience?'\n'+read('review.js')+'\n'+read('audience.js'):'')+(journey?'\n'+read('journey.js'):''))
fs.writeFileSync(path.join(dest,journey?'方案C-全流程演示.html':audience?'方案C-消费人群与痛点选题.html':'方案C-准备素材与卖点库.html'),html)

