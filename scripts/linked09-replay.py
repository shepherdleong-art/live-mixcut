"""Windows local media replay. No HTTP or application database."""
import ctypes
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import numpy as np

root = Path(__file__).resolve().parents[1]
xc = Path("H:/2026/12月实拍混剪测试/XC2A")
js = """import {samplePath,sampleById} from './experiments/offline-benchmark/lib/samples.mjs';
console.log(JSON.stringify(['G07','G09','P07','V01'].map(id=>[id,samplePath(sampleById(id))])))"""
sources = dict(json.loads(subprocess.check_output(["node","--input-type=module","-e",js],cwd=root)))
sources["B0133"] = xc / "B0133.MP4"


def run(file, *args):
    start = time.perf_counter()
    proc = subprocess.Popen(["ffmpeg","-nostdin","-v","error","-i",file,*args],stdout=subprocess.PIPE)
    out = proc.communicate()[0]
    if proc.returncode:
        raise RuntimeError(file)
    times = [ctypes.c_ulonglong() for _ in range(4)]
    if not ctypes.windll.kernel32.GetProcessTimes(ctypes.c_void_p(int(proc._handle)), *map(ctypes.byref,times)):
        raise ctypes.WinError()
    return out, time.perf_counter()-start, sum(x.value for x in times[2:])/1e7


def prepare(key):
    dest = work / (key+".mp4")
    _, wall, cpu = run(sources[key],"-vf","scale='if(gt(iw,ih),1280,720)':-2",
                       "-c:v","libx264","-crf","23","-preset","veryfast","-enc_time_base:v","demux","-fps_mode","passthrough",
                       "-force_key_frames","expr:gte(t,n_forced*0.5)","-pix_fmt","yuv420p",
                       "-c:a","aac","-b:a","128k",dest)
    return dest, wall, cpu


def measure(mode):
    start = time.perf_counter()
    totals = np.zeros(5)
    tasks = {k: pool.submit(prepare,k) for k in sources} if mode=="stream" else {}
    for index,(key,file) in enumerate(sources.items()):
        if tasks:
            ready[key],wall,cpu = tasks[key].result()
            totals += [wall,0,0,0,cpu]
        if mode!="original":
            file = ready[key]
        pixels,frames,fc = run(file,"-vf","scale=96:96","-enc_time_base:v","demux","-fps_mode","passthrough","-pix_fmt","gray","-f","rawvideo","-")
        pcm,audio,ac = run(file,"-vn","-ac","1","-ar","16000","-f","s16le","-")
        before = time.perf_counter()
        time.sleep(.025)  # fixed local service latency per clip
        totals += [0,frames,audio,time.perf_counter()-before,fc+ac]
        records[mode,key] = (np.frombuffer(pixels,np.uint8).reshape(-1,9216),np.frombuffer(pcm,"<i2"))
        if index==0:
            first = time.perf_counter()-start
    print(mode,"prep frames audio wait ffmpegCPU first batch",np.round([*totals,first,time.perf_counter()-start],3),flush=True)


def compare(key):
    original,wav = records["original",key]
    for mode in ("ready","stream"):
        frames,sound = records[mode,key]
        assert frames.shape==original.shape,(key,frames.shape,original.shape)
        error = np.abs(original.astype(float)-frames).mean(axis=1)
        # Check adjacent frame alternatives over every interior frame.
        losses = [np.abs(original[1:-1].astype(float)-np.roll(frames,i,axis=0)[1:-1]).mean() for i in (-1,0,1)]
        lags = []
        for t in range(4000,min(len(wav),len(sound))-4200,8000):
            x = wav[t:t+4000].astype(float)
            if x.std()>10:
                lags.append(int(np.argmax(np.correlate(sound[t-160:t+4160].astype(float),x,"valid")))-160)
        print(key,mode,len(frames),"MAE +1/0/-1",np.round(losses,3),"peak",round(max(error),3),"audio lag samples",lags,flush=True)
        assert losses[1]==min(losses)
        assert not lags or max(map(abs,lags)) <= 32


with tempfile.TemporaryDirectory(dir=root) as tmp, ThreadPoolExecutor(1) as pool:
    work = Path(tmp)
    records,ready = {},{}
    verification = Path(sys.argv[1]).resolve(strict=True)
    measure("original")
    measure("stream")
    ready["B0133"] = xc/"proxy/B0133_proxy.mp4"
    measure("ready")
    for key in sources:
        compare(key)
    subprocess.run(["node","scripts/linked09-clock.mjs",work,verification,xc],cwd=root,check=True)
