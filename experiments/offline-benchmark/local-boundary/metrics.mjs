/**
 * 低分辨率灰度帧的逐帧/逐对统计。
 *
 * 输入是 ffmpeg 直出的 64×64 8bit 灰度 rawvideo（每帧 4096 字节，不落盘）。
 * 三类信号分工明确：
 * - `laplacianVar`：清晰度（拉普拉斯方差）。失焦/虚化会整体下降。
 * - `mean` / `blackRatio`：亮度与黑场比例。遮挡、黑场、撤镜会突变。
 * - `changedBlockRatio`：把画面切成 8×8 块，统计「变化明显的块」占比。
 *   这是区分**机位运动**与**主体运动**的关键：横移/摇镜/调机位会让多数块同时变化，
 *   而人物在固定机位里大幅动作只会改变少数局部块。仅用逐帧平均差会把 P01「床上蹦跳」误判成运镜。
 */

export const DEFAULT_BLOCK_GRID = 8;
/** 单块平均绝对差超过它才算「这一块变了」（0–255 灰度）。 */
export const DEFAULT_BLOCK_DIFF_THRESHOLD = 4.0;

/**
 * 单帧统计。
 * @param {Uint8Array} buffer 整个 rawvideo
 * @param {number} offset 该帧起始字节
 * @param {number} width
 * @param {number} height
 */
export function singleFrameStats(buffer, offset, width, height) {
  const count = width * height;
  let sum = 0;
  let black = 0;
  for (let index = 0; index < count; index += 1) {
    const value = buffer[offset + index];
    sum += value;
    if (value < 16) black += 1;
  }
  const mean = sum / count;
  const blackRatio = black / count;

  // 3×3 拉普拉斯（4 邻域）的方差；边界像素跳过。
  let laplaceSum = 0;
  let laplaceSq = 0;
  let laplaceCount = 0;
  for (let y = 1; y < height - 1; y += 1) {
    const row = offset + y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const center = buffer[row + x];
      const laplace = 4 * center - buffer[row + x - 1] - buffer[row + x + 1]
        - buffer[row - width + x] - buffer[row + width + x];
      laplaceSum += laplace;
      laplaceSq += laplace * laplace;
      laplaceCount += 1;
    }
  }
  const laplaceMean = laplaceCount > 0 ? laplaceSum / laplaceCount : 0;
  const laplacianVar = laplaceCount > 0 ? laplaceSq / laplaceCount - laplaceMean * laplaceMean : 0;

  return { mean, blackRatio, laplacianVar: Math.max(0, laplacianVar) };
}

/**
 * 逐帧统计。
 * @param {Uint8Array} buffer
 * @param {{ frameBytes: number, width: number, height: number, frameCount?: number }} layout
 */
export function computeFrameStats(buffer, layout) {
  const { frameBytes, width, height } = layout;
  const frameCount = layout.frameCount ?? Math.floor(buffer.length / frameBytes);
  const stats = new Array(frameCount);
  for (let index = 0; index < frameCount; index += 1) {
    stats[index] = singleFrameStats(buffer, index * frameBytes, width, height);
  }
  return stats;
}

/**
 * 相邻帧对统计（第 0 帧没有前驱，记 0）。
 * @param {Uint8Array} buffer
 * @param {{ frameBytes: number, width: number, height: number, frameCount?: number, blockGrid?: number, blockDiffThreshold?: number }} layout
 */
export function computePairStats(buffer, layout) {
  const { frameBytes, width, height } = layout;
  const grid = layout.blockGrid ?? DEFAULT_BLOCK_GRID;
  const blockDiffThreshold = layout.blockDiffThreshold ?? DEFAULT_BLOCK_DIFF_THRESHOLD;
  const frameCount = layout.frameCount ?? Math.floor(buffer.length / frameBytes);
  const stats = new Array(frameCount);
  stats[0] = { meanAbsDiff: 0, changedBlockRatio: 0, blockCount: grid * grid };
  const blockW = Math.floor(width / grid);
  const blockH = Math.floor(height / grid);
  for (let index = 1; index < frameCount; index += 1) {
    const previous = (index - 1) * frameBytes;
    const current = index * frameBytes;
    let total = 0;
    let changedBlocks = 0;
    for (let blockY = 0; blockY < grid; blockY += 1) {
      for (let blockX = 0; blockX < grid; blockX += 1) {
        let blockSum = 0;
        let blockPixels = 0;
        for (let y = blockY * blockH; y < (blockY + 1) * blockH; y += 1) {
          const rowOffset = y * width;
          for (let x = blockX * blockW; x < (blockX + 1) * blockW; x += 1) {
            blockSum += Math.abs(buffer[current + rowOffset + x] - buffer[previous + rowOffset + x]);
            blockPixels += 1;
          }
        }
        total += blockSum;
        if (blockPixels > 0 && blockSum / blockPixels > blockDiffThreshold) changedBlocks += 1;
      }
    }
    stats[index] = {
      meanAbsDiff: total / (width * height),
      changedBlockRatio: changedBlocks / (grid * grid),
      blockCount: grid * grid,
    };
  }
  return stats;
}

/** 稳健统计：中位数。 */
export function median(values) {
  const finite = values.filter(Number.isFinite);
  if (finite.length === 0) return 0;
  const sorted = [...finite].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/** 最近秩分位数。 */
export function quantile(values, ratio) {
  const finite = values.filter(Number.isFinite);
  if (finite.length === 0) return 0;
  const sorted = [...finite].sort((left, right) => left - right);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[rank];
}

/**
 * 中值滤波，压掉单帧噪声再判稳态。
 * @param {number[]} values
 * @param {number} radius 半窗（帧）
 */
export function medianFilter(values, radius) {
  if (radius <= 0) return [...values];
  return values.map((_, index) => {
    const from = Math.max(0, index - radius);
    const to = Math.min(values.length - 1, index + radius);
    const window = [];
    for (let cursor = from; cursor <= to; cursor += 1) window.push(values[cursor]);
    return median(window);
  });
}

/** 变异系数（σ/μ），用于衡量清晰度是否稳定。 */
export function coefficientOfVariation(values) {
  const finite = values.filter(Number.isFinite);
  if (finite.length === 0) return 0;
  const mean = finite.reduce((sum, value) => sum + value, 0) / finite.length;
  if (mean === 0) return 0;
  const variance = finite.reduce((sum, value) => sum + (value - mean) ** 2, 0) / finite.length;
  return Math.sqrt(variance) / mean;
}
