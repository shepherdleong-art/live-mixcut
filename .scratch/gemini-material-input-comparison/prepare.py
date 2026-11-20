import concurrent.futures
import hashlib
import json
import math
import pathlib
import subprocess
from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / 'outputs/verification/gemini-material-input-comparison'
FFMPEG = ROOT / 'node_modules/ffmpeg-static/ffmpeg.exe'
FFPROBE = ROOT / 'node_modules/@ffprobe-installer/win32-x64/ffprobe.exe'
SELECTED = [
    ('S01', 'dff9d91d-9a19-44cb-b9d4-20584483491d', 'PS289 M31 / 当前子批次 M4：尾部抬机回摆'),
    ('S02', '2662a0ca-8c71-4a27-a631-8307650d09e3', 'PS289 M13 / 当前子批次 M2：人工裁短尾部'),
    ('S03', '35f62c83-8afa-4b6d-8f7f-d5f5fa4687f3', 'TDY236 M8：前段门框与构图建立'),
    ('S04', '17abeea3-e1e1-401b-be1d-25399e23fb04', 'TDY236 M1：连续正式运镜对照'),
    ('S05', '5953d403-4bca-4f57-acdd-21799f5bb894', 'PS866 VO14：价格悬念口播'),
    ('S06', 'ac650e99-cd18-4bf8-b11f-2f409ea114f0', 'PS866 VO1：踩坑痛点口播'),
    ('S07', '119c28f7-95c3-4c23-9514-11d78c4832f2', 'PS866 VO16：省钱承诺，促销边界样本'),
]

def run(args):
    done = subprocess.run([str(a) for a in args], capture_output=True, encoding='utf-8', errors='replace',
                          creationflags=subprocess.CREATE_NO_WINDOW, timeout=180)
    if done.returncode:
        raise RuntimeError(done.stderr[-2500:])
    return done.stdout

def probe(file):
    return json.loads(run([FFPROBE, '-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]))

def sheet(files, times, destination, caption):
    w, h, cols = 256, 192, 5
    canvas = Image.new('RGB', (cols*w, 44+math.ceil(len(files)/cols)*(h+24)), '#10151c')
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.truetype('C:/Windows/Fonts/arial.ttf', 16)
    draw.text((10, 10), caption, font=font, fill='white')
    for idx, (file, t) in enumerate(zip(files, times)):
        img = Image.open(file).convert('RGB'); img.thumbnail((w-4, h))
        x, y = (idx%cols)*w, 44+(idx//cols)*(h+24)
        canvas.paste(img, (x+(w-img.width)//2, y+(h-img.height)//2))
        draw.text((x+8, y+h+2), f'{idx+1:02d} | {t:.3f}s', font=font, fill='white')
    canvas.save(destination, quality=90)

def prepare(spec, inventory):
    sid, aid, label = spec
    item = next(i for i in inventory if i['assetId'] == aid)
    directory = OUT / sid; directory.mkdir(exist_ok=True)
    source = pathlib.Path(item['path'])
    assert source.is_file()
    original = probe(source)
    duration = float(original['format']['duration'])
    step = max(.25, math.ceil(duration/50/.05)*.05)
    frame_dir = directory/'frames'; frame_dir.mkdir(exist_ok=True)
    if not list(frame_dir.glob('f*.jpg')):
        run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-i', source, '-an', '-vf',
             f'fps=1/{step:.6f}:start_time=0:round=up:eof_action=pass,scale=960:960:force_original_aspect_ratio=decrease',
             '-frames:v', '51', '-q:v', '4', '-y', frame_dir/'f%04d.jpg'])
    frames = [f for n,f in enumerate(sorted(frame_dir.glob('f*.jpg'))) if n == 0 or n*step < duration][:50]
    video = directory/'full-video.mp4'
    if not video.exists():
        run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-i', source, '-map', '0:v:0', '-map', '0:a:0?',
             '-vf', 'scale=960:960:force_original_aspect_ratio=decrease:force_divisible_by=2',
             '-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough',
             '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-y', video])
    vp = probe(video)
    assert abs(float(vp['format']['duration'])-duration) < .12
    assert video.stat().st_size < 14_000_000
    audio = directory/'original-audio.wav'
    run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-i', video, '-map', '0:a:0',
         '-vn', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'pcm_s16le', '-y', audio])
    ap = probe(audio)
    sheet(frames, [n*step for n in range(len(frames))], directory/'overview.jpg', f'{sid} | baseline frames | {duration:.3f}s | step {step:.3f}s')
    result = {**item, 'sampleId': sid, 'label': label, 'durationSec': duration, 'stepSec': round(step,6),
        'frames': [{'path':str(f.relative_to(OUT)), 'timeSec':round(n*step,6), 'sha256':hashlib.sha256(f.read_bytes()).hexdigest()}
                   for n,f in enumerate(frames)],
        'video': {'path':str(video.relative_to(OUT)), 'sha256':hashlib.sha256(video.read_bytes()).hexdigest(),
                  'bytes':video.stat().st_size, 'durationSec':float(vp['format']['duration']),
                  'streams':[{k:s.get(k) for k in ['codec_type','codec_name','width','height','r_frame_rate','duration']} for s in vp['streams']]},
        'audio': {'path':str(audio.relative_to(OUT)), 'sha256':hashlib.sha256(audio.read_bytes()).hexdigest(),
                  'bytes':audio.stat().st_size, 'durationSec':float(ap['format']['duration']),
                  'provenance':'PCM decoded from the full-duration video proxy, identical audio content to video arm; silence padded for any positive audio stream start offset'},
        'sourceStreams': [{k:s.get(k) for k in ['codec_type','codec_name','r_frame_rate','avg_frame_rate','time_base','start_time','duration','nb_frames']} for s in original['streams']],
        'sourceStat': {'size':source.stat().st_size, 'mtimeNs':source.stat().st_mtime_ns},
        'productionDefaultRange': [1, round(duration-1,6)]}
    (directory/'sample.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({'prepared':sid,'label':label,'frames':len(frames),'videoBytes':video.stat().st_size},ensure_ascii=False),flush=True)
    return result

if __name__ == '__main__':
    inventory = json.loads((OUT/'inventory.json').read_text(encoding='utf-8'))
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda s: prepare(s,inventory), SELECTED))
    (OUT/'samples.json').write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding='utf-8')
