import assert from 'node:assert/strict';
import {
  MATERIAL_DROP_MAX_US,
  MATERIAL_DROP_MIN_US,
  materialDragCount,
  materialDropInGap,
  materialDropRange,
  materialGapRange,
  materialInsertAnchor,
  materialInsertDurationUs,
} from '../components/live-mixcut/review/material-drop.ts';
import { FINAL_EDIT_FPS } from '../lib/media-core/render-contract.ts';

// 空白间隙落点:片段内部不接、末尾追加、按当前成片帧率取整。
assert.deepEqual(materialDropInGap([], 0, 60), { type: 'append', afterClipId: null, timelineStartUs: 0 });
assert.equal(materialDropInGap([{ clipId: 'c', timelineStartUs: 0, timelineEndUs: 2_000_000 }], 60, 60), null);
assert.equal(materialDropInGap([], 61, 60)?.timelineStartUs, 1_000_000);

const clips = [
  { clipId: 'a', timelineStartUs: 0, timelineEndUs: 1_000_000 },
  { clipId: 'b', timelineStartUs: 1_500_000, timelineEndUs: 2_500_000 },
];

// 单条拖到片段上 = 替换;多条落到片段上时改用该片段前的插入锚点。
assert.deepEqual(materialInsertAnchor(clips, { planId: 'p', type: 'replace', clipId: 'b' }),
  { afterClipId: 'a', timelineStartUs: 1_500_000 });
assert.deepEqual(materialInsertAnchor(clips, { planId: 'p', type: 'insert', afterClipId: 'a', timelineStartUs: 1_200_000 }),
  { afterClipId: 'a', timelineStartUs: 1_200_000 });
assert.deepEqual(materialInsertAnchor(clips, { planId: 'p', type: 'append' }),
  { afterClipId: 'b', timelineStartUs: undefined });
assert.deepEqual(materialInsertAnchor(clips, { planId: 'p', type: 'append', afterClipId: 'b', timelineStartUs: 3_000_000 }),
  { afterClipId: 'b', timelineStartUs: 3_000_000 });
assert.equal(materialInsertAnchor(clips, { planId: 'p', type: 'replace', clipId: 'missing' }), null);

// 拖拽条数:悬停阶段只能从自定义 MIME 类型名读取。
assert.equal(materialDragCount([]), 1);
assert.equal(materialDragCount(['application/json']), 1);
assert.equal(materialDragCount(['application/json', 'application/x-live-mixcut-count-3']), 3);
assert.equal(materialDragCount(['application/x-live-mixcut-count-999']), 50);
assert.equal(materialDragCount(['application/x-live-mixcut-count-0']), 1);

// 插入时长:默认 3 秒、不超过素材本身、按当前成片帧率对齐。
assert.equal(materialInsertDurationUs(10), MATERIAL_DROP_MAX_US);
assert.equal(materialInsertDurationUs(null), MATERIAL_DROP_MAX_US);
const onePointTwo = materialInsertDurationUs(1.2);
assert.equal(Math.round(onePointTwo * FINAL_EDIT_FPS / 1_000_000), 30, '1.2 秒落在 30 帧');
assert.equal(Math.round(Math.round(onePointTwo * FINAL_EDIT_FPS / 1_000_000) * 1_000_000 / FINAL_EDIT_FPS), onePointTwo, '结果落在当前帧率的帧边界');
assert.ok(onePointTwo <= 1_200_000 && onePointTwo > 1_100_000);
assert.ok(materialInsertDurationUs(0.6) >= MATERIAL_DROP_MIN_US);
assert.ok(materialInsertDurationUs(0.3) < MATERIAL_DROP_MIN_US, '不足 0.5 秒由调用方拒绝');

const analyzed = { displayName: '展示.mp4', durationSec: 11, usableInUs: 1_010_000, usableOutUs: 4_550_000 };
assert.deepEqual(materialDropRange(analyzed, 2_600_000), { inUs: 1_040_000, outUs: 3_640_000 });
assert.deepEqual(materialDropRange(analyzed), { inUs: 1_040_000, outUs: 4_040_000 });
assert.deepEqual(materialDropRange({ ...analyzed, usableOutUs: 2_570_000 }), { inUs: 1_040_000, outUs: 2_560_000 });
assert.throws(() => materialDropRange(analyzed, 3_520_000), /有效片段.*换片需要/);
assert.throws(() => materialDropRange({ ...analyzed, usableOutUs: 1_550_000 }), /不足/);
const fresh = { ...analyzed, usableInUs: null, usableOutUs: null };
assert.throws(() => materialDropRange({ ...fresh, needsManualRange: true }), /手动设置/);
assert.deepEqual(materialDropRange(fresh), { inUs: 0, outUs: 3_000_000 });
assert.deepEqual(materialGapRange(analyzed, { timelineStartUs: 1_015_000, timelineEndUs: 1_285_000 }),
  { inUs: 1_040_000, outUs: 1_320_000 }, '不到半秒的缺口按实际两端对齐');
assert.throws(() => materialGapRange(analyzed, { timelineStartUs: 0, timelineEndUs: 4_000_000 }), /还差/);

console.log('live-mixcut material drop: gap anchor, multi-drag count, duration alignment passed');
