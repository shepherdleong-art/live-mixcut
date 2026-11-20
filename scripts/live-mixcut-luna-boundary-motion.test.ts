import assert from 'node:assert/strict';
import { estimateLunaMotionGray } from '../lib/media-core/luna-boundary/motion.ts';

const width = 270;
const height = 480;

function pattern(sourceX: number, y: number): number {
  const cellX = Math.floor(sourceX / 14);
  const cellY = Math.floor(y / 14);
  const hash = Math.abs(((cellX * 374_761_393) ^ (cellY * 668_265_263)) >>> 0);
  const detail = 30 * Math.sin(sourceX / 5.7) * Math.cos(y / 7.3);
  return Math.max(0, Math.min(255, 25 + (hash % 205) + Math.round(detail)));
}

function texturedPlane(shiftX: number): Buffer {
  const pixels = Buffer.alloc(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      pixels[y * width + x] = pattern(x - shiftX, y);
    }
  }
  return pixels;
}

function transformedPlane(rotationDeg: number, scale: number): Buffer {
  const pixels = Buffer.alloc(width * height);
  const radians = rotationDeg * Math.PI / 180;
  const centerX = width / 2;
  const centerY = height / 2;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = x - centerX;
      const dy = y - centerY;
      const sourceX = (Math.cos(radians) * dx + Math.sin(radians) * dy) / scale + centerX;
      const sourceY = (-Math.sin(radians) * dx + Math.cos(radians) * dy) / scale + centerY;
      pixels[y * width + x] = pattern(sourceX, sourceY);
    }
  }
  return pixels;
}

const translated = estimateLunaMotionGray(texturedPlane(0), texturedPlane(8), width, height);
assert.equal(translated.reliable, true, 'a textured translational move must be measurable');
assert(translated.trackedPoints >= 25);
assert(translated.inlierRatio !== null && translated.inlierRatio >= 0.55);
assert(translated.dxPercentWidth !== null && Math.abs(translated.dxPercentWidth - (8 / width) * 100) < 0.9,
  `expected roughly +2.96% width translation, got ${translated.dxPercentWidth}`);
assert(translated.dyPercentHeight !== null && Math.abs(translated.dyPercentHeight) < 1);
assert(translated.rotationDeg !== null && Math.abs(translated.rotationDeg) < 1);
assert(translated.scalePercent !== null && Math.abs(translated.scalePercent) < 2);
assert.equal(translated.missingReason, null);

const rotated = estimateLunaMotionGray(texturedPlane(0), transformedPlane(2, 1.05), width, height);
assert.equal(rotated.reliable, true, 'a textured rotation/zoom must be measurable');
assert(rotated.rotationDeg !== null && Math.abs(rotated.rotationDeg - 2) < 1.2,
  `expected about 2 degrees rotation, got ${rotated.rotationDeg}`);
assert(rotated.scalePercent !== null && Math.abs(rotated.scalePercent - 5) < 2,
  `expected about 5% scale, got ${rotated.scalePercent}`);

const blank = estimateLunaMotionGray(Buffer.alloc(width * height, 127),
  Buffer.alloc(width * height, 127), width, height);
assert.equal(blank.reliable, false, 'a featureless frame cannot produce reliable motion');
assert.equal(blank.dxPercentWidth, null, 'missing motion must not be filled with fake zeros');
assert.equal(blank.dyPercentHeight, null);
assert.equal(blank.rotationDeg, null);
assert.equal(blank.scalePercent, null);
assert.match(blank.missingReason ?? '', /特征|角点/);

console.log('luna boundary motion: tracked affine translation and explicit missing evidence passed');
