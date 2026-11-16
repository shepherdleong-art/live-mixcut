import sharp from 'sharp';

export const LUNA_MOTION_METHOD = 'luna-motion-block-ransac-partial-affine/1';
export const LUNA_MOTION_WIDTH = 270;
export const LUNA_MOTION_HEIGHT = 480;

export interface LunaMotionMeasurement {
  reliable: boolean;
  trackedPoints: number;
  inlierRatio: number | null;
  dxPercentWidth: number | null;
  dyPercentHeight: number | null;
  rotationDeg: number | null;
  scalePercent: number | null;
  medianResidualPx: number | null;
  missingReason: string | null;
}

interface Point { x: number; y: number }
interface GrayLevel {
  width: number;
  height: number;
  pixels: Float32Array;
  ix: Float32Array;
  iy: Float32Array;
}

interface Similarity { a: number; b: number; tx: number; ty: number }

const MAX_CORNERS = 240;
const MIN_POINTS = 12;
const MIN_DISTANCE = 8;
const RANSAC_ITERATIONS = 220;
const RANSAC_THRESHOLD_PX = 2.5;
const BORDER = 12;

function missing(reason: string, trackedPoints = 0): LunaMotionMeasurement {
  return {
    reliable: false,
    trackedPoints,
    inlierRatio: null,
    dxPercentWidth: null,
    dyPercentHeight: null,
    rotationDeg: null,
    scalePercent: null,
    medianResidualPx: null,
    missingReason: reason,
  };
}

function withGradients(pixels: Float32Array, width: number, height: number): GrayLevel {
  const ix = new Float32Array(width * height);
  const iy = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      ix[index] = (pixels[index + 1] - pixels[index - 1]) * 0.5;
      iy[index] = (pixels[index + width] - pixels[index - width]) * 0.5;
    }
  }
  return { width, height, pixels, ix, iy };
}

function detectCorners(level: GrayLevel): Point[] {
  const { width, height, ix, iy } = level;
  const response = new Float32Array(width * height);
  let maximum = 0;
  for (let y = BORDER; y < height - BORDER; y += 1) {
    for (let x = BORDER; x < width - BORDER; x += 1) {
      let a = 0, b = 0, c = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const index = (y + dy) * width + x + dx;
          const gx = ix[index], gy = iy[index];
          a += gx * gx;
          b += gx * gy;
          c += gy * gy;
        }
      }
      const root = Math.sqrt(Math.max(0, (a - c) * (a - c) + 4 * b * b));
      const minimumEigenvalue = (a + c - root) * 0.5;
      response[y * width + x] = minimumEigenvalue;
      if (minimumEigenvalue > maximum) maximum = minimumEigenvalue;
    }
  }
  if (!(maximum > 0)) return [];
  const threshold = maximum * 0.02;
  const candidates: Array<Point & { response: number }> = [];
  for (let y = BORDER; y < height - BORDER; y += 1) {
    for (let x = BORDER; x < width - BORDER; x += 1) {
      const value = response[y * width + x];
      if (value < threshold) continue;
      let localMaximum = true;
      for (let dy = -1; dy <= 1 && localMaximum; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          if (response[(y + dy) * width + x + dx] > value) { localMaximum = false; break; }
        }
      }
      if (localMaximum) candidates.push({ x, y, response: value });
    }
  }
  candidates.sort((left, right) => right.response - left.response
    || left.y - right.y || left.x - right.x);
  const selected: Point[] = [];
  for (const candidate of candidates) {
    if (selected.some(point => (point.x - candidate.x) ** 2 + (point.y - candidate.y) ** 2 < MIN_DISTANCE ** 2)) continue;
    selected.push({ x: candidate.x, y: candidate.y });
    if (selected.length >= MAX_CORNERS) break;
  }
  return selected;
}

function blockMatch(previous: GrayLevel, next: GrayLevel, point: Point): Point | null {
  const patchRadius = 4;
  const searchRadius = 20;
  let best = { dx: 0, dy: 0, score: Number.POSITIVE_INFINITY };
  const scores = new Map<string, number>();
  for (let dy = -searchRadius; dy <= searchRadius; dy += 1) {
    for (let dx = -searchRadius; dx <= searchRadius; dx += 1) {
      const targetX = Math.round(point.x) + dx;
      const targetY = Math.round(point.y) + dy;
      if (targetX - patchRadius < 2 || targetY - patchRadius < 2
        || targetX + patchRadius >= next.width - 2 || targetY + patchRadius >= next.height - 2) continue;
      let total = 0;
      let count = 0;
      for (let py = -patchRadius; py <= patchRadius; py += 2) {
        for (let px = -patchRadius; px <= patchRadius; px += 2) {
          const previousX = Math.round(point.x) + px;
          const previousY = Math.round(point.y) + py;
          total += Math.abs(previous.pixels[previousY * previous.width + previousX]
            - next.pixels[(targetY + py) * next.width + targetX + px]);
          count += 1;
        }
      }
      const score = total / count;
      scores.set(`${dx},${dy}`, score);
      if (score < best.score || (score === best.score
        && dx * dx + dy * dy < best.dx * best.dx + best.dy * best.dy)) {
        best = { dx, dy, score };
      }
    }
  }
  if (!Number.isFinite(best.score)) return null;
  const at = (dx: number, dy: number) => scores.get(`${dx},${dy}`) ?? best.score;
  const left = at(best.dx - 1, best.dy);
  const right = at(best.dx + 1, best.dy);
  const up = at(best.dx, best.dy - 1);
  const down = at(best.dx, best.dy + 1);
  const denominatorX = left - 2 * best.score + right;
  const denominatorY = up - 2 * best.score + down;
  const subX = Math.abs(denominatorX) > 1e-6 ? 0.5 * (left - right) / denominatorX : 0;
  const subY = Math.abs(denominatorY) > 1e-6 ? 0.5 * (up - down) / denominatorY : 0;
  return {
    x: point.x + best.dx + Math.max(-0.5, Math.min(0.5, subX)),
    y: point.y + best.dy + Math.max(-0.5, Math.min(0.5, subY)),
  };
}

function similarityFromPairs(pairs: readonly [Point, Point][]): Similarity | null {
  if (pairs.length < 2) return null;
  const [first, second] = pairs;
  const dx = second[0].x - first[0].x;
  const dy = second[0].y - first[0].y;
  const dqx = second[1].x - first[1].x;
  const dqy = second[1].y - first[1].y;
  const denominator = dx * dx + dy * dy;
  if (denominator < 16) return null;
  const a = (dqx * dx + dqy * dy) / denominator;
  const b = (dqy * dx - dqx * dy) / denominator;
  const tx = first[1].x - (a * first[0].x - b * first[0].y);
  const ty = first[1].y - (b * first[0].x + a * first[0].y);
  return { a, b, tx, ty };
}

function residual(point: Point, target: Point, model: Similarity): number {
  const predictedX = model.a * point.x - model.b * point.y + model.tx;
  const predictedY = model.b * point.x + model.a * point.y + model.ty;
  return Math.hypot(predictedX - target.x, predictedY - target.y);
}

function leastSquares(points: Array<{ from: Point; to: Point }>): Similarity | null {
  const normal = Array.from({ length: 4 }, () => new Float64Array(4));
  const rhs = new Float64Array(4);
  for (const pair of points) {
    const rows: Array<[number[], number]> = [
      [[pair.from.x, -pair.from.y, 1, 0], pair.to.x],
      [[pair.from.y, pair.from.x, 0, 1], pair.to.y],
    ];
    for (const [row, value] of rows) {
      for (let i = 0; i < 4; i += 1) {
        rhs[i] += row[i] * value;
        for (let j = 0; j < 4; j += 1) normal[i][j] += row[i] * row[j];
      }
    }
  }
  for (let column = 0; column < 4; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 4; row += 1) {
      if (Math.abs(normal[row][column]) > Math.abs(normal[pivot][column])) pivot = row;
    }
    if (Math.abs(normal[pivot][column]) < 1e-9) return null;
    [normal[column], normal[pivot]] = [normal[pivot], normal[column]];
    [rhs[column], rhs[pivot]] = [rhs[pivot], rhs[column]];
    const scale = normal[column][column];
    for (let j = column; j < 4; j += 1) normal[column][j] /= scale;
    rhs[column] /= scale;
    for (let row = 0; row < 4; row += 1) {
      if (row === column) continue;
      const factor = normal[row][column];
      if (!factor) continue;
      for (let j = column; j < 4; j += 1) normal[row][j] -= factor * normal[column][j];
      rhs[row] -= factor * rhs[column];
    }
  }
  const [a, b, tx, ty] = rhs;
  return Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(tx) && Number.isFinite(ty)
    ? { a, b, tx, ty } : null;
}

function randomIndex(max: number): number {
  return Math.floor(Math.random() * max);
}

function fitRansac(points: Array<{ from: Point; to: Point }>): {
  model: Similarity | null;
  inliers: Array<{ from: Point; to: Point }>;
} {
  let best: Array<{ from: Point; to: Point }> = [];
  for (let iteration = 0; iteration < RANSAC_ITERATIONS; iteration += 1) {
    const first = randomIndex(points.length);
    const second = randomIndex(points.length);
    if (first === second) continue;
    const pairs: Array<[Point, Point]> = [
      [points[first].from, points[first].to],
      [points[second].from, points[second].to],
    ];
    const candidate = similarityFromPairs(pairs);
    if (!candidate) continue;
    const inliers = points.filter(point => residual(point.from, point.to, candidate) <= RANSAC_THRESHOLD_PX);
    if (inliers.length > best.length) best = inliers;
  }
  if (best.length < 2) return { model: null, inliers: best };
  return { model: leastSquares(best), inliers: best };
}

export function estimateLunaMotionGray(previous: Buffer, next: Buffer, width: number, height: number): LunaMotionMeasurement {
  if (width < 32 || height < 32) return missing('运动估计输入尺寸过小');
  if (previous.length !== width * height || next.length !== width * height) {
    return missing('运动估计输入像素数不一致');
  }
  const toFloat = (buffer: Buffer) => Float32Array.from(buffer);
  const previousLevel = withGradients(toFloat(previous), width, height);
  const nextLevel = withGradients(toFloat(next), width, height);
  const corners = detectCorners(previousLevel);
  if (corners.length < MIN_POINTS) return missing(`可跟踪角点不足（${corners.length}）`, corners.length);
  const tracked = corners.map(from => ({ from, to: blockMatch(previousLevel, nextLevel, from) }))
    .filter((pair): pair is { from: Point; to: Point } => pair.to !== null);
  if (tracked.length < MIN_POINTS) return missing(`光流跟踪点不足（${tracked.length}）`, tracked.length);
  const fit = fitRansac(tracked);
  if (!fit.model || fit.inliers.length < 2) return missing('RANSAC 未拟合出可靠部分仿射', tracked.length);
  const ratio = fit.inliers.length / tracked.length;
  const residuals = fit.inliers.map(point => residual(point.from, point.to, fit.model!))
    .sort((left, right) => left - right);
  const centerX = width / 2;
  const centerY = height / 2;
  const shiftX = fit.model.a * centerX - fit.model.b * centerY + fit.model.tx - centerX;
  const shiftY = fit.model.b * centerX + fit.model.a * centerY + fit.model.ty - centerY;
  const reliable = ratio >= 0.55 && tracked.length >= 25;
  return {
    reliable,
    trackedPoints: tracked.length,
    inlierRatio: Math.round(ratio * 1000) / 1000,
    dxPercentWidth: Math.round((shiftX / width) * 100_000) / 1000,
    dyPercentHeight: Math.round((shiftY / height) * 100_000) / 1000,
    rotationDeg: Math.round((Math.atan2(fit.model.b, fit.model.a) * 180 / Math.PI) * 1000) / 1000,
    scalePercent: Math.round((Math.hypot(fit.model.a, fit.model.b) - 1) * 100_000) / 1000,
    medianResidualPx: Math.round((residuals[Math.floor(residuals.length / 2)] ?? 0) * 1000) / 1000,
    missingReason: reliable ? null : `光流可靠性不足（inlierRatio=${ratio.toFixed(3)}，points=${tracked.length}）`,
  };
}

export async function estimateLunaMotionFromJpeg(previousPath: string, nextPath: string): Promise<LunaMotionMeasurement> {
  try {
    const [previous, next] = await Promise.all([previousPath, nextPath].map(async filePath => {
      const result = await sharp(filePath)
        .resize(LUNA_MOTION_WIDTH, LUNA_MOTION_HEIGHT, { fit: 'fill' })
        .grayscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return result.data;
    }));
    return estimateLunaMotionGray(previous, next, LUNA_MOTION_WIDTH, LUNA_MOTION_HEIGHT);
  } catch (error) {
    return missing(`运动估计不可用：${error instanceof Error ? error.message : String(error)}`);
  }
}
