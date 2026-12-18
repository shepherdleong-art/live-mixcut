import sharp from 'sharp'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
const root=path.resolve('outputs/vg30')
const read=p=>JSON.parse(fs.readFileSync(root+'/'+p,'utf8'))
const file=id=>root+'/video/'+id+'.mp4'
async function pool(items,fn){
 let idx=0
 await Promise.all(Array.from({length:3},async()=>{while(idx<items.length)await fn(items[idx++])}))
}
async function grid(group,num,output=root,source=root){
 const meta=JSON.parse(fs.readFileSync(source+'/prep.json','utf8'))
 const parts=[],w=216,h=384,H=h+38,W=3*w+12
 await pool(group,async id=>{
 const i=group.indexOf(id),left=i%2*W,top=Math.floor(i/2)*H
 const duration=meta.find(r=>r.id===id).us/1e6
 const {stdout}=await promisify(execFile)('ffmpeg',['-v','error','-threads','2','-i',source+'/video/'+id+'.mp4','-an','-vf','fps=3/'+duration.toFixed(6)+':round=near,scale='+w+':'+h,'-frames:v','3','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer',maxBuffer:2e6,windowsHide:true})
 if(stdout.length!==w*h*9)throw Error('frame mismatch '+id)
 for(let j=0;j<3;j++)parts.push({input:stdout.subarray(j*w*h*3,(j+1)*w*h*3),raw:{width:w,height:h,channels:3},left:left+j*w,top:top+38})
 parts.push({input:Buffer.from('<svg width="640" height="38"><text x="10" y="29" font-family="Arial" font-size="29" fill="white">'+id+'</text></svg>'),left,top})
 })
 const jpeg=await sharp({create:{width:W*2,height:5*H,channels:3,background:'#172537'}}).composite(parts).jpeg({quality:90}).toBuffer()
 fs.writeFileSync(output+'/grid'+num+'.jpg',jpeg)
 return jpeg
}
export {grid,pool,file}
