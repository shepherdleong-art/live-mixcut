export const MATERIAL_STEADY_EDGE_METHOD = 'material-steady-edges/1';
export const MATERIAL_STEADY_SAMPLE_FPS = 10;
export const MATERIAL_STEADY_FRAME_SIDE = 64;

export interface MaterialSteadyEdge {
  timeUs: number;
  reason: 'occlusion' | 'motion';
  samples: number;
}

export interface MaterialSteadyEdges {
  method: typeof MATERIAL_STEADY_EDGE_METHOD;
  head: MaterialSteadyEdge | null;
  tail: MaterialSteadyEdge | null;
}

/** Pixel changes identify where to look. Only an abrupt, sustained dark edge can corroborate an automatic cut. */
export function readMaterialSteadyEdges(bytes: Uint8Array, durationUs: number): MaterialSteadyEdges {
  const frameSize = MATERIAL_STEADY_FRAME_SIDE ** 2;
  const sampleUs = 1_000_000 / MATERIAL_STEADY_SAMPLE_FPS;
  const count = Math.floor(bytes.length / frameSize);
  const empty = { method: MATERIAL_STEADY_EDGE_METHOD, head: null, tail: null } as const;
  if (count < 8 || count * frameSize !== bytes.length || Math.abs(count * sampleUs - durationUs) > sampleUs) return empty;
  const frames = Array.from({ length: count }, (_, i) => {
    const offset = i * frameSize;
    let sum = 0;
    let black = 0;
    let motion = 0;
    for (let p = 0; p < frameSize; p++) {
      const pixel = bytes[offset + p];
      sum += pixel;
      if (pixel < 16) black++;
      if (i > 0) motion += Math.abs(pixel - bytes[offset - frameSize + p]);
    }
    return { dark: black / frameSize >= 0.95 && sum / frameSize < 18,
      bright: sum / frameSize >= 25, motion: motion / frameSize };
  });
  const firstVisible = frames.findIndex(frame => !frame.dark);
  const lastVisible = frames.findLastIndex(frame => !frame.dark);
  if (firstVisible < 0) return empty;
  const stable = (from: number, to: number) => {
    const window = frames.slice(from, to);
    return window.length === 4 && window.every((frame, index) => frame.bright && (index === 0 || frame.motion <= 5));
  };
  const head = firstVisible >= 3 && stable(firstVisible, firstVisible + 4)
    ? { timeUs: firstVisible * sampleUs, reason: 'occlusion' as const, samples: firstVisible } : null;
  const darkTail = count - lastVisible - 1;
  if (darkTail >= 3 && lastVisible >= 3 && stable(lastVisible - 3, lastVisible + 1)) {
    return { method: MATERIAL_STEADY_EDGE_METHOD, head,
      tail: { timeUs: (lastVisible + 1) * sampleUs, reason: 'occlusion', samples: darkTail } };
  }
  const motion = frames.slice(1).map(frame => frame.motion).sort((a, b) => a - b);
  const threshold = Math.max(8, motion[Math.floor(motion.length / 2)] + 5);
  let firstTailMotion = count - 1;
  while (firstTailMotion > 1 && frames[firstTailMotion - 1].motion > threshold) firstTailMotion--;
  const tailSamples = count - firstTailMotion;
  const tail = tailSamples >= 3 && tailSamples <= 24 && frames.at(-1)!.motion > threshold
    ? { timeUs: firstTailMotion * sampleUs, reason: 'motion' as const, samples: tailSamples } : null;
  return { method: MATERIAL_STEADY_EDGE_METHOD, head, tail };
}
