import concurrent.futures
import hashlib
import json
import math
import pathlib
import subprocess
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from probe import ROOT, PREV, OUT

FFMPEG=ROOT/'node_modules/ffmpeg-static/ffmpeg.exe'

def motion(prev,gray):
    points=cv2.goodFeaturesToTrack(prev,maxCorners=400,qualityLevel=.02,minDistance=8)
    if points is None or len(points)<12:return {'reliable':False}
    tracked,status,_=cv2.calcOpticalFlowPyrLK(prev,gray,points,None,winSize=(21,21),maxLevel=3)
    if tracked is None:return {'reliable':False}
    src=points[status.ravel()==1].reshape(-1,2);dst=tracked[status.ravel()==1].reshape(-1,2)
    if len(src)<12:return {'reliable':False}
    matrix,inliers=cv2.estimateAffinePartial2D(src,dst,method=cv2.RANSAC,ransacReprojThreshold=2.5)
    if matrix is None:return {'reliable':False}
    fit=src@matrix[:,:2].T+matrix[:,2]
    ratio=float(inliers.mean());h,w=gray.shape
    # Translation reported at image center, rather than affine translation at the top-left origin.
    center=np.array([w/2,h/2]);shift=matrix[:,:2]@center+matrix[:,2]-center
    return {'reliable':ratio>=.55 and len(src)>=25,'trackedPoints':len(src),'inlierRatio':round(ratio,3),
            'dxPercentWidth':round(float(shift[0])/w*100,3),'dyPercentHeight':round(float(shift[1])/h*100,3),
            'rotationDeg':round(math.degrees(math.atan2(matrix[1,0],matrix[0,0])),3),
            'scalePercent':round((float(np.hypot(matrix[0,0],matrix[1,0]))-1)*100,3),
            'medianResidualPx':round(float(np.median(np.linalg.norm(fit-dst,axis=1))),3)}

def prepare(sample):
    sid=sample['sampleId'];directory=OUT/sid;directory.mkdir(exist_ok=True)
    frames_dir=directory/'dense';frames_dir.mkdir(exist_ok=True)
    video_duration=next(float(s['duration']) for s in sample['sourceStreams'] if s['codec_type']=='video')
    # Decode original source at 10 fps. A floating output frame schedule is not a native-frame-accurate guarantee.
    if not list(frames_dir.glob('f*.jpg')):
        args=[str(FFMPEG),'-hide_banner','-loglevel','error','-i',sample['path'],'-an','-vf',
              'fps=10:start_time=0:round=up:eof_action=pass,scale=960:960:force_original_aspect_ratio=decrease',
              '-q:v','4','-y',str(frames_dir/'f%04d.jpg')]
        r=subprocess.run(args,capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW,timeout=180)
        if r.returncode:raise RuntimeError('Frame extraction failed: '+r.stderr.decode(errors='replace')[-500:])
    dense=[];prev=None
    for i,p in enumerate(sorted(frames_dir.glob('f*.jpg'))):
        t=round(i*.1,6)
        if t>=video_duration:break
        frame=cv2.imdecode(np.frombuffer(p.read_bytes(),dtype=np.uint8),cv2.IMREAD_COLOR)
        gray=cv2.cvtColor(cv2.resize(frame,(270,480)),cv2.COLOR_BGR2GRAY)
        metrics=motion(prev,gray) if prev is not None else None
        dense.append({'frameId':f'{sid}-D{i:03d}','timeSec':t,'file':str(p.resolve()),'sha256':hashlib.sha256(p.read_bytes()).hexdigest(),
                      'motionFromPrevious':metrics,'sharpness':round(float(cv2.Laplacian(gray,cv2.CV_64F).var()),2)})
        prev=gray
    coarse=[{'frameId':f'{sid}-C{i:03d}','timeSec':f['timeSec'],'file':str((PREV/f['path']).resolve()),'sha256':f['sha256']} for i,f in enumerate(sample['frames'])]
    speech=sample.get('speech') or {}
    result={'sampleId':sid,'sourcePath':sample['path'],'sourceStat':sample['sourceStat'],
            'label':sample['label'],'sourceFileDurationSec':sample['durationSec'],'videoDurationSec':video_duration,
            'coarseFrames':coarse,'denseFrames':dense,
            'speechReference':{'status':speech.get('status'),'text':speech.get('text',''),
                               'words':[{'text':w['text'],'startSec':w['startUs']/1e6,'endSec':w['endUs']/1e6} for w in speech.get('words',[])]}}
    (directory/'media.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({'prepared':sid,'coarse':len(coarse),'dense':len(dense),'videoDurationSec':video_duration}),flush=True)
    return result

if __name__=='__main__':
    samples=json.loads((PREV/'samples.json').read_text(encoding='utf-8'))
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        prepared=list(pool.map(prepare,samples))
    (OUT/'samples.json').write_text(json.dumps(prepared,ensure_ascii=False,indent=2),encoding='utf-8')
    reference=PREV/'references.json'
    frozen={'sourceReferencePath':str(reference),'sourceReferenceTextSha256':hashlib.sha256(reference.read_text(encoding='utf-8').encode()).hexdigest(),
            'samples':json.loads(reference.read_text(encoding='utf-8'))['samples']}
    target=OUT/'references.json'
    if not target.exists():target.write_text(json.dumps(frozen,ensure_ascii=False,indent=2),encoding='utf-8')
