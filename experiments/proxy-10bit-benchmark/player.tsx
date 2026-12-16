import React from 'react';
import {createRoot} from 'react-dom/client';
import Preview from '../../components/live-mixcut/BatchTimelinePreview';

const playbackRef=React.createRef<any>();
const lutUrl='data:text/plain,'+encodeURIComponent('LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 0.9\n1 0 0.9\n0 1 0.9\n1 1 0.9\n');
const clips=[0,1,0,1].map((id,i)=>({
  clipId:'clip'+i,assetId:String(id),sourceStartUs:0,sourceEndUs:1500000,
  timelineStartUs:i*1500000,timelineEndUs:(i+1)*1500000
}));
const props={
  clips, playbackRef, coverUrl:null, outputPreset:'9x16' as const,
  assetsById:Object.fromEntries([0,1].map(i=>[i,{previewUrl:i+'.mp4',lutId:'warm',lutUrl}])),
  narrationDurationUs:6000000,narrationUrl:'330.wav',narrationGainDb:0,
  bgm:{fileUrl:'550.wav',durationUs:7000000,gainDb:-9,fadeInSec:0,fadeOutSec:0},
  subtitleCues:clips.map(c=>({startUs:c.timelineStartUs,endUs:c.timelineEndUs,text:c.clipId}))
};
let position=0;
function Player(){
  const [sec,set]=React.useState(0);
  position=sec;
  return <Preview {...props} playheadSec={sec} onSeek={set}/>;
}
createRoot(document.querySelector('#root')!).render(<Player/>);
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
Object.assign(window,{start:async()=>{
  await delay(1000);
  const videos=[...document.querySelectorAll('video')];
  const frames:any[]=[];
  const original=CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage=function(this: CanvasRenderingContext2D, source: CanvasImageSource,...args: number[]){
    Reflect.apply(original,this,[source,...args]);
    if(this.canvas.isConnected && source instanceof HTMLCanvasElement){
      frames.push([Date.now(),position,...videos.map(v=>v.currentTime),...[...document.querySelectorAll('audio')].map(a=>a.currentTime)]);
    }
  };
  const start=Date.now();
  playbackRef.current.playFrom(0);
  await delay(8500);
  const end=position;
  const seek=Date.now();
  const slider=document.querySelector('input[aria-label="播放位置"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(slider,'3');
  slider!.dispatchEvent(new Event('input',{bubbles:true}));
  await delay(1400);
  return {frames,summary:{start,end,seek,position,draws:frames.length,
    quality:videos.map(v=>{const q=v.getVideoPlaybackQuality();return [q.totalVideoFrames,q.droppedVideoFrames]}),
    text:document.body.innerText.slice(-240)}};
}});
