import assert from 'node:assert/strict';

const {
  recommendCoverCandidates,
  pickDefaultCover,
} = await import('../lib/live-mixcut/formula/cover-recommendations.ts');

// 公开纯函数：只读消费冻结素材事实，不读库、不调模型，也不决定当前封面。
const pool = [
  {
    assetId: 'normal-used',
    displayName: '细节展示.mp4',
    sourceName: 'G1_产品展示.mp4',
    logicalCode: 'G1',
    wide: false,
    wideExperience: false,
    available: true,
    excluded: false,
    analysis: { description: '沙发木扶手细节', durationUs: 6_000_000, coverFrameTimesUs: [300_000] },
  },
  {
    assetId: 'wide-experience',
    displayName: '全景体验.mp4',
    sourceName: 'P2_全景_体验展示.mp4',
    logicalCode: 'P2',
    wide: false,
    wideExperience: true,
    available: true,
    excluded: false,
    analysis: { description: '坐下体验的连续动作', durationUs: 6_000_000, coverFrameTimesUs: [250_000] },
  },
  {
    assetId: 'wide-overall',
    displayName: '整体外观.mp4',
    sourceName: 'S1_整体外观_全平台_无人出镜.mp4',
    logicalCode: 'S1',
    wide: true,
    wideExperience: false,
    available: true,
    excluded: false,
    analysis: {
      description: '客厅里的沙发整体外观',
      durationUs: 6_000_000,
      coverFrameTimesUs: [0, 400_000, 900_000],
    },
  },
  {
    assetId: 'experience-single',
    displayName: '单人体验.mp4',
    sourceName: 'P4_全景_单人出镜.mp4',
    logicalCode: 'P4',
    wide: false,
    wideExperience: true,
    available: true,
    excluded: false,
    analysis: { description: '一人演示沙发坐感', durationUs: 6_000_000, coverFrameTimesUs: [450_000] },
  },
  {
    assetId: 'overall-voiceover',
    displayName: '口播全景.mp4',
    sourceName: 'S5_整体外观_口播.mp4',
    logicalCode: 'S5',
    wide: true,
    wideExperience: false,
    voiceOver: true,
    available: true,
    excluded: false,
    analysis: { description: '有人对镜头介绍客厅整体', durationUs: 6_000_000, coverFrameTimesUs: [500_000] },
  },
  {
    assetId: 'normal-voiceover',
    displayName: '口播镜头.mp4',
    sourceName: 'VO2_口播_人物展示.mp4',
    logicalCode: 'VO2',
    wide: false,
    wideExperience: false,
    available: true,
    excluded: false,
    analysis: { description: '口播讲解', durationUs: 6_000_000, coverFrameTimesUs: [600_000] },
  },
];
const clips = [
  { assetId: 'normal-used', logicalCode: 'G1', sourceInUs: 0, sourceOutUs: 2_000_000, hasSourceSpeech: false },
  { assetId: 'normal-voiceover', logicalCode: 'VO2', sourceInUs: 0, sourceOutUs: 2_000_000, hasSourceSpeech: true },
];
const originalPool = structuredClone(pool);
const ranked = recommendCoverCandidates({ pool, clips });
const ids = ranked.candidates.map(candidate => candidate.assetId);
assert.deepEqual(ids, ['wide-overall', 'wide-experience', 'normal-used', 'experience-single', 'overall-voiceover', 'normal-voiceover']);
const withModel = recommendCoverCandidates({ pool: [
  { assetId: 'model', sourceName: 'S1_全景_单人出镜.mp4', wide: false, wideExperience: false,
    analysis: { coverFrameTimesUs: [800_000] } },
  { assetId: 'clean', sourceName: 'S2_全景_无人出镜.mp4', wide: true, analysis: { coverFrameTimesUs: [400_000] } },
] });
assert.deepEqual(withModel.candidates.map(c => [c.assetId, c.timeUs]), [['clean', 400_000], ['model', 800_000]]);
assert.match(withModel.candidates[1]!.reason, /降权/);

const [overall, experience, usage, single, overallVoice, voiceClip] = ranked.candidates;
assert.equal(overall?.timeUs, 400_000, '使用已有分析的封面建议帧，不拿零帧或 40% 当建议');
assert.equal(overall?.available, true);
assert.deepEqual([overall?.wide, overall?.wideExperience], [true, false]);
assert.match(overall?.reason ?? '', /整体外观/);
assert.match(overall?.reason ?? '', /全景优先/);
assert.equal(experience?.available, true);
assert.equal(experience?.timeUs, 250_000);
assert.deepEqual([experience?.wide, experience?.wideExperience], [false, true]);
assert.match(experience?.reason ?? '', /全景体验/);
assert.match(usage?.reason ?? '', /当前成片使用/);
assert.equal(usage?.timeUs, 300_000);
assert.match(single?.reason ?? '', /单人／人物使用标注，降权/);
assert.match(overallVoice?.reason ?? '', /口播素材，降权/);
assert.match(voiceClip?.reason ?? '', /口播素材，降权/);
assert.equal(ranked.unavailableReason, null);
assert.deepEqual(pool, originalPool, '推荐不得改写冻结素材池或选中任何封面');

// 无分析、无建议帧、非正/越界/非整数帧都不猜时间。
const unavailablePool = [
  {
    assetId: 'no-analysis', displayName: '无分析', wide: true, wideExperience: false,
    available: true, excluded: false, analysis: null,
  },
  {
    assetId: 'no-frames', displayName: '无帧', wide: true, wideExperience: false,
    available: true, excluded: false, analysis: { description: '整体外观', durationUs: 6_000_000, coverFrameTimesUs: [0, -1, 7_000_000, 1.5] },
  },
  {
    assetId: 'excluded', displayName: '已排除', wide: true, wideExperience: false,
    available: true, excluded: true, analysis: { description: '整体外观', durationUs: 6_000_000, coverFrameTimesUs: [400_000] },
  },
  {
    assetId: 'offline', displayName: '原片离线', wide: true, wideExperience: false,
    available: false, excluded: false, analysis: { description: '整体外观', durationUs: 6_000_000, coverFrameTimesUs: [500_000] },
  },
];
const missing = recommendCoverCandidates({ pool: unavailablePool, clips: [] });
assert(missing.candidates.every(candidate => candidate.available === false));
assert.equal(missing.candidates.find(candidate => candidate.assetId === 'no-analysis')?.timeUs, null);
assert.match(missing.candidates.find(candidate => candidate.assetId === 'no-analysis')?.unavailableReason ?? '', /缺少画面分析/);
assert.equal(missing.candidates.find(candidate => candidate.assetId === 'no-frames')?.timeUs, null);
assert.match(missing.candidates.find(candidate => candidate.assetId === 'no-frames')?.unavailableReason ?? '', /没有可用的封面建议帧/);
assert.match(missing.candidates.find(candidate => candidate.assetId === 'excluded')?.unavailableReason ?? '', /排除/);
assert.match(missing.candidates.find(candidate => candidate.assetId === 'offline')?.unavailableReason ?? '', /不可用/);
assert.match(missing.unavailableReason ?? '', /^暂无可靠推荐：/);
assert.match(missing.unavailableReason ?? '', /缺少画面分析/);
assert.match(missing.unavailableReason ?? '', /没有可用的封面建议帧/);

const none = recommendCoverCandidates({
  pool: [{ assetId: 'plain', displayName: '普通素材.mp4', wide: false, wideExperience: false, available: true, excluded: false, analysis: { coverFrameTimesUs: [100_000] } }],
});
assert.deepEqual(none.candidates, []);
assert.match(none.unavailableReason ?? '', /没有全景素材或已在成片中使用过的镜头/);
const empty = recommendCoverCandidates({ pool: [] });
assert.deepEqual(empty.candidates, []);
assert.match(empty.unavailableReason ?? '', /素材池为空/);

// 同样输入重复调用顺序稳定；同权按冻结池顺序，不依赖签名的随机抽取。
const replay = recommendCoverCandidates({ pool: structuredClone(pool), clips: structuredClone(clips) });
assert.deepEqual(replay, ranked);
assert.deepEqual(recommendCoverCandidates({ pool, clips }), ranked);

// 默认选法回归：旧逻辑仍需遵守宽景/整体外观优先、planId 哈希索引与 legacy 40% 兜底，
// 而推荐列表不会把兜底当作可靠时间。
const defaultInput = {
  bindings: [
    { assetId: 'a', sourceName: 'S1_整体外观_无人出镜.mp4', logicalCode: 'S1' },
    { assetId: 'b', sourceName: 'S2_整体外观_无人出镜.mp4', logicalCode: 'S2' },
    { assetId: 'c', sourceName: 'G1_普通展示.mp4', logicalCode: 'G1' },
  ],
  notes: [
    { source: { assetId: 'a' }, analysis: { description: '整体外观', durationUs: 6_000_000, coverFrameTimesUs: [0, 300_000] } },
    { source: { assetId: 'b' }, analysis: { description: '整体外观', durationUs: 5_000_000, coverFrameTimesUs: [] } },
    { source: { assetId: 'c' }, analysis: { description: '细节', durationUs: 4_000_000, coverFrameTimesUs: [200_000] } },
  ],
  clips: [
    { assetId: 'a', logicalCode: 'S1', sourceInUs: 0, sourceOutUs: 2_000_000, hasSourceSpeech: false },
  ],
};
assert.deepEqual(pickDefaultCover(defaultInput, () => 0), { assetId: 'a', timeUs: 300_000 });
assert.deepEqual(pickDefaultCover(defaultInput, () => 1), { assetId: 'b', timeUs: 2_000_000 }, '默认选法保留旧 40% 兜底，不改变既有封面选择');
assert.equal(
  recommendCoverCandidates({ pool: [{ assetId: 'b', displayName: 'S2_整体外观_无人出镜.mp4', logicalCode: 'S2', wide: true, wideExperience: false, available: true, excluded: false, analysis: { description: '整体外观', durationUs: 5_000_000, coverFrameTimesUs: [] } }] })
    .candidates[0]?.timeUs,
  null,
  '同一素材在没有建议帧时只能给 null 与不可用原因',
);
const fallbackDefault = {
  bindings: [
    { assetId: 'voice', sourceName: 'VO1_口播.mp4', logicalCode: 'VO1' },
    { assetId: 'wide', sourceName: 'S3_普通展示.mp4', logicalCode: 'S3' },
  ],
  notes: [],
  clips: [
    { assetId: 'voice', logicalCode: 'VO1', sourceInUs: 0, sourceOutUs: 2_000_000, hasSourceSpeech: true },
    { assetId: 'wide', logicalCode: 'S3', sourceInUs: 1_000_000, sourceOutUs: 3_000_000, hasSourceSpeech: false },
  ],
};
assert.deepEqual(pickDefaultCover(fallbackDefault, () => 99), { assetId: 'wide', timeUs: 1_800_000 });
assert.equal(pickDefaultCover({ bindings: [], notes: [], clips: [] }, () => 0), null);
assert.equal(
  recommendCoverCandidates({ pool: [], clips: fallbackDefault.clips }).candidates.length,
  0,
  '时间轴使用情况本身不能从空素材池凭空造封面',
);

console.log('cover recommendation pure tests passed');
