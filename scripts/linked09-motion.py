"""P07 read-only audit. Run from repository root with OpenCV and NumPy."""
from pathlib import Path
import subprocess
import cv2
import numpy as np

query = """import {samplePath,sampleById} from './experiments/offline-benchmark/lib/samples.mjs';
console.log(samplePath(sampleById('P07')))"""
source = subprocess.check_output(["node", "--input-type=module", "-e", query]).decode().strip()
raw = subprocess.check_output(["ffmpeg", "-v", "error", "-i", source, "-an", "-vf", "scale=360:640",
                               "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "-"])
frames = np.frombuffer(raw, np.uint8).reshape(384, 640, 360)
shifts = []
for before, after in zip(frames, frames[1:]):
    points = cv2.goodFeaturesToTrack(before, 250, 0.001, 4)
    tracked, status, error = cv2.calcOpticalFlowPyrLK(before, after, points, None)
    valid = (status.ravel() == 1) & (error.ravel() < 15)
    if valid.sum() < 10:
        raise RuntimeError(f"Insufficient tracked features at frame {len(shifts)}")
    shifts.append(np.median((tracked - points)[valid, 0], axis=0))
for start, stop in [(0, 34), (34, 93), (93, 334), (334, 353), (353, 383)]:
    region = np.array(shifts[start:stop])
    print(start, stop, "net xy", region.sum(axis=0).round(2),
          "path", round(float(np.linalg.norm(region, axis=1).sum()), 2))
print("horizontal displacement per 0.2 s")
print([round(float(np.sum(np.array(shifts[index:index+10])[:, 0])), 1)
       for index in range(0, len(shifts), 10)])
output = Path("outputs/linked09-motion")
output.mkdir(parents=True, exist_ok=True)
tiles = []
for index in [0, 34, 60, 93, 200, 334, 353, 383]:
    tile = cv2.resize(frames[index], (180, frames[index].shape[0] // 2))
    cv2.putText(tile, f"{index / 50:.2f}s", (5, 22), cv2.FONT_HERSHEY_SIMPLEX, .6, 255, 2)
    tiles.append(tile)
cv2.imwrite(str(output / "cuts.jpg"), np.vstack([np.hstack(tiles[:4]), np.hstack(tiles[4:])]))
