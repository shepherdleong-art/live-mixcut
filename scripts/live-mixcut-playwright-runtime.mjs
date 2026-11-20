import assert from 'node:assert/strict';
import path from 'node:path';

export const packagedChromium = path.resolve('packaging/runtime/chrome-headless-shell',
  process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell');

export async function stopTestServer(server, origin) {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const exited = new Promise(resolve => server.once('exit', resolve));
  const timeout = setTimeout(() => server.kill('SIGKILL'), 20_000);
  try {
    const response = await fetch(new URL('/api/shutdown', origin), {
      method: 'POST', signal: AbortSignal.timeout(15_000),
    });
    assert.ok(response.ok, `Shutdown returned ${response.status}`);
    assert.equal((await response.json()).stopped, true);
    await exited;
    assert.equal(server.exitCode, 0, '生产服务须优雅退出');
  } finally {
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
    clearTimeout(timeout);
  }
}

/** 让合成画面的粗定位和两端复核引用请求实际附带的原片帧。 */
export function lunaBoundaryFixture(prompt, content) {
  if (!Array.isArray(content) || !prompt.includes('真实视频流时长')) return null;
  const coarse = prompt.includes('全片粗定位');
  const head = prompt.includes('请独立复核入点');
  const tail = prompt.includes('请独立复核出点');
  if (!coarse && !head && !tail) return null;
  const images = content.filter(part => part.type === 'image_url');
  assert(images.length > 0 && images.length <= 50);
  assert(images.every(part => part.image_url.url.startsWith('data:image/jpeg;base64,')));
  const frames = content.filter(part => part.type === 'text').slice(1)
    .flatMap(part => [...part.text.matchAll(/(F\d+) \| 判断用素材相对时间 ([\d.]+)s/g)])
    .map(match => ({ id: match[1], time: Number(match[2]) }));
  assert(frames.length >= 2, '合成镜头的区间至少需要两个实际取样');
  const first = frames[0], last = frames.at(-1);
  const observation = { startSec: first.time, endSec: last.time, state: 'formal', motion: '持续展示',
    evidenceFrames: [first.id, last.id] };
  if (coarse) return { kind: 'coarse', answer: { summary: '合成画面全段稳定', limitations: [],
    cameraSegments: [observation], range: { inSec: first.time, outSec: last.time, status: 'confident', confidence: 0.95 },
    inBoundary: { uncertaintySec: [first.time, first.time], reason: '首帧展示开始', evidenceFrames: [first.id] },
    outBoundary: { uncertaintySec: [last.time, last.time], reason: '尾帧仍在展示', evidenceFrames: [last.id] },
  } };
  const edge = head ? first : last;
  return { kind: head ? 'head_review' : 'tail_review', answer: { summary: '合成画面端点稳定',
    limitations: [], observations: [observation],
    boundary: { timeSec: edge.time, uncertaintySec: [edge.time, edge.time], decision: 'keep_edge',
      confidence: 0.95, reason: '窗口端点仍在展示', beforeEvidence: '窗口画面连续',
      afterEvidence: '相邻画面仍在展示', evidenceFrames: head ? [first.id, frames[1].id] : [frames.at(-2).id, last.id],
      riskOfDiscardingFormal: '额外内缩会丢失展示帧' },
  } };
}
