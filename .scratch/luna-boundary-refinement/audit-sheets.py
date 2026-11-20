import math
import pathlib
from PIL import Image, ImageDraw, ImageFont
from probe import OUT
from run import read

specs=[('S01','tail',6.6,8.4),('S02','tail',6.5,8.5),('S04','tail',6.0,6.8),('S05','head',0,2.8),('S07','head',0,2.0)]
font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',17)
for sid,label,a,b in specs:
    sample=read(OUT/sid/'media.json')
    frames=[f for f in sample['denseFrames'] if a-.001<=f['timeSec']<=b+.001]
    # Do not annotate any proposed or manual cut point on the images.
    cols=7;w,h=185,330
    canvas=Image.new('RGB',(cols*w,math.ceil(len(frames)/cols)*(h+27)+32),'#18221e')
    draw=ImageDraw.Draw(canvas);draw.text((9,6),f'{sid} {label} audit - 10fps',font=font,fill='white')
    for idx,f in enumerate(frames):
        img=Image.open(f['file']).convert('RGB');img.thumbnail((w-3,h))
        x=(idx%cols)*w;y=32+(idx//cols)*(h+27)
        canvas.paste(img,(x+(w-img.width)//2,y+(h-img.height)//2))
        draw.text((x+8,y+h+3),f'{f["timeSec"]:.1f}s',font=font,fill='white')
    path=OUT/sid/f'audit-{label}.jpg';canvas.save(path,quality=91)
    print(str(path))
