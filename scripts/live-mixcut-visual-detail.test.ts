import assert from 'node:assert/strict';
import { showsSurfaceContact, showsVisualDetail, visualDetailOf } from '../lib/live-mixcut/visual-detail.ts';

const detail = visualDetailOf('客厅不大也能放下，皮面擦一擦就干净。');
assert.equal(detail?.label, '皮面');
const evidence = '扶手细节，手指划过皮面 素材/P3_产品卖点展示_细节-扶手_全平台_无人出镜_扶手特写.mp4';
assert.equal(showsVisualDetail(detail!, evidence), true,
  '手指划过皮面是可见的皮面近景依据');
assert.equal(showsSurfaceContact(evidence), true,
  '手指划过皮面属于手与皮面的直接接触');
assert.equal(showsSurfaceContact('猫爪划过皮面'), false,
  '猫爪划过不等于手部接触');
console.log('visual detail: 手指划过皮面可作为皮面近景依据，道具划过不混入');
