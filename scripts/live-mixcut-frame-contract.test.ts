/**
 * 成片帧率契约：25fps、20 帧片头，以及时间换帧的三种取整方式。
 * 纯计算，不碰数据库、素材或模型。
 */
import assert from 'node:assert/strict';
import {
  FINAL_EDIT_FPS,
  FINAL_EDIT_INTRO_DURATION_US,
  FINAL_EDIT_INTRO_FRAMES,
  timeUsToFrameCeil,
  timeUsToFrameFloor,
  timeUsToFrameNearest,
} from '../lib/media-core/render-contract.ts';
import { SCHEDULING_VERSION } from '../lib/live-mixcut/scheduling/types.ts';
import {
  LEGACY_OUTPUT_FPS_MESSAGE,
  outputFrameRateReadOnlyReason,
} from '../lib/live-mixcut/output-frame-rate.ts';

assert.equal(FINAL_EDIT_FPS, 25, '成片统一为 25fps');
assert.equal(FINAL_EDIT_INTRO_FRAMES, 20, '片头仍是 20 帧');
assert.equal(FINAL_EDIT_INTRO_DURATION_US, 800_000, '20 帧在 25fps 下是 0.8 秒');

assert.equal(timeUsToFrameFloor(500_000, FINAL_EDIT_FPS), 12, '上限类向下：0.5 秒取 12 帧');
assert.equal(timeUsToFrameCeil(1_000_000, FINAL_EDIT_FPS), 25, '下限类向上：1 秒取 25 帧');
assert.equal(timeUsToFrameNearest(750_000, FINAL_EDIT_FPS), 19, '收尾 0.75 秒就近取 19 帧');
assert.equal(timeUsToFrameNearest(200_000, FINAL_EDIT_FPS), 5, '口播余量 0.2 秒就近取 5 帧');

assert.match(SCHEDULING_VERSION, /^formula-scheduling\/\d+$/, '排片版本带明确的算法序号');
assert.ok(Number(SCHEDULING_VERSION.split('/').at(-1)) >= 4, '排片规矩已从旧的 /3 升级，旧结果应自动重排');
assert.equal(outputFrameRateReadOnlyReason({ fps: FINAL_EDIT_FPS }), null, '当前帧率版本可继续操作');
assert.equal(outputFrameRateReadOnlyReason({ fps: 24 }), LEGACY_OUTPUT_FPS_MESSAGE, '24fps 成片只读');

console.log('live-mixcut frame contract tests passed');
