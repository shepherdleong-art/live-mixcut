import fs from 'node:fs'
import sharp from 'sharp'
import {execFileSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
const dir='outputs/multi30/'
const samples=JSON.parse(fs.readFileSync(dir+'sample.json'))
async function row(id,start,end,w,h,n){
 const stride=w*h*3
 const data=execFileSync('ffmpeg',['-v','error','-threads','2','-ss',String(start),'-i',dir+'video/'+id+'.mp4','-an','-vf','fps='+n+'/'+(end-start).toFixed(6)+',scale='+w+':'+h,'-frames:v',String(n),'-pix_fmt','rgb24','-f','rawvideo','-'],{windowsHide:true,maxBuffer:20000000})
 const frames=[]
 for(let i=0;i<Math.min(n,Math.floor(data.length/stride));i++)frames.push({input:data.subarray(i*stride,(i+1)*stride),raw:{width:w,height:h,channels:3},left:i*w,top:23})
 frames.push({input:Buffer.from('<svg width="1000" height="23"><text x="2" y="19" font-family="Arial" font-size="20" fill="white">'+id+' | '+start.toFixed(2)+' - '+end.toFixed(2)+'s</text></svg>'),top:0,left:0})
 return sharp({create:{width:w*n,height:h+23,channels:3,background:'#142937'}}).composite(frames).jpeg({quality:90}).toBuffer()
}
for(let j=0;j<6;j++){
 const parts=[]
 for(const f of samples.slice(j*5,j*5+5)){
 const id=f.slice(0,5)
 let item
 while(!item){try{item=JSON.parse(fs.readFileSync(dir+'prep.json')).find(x=>x.id===id)}catch{}if(!item)await delay(3000)}
 const t=item.us/1e6
 parts.push({input:await row(id,0,t,108,192,12),left:0,top:parts.length*215})
 if(t>30){
 const k=Math.ceil(t/14),strips=[]
 for(let s=0;s<k;s++)strips.push({input:await row(id,t*s/k,t*(s+1)/k,90,160,12),left:0,top:s*183})
 await sharp({create:{width:1080,height:k*183,channels:3,background:'black'}}).composite(strips).jpeg({quality:89}).toFile(dir+id+'-extra.jpg')
 }
 }
 await sharp({create:{width:1296,height:1075,channels:3,background:'black'}}).composite(parts).jpeg({quality:90}).toFile(dir+'reference'+(j+1)+'.jpg')
 console.log('reference',j+1)
}

