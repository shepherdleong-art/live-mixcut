// 最终审查修复：选题计划 HTTP 入口的共享字段描述/通用校验（finding 7）。
// 直接调用纯校验函数：plan create/patch、内联人群、自定义人群新增/修改共用同一套白名单与标签规则。
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./typescript-extension-loader.mjs', import.meta.url);
const {
  topicAudienceCreateFromBody, topicAudiencePatchFromBody, topicPlanCreateFromBody, topicPlanPatchFromBody,
} = await import('../app/api/live-mixcut/viral/topic-plan/shared.ts');

const fullPlan = {
  platform: '淘宝信息流', scene: '孩子刚睡着，家长还拿着绘本', painPoint: '起身收书怕惊动孩子',
  buyerQuestion: '绘本怎么就近收好？', primaryPointId: 'f1', howProductSolves: '床头置物板可放绘本',
  benefit: '床边更利落', angle: '从合上书到放回床头切入',
  audience: { name: '亲子共读家庭', scene: '床边', painPoint: null, buyerQuestion: '怎么收？', angle: '近放' },
  templateEntryId: null, voiceMode: 'mixed', auxiliaryPointIds: ['f2'], selectedFactIds: ['f1', 'f2'],
  candidateMaterialCodes: ['M01'], uncertainties: ['缺镜'], locked: true,
};
const created = topicPlanCreateFromBody(fullPlan);
assert.equal(created.platform, '淘宝信息流');
assert.equal(created.primaryPointId, 'f1');
assert.deepEqual(created.auxiliaryPointIds, ['f2']);
assert.deepEqual(created.candidateMaterialCodes, ['M01']);
assert.equal(created.locked, true);
assert.deepEqual(created.audience, { name: '亲子共读家庭', scene: '床边', painPoint: null, buyerQuestion: '怎么收？', angle: '近放' });
// 修改时只校验出现的字段（不再要求全部必填字段齐全）。
assert.deepEqual(topicPlanPatchFromBody({ angle: '新角度', locked: false }), { angle: '新角度', locked: false });
assert.deepEqual(topicPlanPatchFromBody({ audience: { name: '自定义' }, uncertainties: [] }),
  { audience: { name: '自定义' }, uncertainties: [] });
// create/patch 未知字段同一文案；合法键集合由同一份字段描述推导，不在两处漂移。
for (const [label, run] of [
  ['新增选题', () => topicPlanCreateFromBody({ ...fullPlan, unexpectedField: 1 })],
  ['修改选题', () => topicPlanPatchFromBody({ unexpectedField: 1 })],
] as const) {
  assert.throws(run, (error: unknown) => error instanceof Error
    && (error as { code?: string }).code === 'invalid_input'
    && error.message === `${label}包含不支持的字段：unexpectedField`);
}
// 共享描述覆盖到的每个合法字段都不会被白名单误杀；每个列表/文本字段走同一校验并带同样前缀。
assert.throws(() => topicPlanCreateFromBody({ ...fullPlan, scene: 123 }),
  /^.*新增选题的生活场景必须是文本.*$/);
assert.throws(() => topicPlanPatchFromBody({ angle: null }), /修改选题的切入角度必须是文本/);
assert.throws(() => topicPlanPatchFromBody({ auxiliaryPointIds: ['f1', 2] }), /修改选题的辅助卖点必须是文本数组/);
assert.throws(() => topicPlanPatchFromBody({ locked: 'yes' }), /修改选题的锁定状态必须是布尔值/);
assert.throws(() => topicPlanCreateFromBody({ ...fullPlan, audience: { name: 'N', unexpected: 1 } }),
  /新增选题的内联人群包含不支持的字段：unexpected/);
assert.throws(() => topicPlanCreateFromBody({ ...fullPlan, audience: { name: 'N', scene: 2 } }),
  /新增选题的内联人群.scene必须是文本/);

// 自定义人群：新增/修改与内联人群共用文本字段描述与可空规则。
const aud = topicAudienceCreateFromBody({
  expectedRevision: 3, name: '小卧室家庭', scene: '床边紧挨衣柜', painPoint: '柜门打不开', buyerQuestion: null, angle: '从空间挤切入', primaryPointId: null,
});
assert.deepEqual(aud, {
  expectedRevision: 3, name: '小卧室家庭', scene: '床边紧挨衣柜', painPoint: '柜门打不开', buyerQuestion: null, angle: '从空间挤切入', primaryPointId: null,
});
assert.deepEqual(topicAudiencePatchFromBody({ angle: null, primaryPointId: 'f2' }), { angle: null, primaryPointId: 'f2' });
for (const [label, run] of [
  ['新增自定义人群', () => topicAudienceCreateFromBody({ expectedRevision: 1, name: 'x', unexpectedField: 1 })],
  ['修改自定义人群', () => topicAudiencePatchFromBody({ unexpectedField: 1 })],
] as const) {
  assert.throws(run, (error: unknown) => error instanceof Error
    && (error as { code?: string }).code === 'invalid_input'
    && error.message === `${label}包含不支持的字段：unexpectedField`);
}
assert.throws(() => topicAudienceCreateFromBody({ expectedRevision: 1, name: 'x', scene: 5 }), /人群场景必须是文本/);
assert.throws(() => topicAudiencePatchFromBody({ painPoint: 5 }), /人群痛点必须是文本/);
assert.throws(() => topicAudiencePatchFromBody({ name: 5 }), /人群名称必须是文本/);
assert.throws(() => topicAudienceCreateFromBody({ expectedRevision: 1 }), /人群名称必须是文本/);

console.log('PASS viral-topic-plan-shared-validation: plan create/patch 与人群新增/修改共用字段描述、白名单与文案一致');
