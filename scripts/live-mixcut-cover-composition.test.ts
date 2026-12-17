import assert from 'node:assert/strict';
import sharp from 'sharp';

const { composeBatchCoverTitle } = await import('../lib/live-mixcut/cover-title.ts');
const { defaultTextStyle } = await import('../lib/media-core/cover-domain.ts');
const { coverFramingGeometry, coverSafeAreaRect } = await import('../lib/media-core/cover-framing.ts');

// 预览/正式渲染共用的 3:4 构图与标题 SVG 渲染：不改输入时必须稳定，
// 只有标题或构图输入自身变化才改变封面像素。
const tile = async (color: string, width = 80, height = 60) =>
  sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
const source = await sharp({ create: { width: 160, height: 120, channels: 3, background: '#204060' } })
  .composite([
    { input: await tile('#e05530'), left: 0, top: 0 },
    { input: await tile('#30c070'), left: 80, top: 0 },
    { input: await tile('#3030d0', 160, 60), left: 0, top: 60 },
  ])
  .jpeg({ quality: 95 })
  .toBuffer();
const outputSize = { width: 1080, height: 1440 };
const styles = {
  primary: { ...defaultTextStyle('coverPrimary', outputSize.width), color: '#ffffff' },
  secondary: { ...defaultTextStyle('coverSecondary', outputSize.width), color: '#ffe9a8' },
};
const framing = { scale: 1.25, offsetX: 0.12, offsetY: -0.08 };
const render = (patch: Partial<Parameters<typeof composeBatchCoverTitle>[0]> = {}) => composeBatchCoverTitle({
  coverImage: source,
  primary: '全景标题',
  secondary: '副标题',
  styles,
  framing,
  outputSize,
  ...patch,
});

const baseline = await render();
const baselineAgain = await render();
const noTitle = await render({ primary: '', secondary: '' });
const titleChanged = await render({ primary: '另一个标题' });
const framingChanged = await render({ framing: { scale: 1.6, offsetX: -0.35, offsetY: 0.15 } });
const metadata = await sharp(baseline).metadata();
assert.deepEqual([metadata.format, metadata.width, metadata.height], ['jpeg', 1080, 1440], '3:4 封面输出 1080×1440 JPEG');
assert.deepEqual(baseline, baselineAgain, '同一 3:4 标题/构图输入渲染像素稳定');
assert.notDeepEqual(titleChanged, baseline, '标题变化必须改变 3:4 封面像素');
assert.notDeepEqual(framingChanged, baseline, '构图变化必须改变 3:4 封面像素');
assert.notDeepEqual(noTitle, baseline, '标题不是空渲染');

// 同一几何同时服务预览与正式导出；安全线只是编辑器叠加层，不进入几何/哈希。
const geometry = coverFramingGeometry({ sourceWidth: 160, sourceHeight: 120,
  outputWidth: outputSize.width, outputHeight: outputSize.height, framing });
assert.deepEqual(geometry, { resizedWidth: 2400, resizedHeight: 1800, left: 739, top: 166 });
const safeArea = coverSafeAreaRect(outputSize.width, outputSize.height);
assert.ok(Math.abs(safeArea.x / outputSize.width - 0.04) < 1e-12
  && Math.abs(safeArea.y / outputSize.height - 0.04) < 1e-12
  && Math.abs(safeArea.width / outputSize.width - 0.92) < 1e-12
  && Math.abs(safeArea.height / outputSize.height - 0.92) < 1e-12, '4% 安全区仅是参考框');
const framingNoTitle = await render({ primary: '', secondary: '', framing: { scale: 1, offsetX: 0, offsetY: 0 } });
const plainResize = await sharp(source).resize(1080, 1440, { fit: 'cover' }).jpeg({ quality: 92 }).toBuffer();
assert.deepEqual(framingNoTitle, plainResize, '无标题无额外构图时与居中裁切一致');

console.log('3:4 cover composition/title/framing tests passed');
