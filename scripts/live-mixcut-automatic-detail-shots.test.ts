import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { recoverAutomaticDetails } from '../lib/live-mixcut/formula/automatic-detail-shots.ts';
import type { FormulaGenerationMaterialSnapshot } from '../lib/live-mixcut/formula/generation-materials.ts';
import type { FormulaSelectionRules } from '../lib/live-mixcut/formula/selection-rules.ts';
import type { FormulaScriptRow } from '../lib/live-mixcut/formula/workbook.ts';

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE live_mixcut_viral_confirmations(projectId, batchId, scriptsSessionId, runId);
  CREATE TABLE live_mixcut_viral_scripts(runId, copyIndex, ordinal, bodyText, arrangementJson);
  INSERT INTO live_mixcut_viral_confirmations VALUES ('p', 'b', 'confirmed', 'r');
`);
const lines = ['为什么更显大', '这皮面谁懂啊', '面料用头层牛皮', '这张先摸皮面'];
const codes = ['M72', 'M1', 'M9', 'M6'];
const script: FormulaScriptRow = { key: '1:2', scriptId: '1:2', origin: 'formula_table', requiresLineMatching: false,
  displayTitle: lines[0]!, scriptNumber: '1', bodyText: lines.join('\n'), codes,
  source: { sheet: 'AI 脚本', row: 2, cells: {} }, originalFormula: codes.join(' '), platform: '淘宝信息流', targetDurationSec: 12 };
const slots = lines.map((text, i) => ({ text, code: codes[i], pick: i === 0 ? 'vo' : 'fallback', candidates: [] }));
db.prepare("INSERT INTO live_mixcut_viral_scripts VALUES ('r',1,0,?,?)")
  .run(script.bodyText, JSON.stringify({ film: { slots } }));
const material = (code: string, description: string, platforms: string[] = []) => ({
  description, actions: [], available: true, sources: [{ bindingId: code, available: true, logicalCode: code, platforms }],
});
const items = [material('M1', '客厅米色真皮沙发整体外观'), material('M9', '米白色皮质沙发和边几'),
  material('M6', '客厅全景'), material('M2', '皮面纹理特写', ['小红书']),
  material('M3', '皮面纹理特写'), material('M4', '皮面纹理特写'),
  material('M24', '皮质靠垫特写展示皮面纹理'), material('M27', '皮革纹理近距离特写'),
  material('M62', '手指抚过皮面')];
const range = { startUs: 0, endUs: 2_000_000 };
const byBinding = Object.fromEntries(items.map(item => [item.sources[0].bindingId, {
  version: 'manual', status: 'complete', durationUs: range.endUs, exactRangeUs: range, renderRangeUs: range,
}]));
const snapshot = { view: { items }, boundaries: { byBinding: { ...byBinding, M3: null, M4: { ...byBinding.M4, stale: true } } } } as unknown as FormulaGenerationMaterialSnapshot;
const project = (session = 'confirmed', rules?: FormulaSelectionRules, row = script) =>
  recoverAutomaticDetails(db, 'p', 'b', session, [row], snapshot, rules)[0];
const updated = project();
assert.deepEqual(updated.codes, ['M72', 'M24', 'M27', 'M62']);
assert.equal(updated.formula, updated.codes.join(' '));
assert.equal(updated.originalFormula, 'M72 M1 M9 M6');
assert.deepEqual(script.codes, ['M72', 'M1', 'M9', 'M6']);
assert.equal(project('imported'), script);
assert.deepEqual(project('confirmed', undefined, { ...script, bodyText: '另一个脚本' }).codes, codes);
assert.deepEqual(project('confirmed', {
  primary: [{ logicalCode: 'M9', assetId: 'a', contentFingerprint: 'b' }],
  overrides: [{ logicalCode: 'M1', assetId: 'a', contentFingerprint: 'b', scriptKey: '1:2', slotIndex: 1, sourceLogicalCode: 'M1' }],
}).codes, ['M72', 'M1', 'M9', 'M62']);
// 两条稿各有皮面句，手部、纹理和普通材质要共享这批可用文件，不能抢唯一的触摸镜头。
const extra = material('M63', '特写拍摄米色真皮沙发，食指按压皮面');
const short = material('M25', '皮面颗粒纹理特写');
const expanded = structuredClone(snapshot);
expanded.view.items.push(...[extra, short] as unknown as typeof expanded.view.items);
Object.assign(expanded.boundaries!.byBinding, { M63: byBinding.M24,
  M25: { ...byBinding.M24, renderRangeUs: { startUs: 0, endUs: 1_280_000 }, exactRangeUs: { startUs: 0, endUs: 1_280_000 } } });
const second = { ...script, key: '1:3', scriptNumber: '2', bodyText: '皮纹近看清晰\n面料用头层牛皮', codes: ['M1','M9'] };
db.prepare("INSERT INTO live_mixcut_viral_scripts VALUES ('r',2,0,?,?)").run(second.bodyText,
  JSON.stringify({ film: { slots: second.bodyText.split('\n').map((text,i) =>
    ({ text, code: second.codes[i], pick: 'fallback', candidates: [] })) } }));
const both = recoverAutomaticDetails(db, 'p', 'b', 'confirmed', [script,second], expanded);
assert.equal(both[0].codes[3], 'M62', '唯一抚摸镜头留给动作句');
assert.ok(['M24','M27','M25'].includes(both[1].codes[0]), '纹理句不能用普通按压镜头');
assert.equal(new Set(both.flatMap(s=>s.codes)).size, 6, '同批不在有其他近景时重复使用同一文件');
// 两段不同文件都是无人的同类空间镜头，旧稿有合适的生活场景才换第二段。
const rooms = { ...script, key: '1:4', scriptNumber: '3', bodyText: '这张沙发\n客厅怎么搭配\n喜欢就来坐坐', codes: ['M1','M9','M6'] };
db.prepare("INSERT INTO live_mixcut_viral_scripts VALUES ('r',3,0,?,?)").run(rooms.bodyText,
  JSON.stringify({ film: { slots: rooms.bodyText.split('\n').map((text,i) =>
    ({ text, code: rooms.codes[i], pick: 'fallback', candidates: [] })) } }));
const furnishing = structuredClone(expanded);
furnishing.view.items[1].description = '客厅沙发全景，无人出镜';
const chooseRooms = () => recoverAutomaticDetails(db,'p','b','confirmed',[rooms],furnishing)[0].codes;
assert.deepEqual(chooseRooms(), rooms.codes);
furnishing.view.items.push(material('M52','一位女生坐在沙发上，客厅环境整洁') as unknown as typeof furnishing.view.items[number]);
Object.assign(furnishing.boundaries!.byBinding, {M52: byBinding.M24});
assert.deepEqual(chooseRooms(), ['M1','M52','M6']);
items.pop();
assert.throws(() => project(), /这张先摸皮面/);
db.close();
