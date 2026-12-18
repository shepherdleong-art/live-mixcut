const fs=require('node:fs'),path=require('node:path')
const dest=path.resolve('outputs/selling-point-summary-c')
const sample=JSON.parse(fs.readFileSync('outputs/mixcut-ui-prototype/data.json','utf8'))
const imgs=Object.fromEntries(Object.entries(sample.images).filter(([key])=>/^\d+$/.test(key)))
const detail='data:image/jpeg;base64,'+fs.readFileSync('outputs/2026-12-17-compare9/detailXQ15A.jpg').toString('base64')
const demo={img:imgs,code:sample.codes,detail}
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8')
fs.mkdirSync(dest,{recursive:true})
const html=read('index.tpl').replace('__STYLE__',()=>read('style.css')).replace('__DATA__',()=>JSON.stringify(demo)).replace('__APP__',()=>read('app.js'))
fs.writeFileSync(path.join(dest,'方案C-准备素材与卖点库.html'),html)

