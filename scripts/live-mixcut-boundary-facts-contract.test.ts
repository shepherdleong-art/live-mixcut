import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  AUTOMATIC_VIDEO_BOUNDARY_METHOD,
  LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD,
  readAutomaticVideoBoundaryFacts,
  readStoredVideoEffectiveBoundary,
  readStoredVideoBoundaryVersion,
  type VideoAutomaticBoundaryFacts,
  videoBoundaryAudioLabel,
} from '../lib/media-core/effective-boundary-policy.ts';
import {
  VIDEO_BOUNDARY_ANALYSIS_METHOD, videoEffectiveUsableRanges,
  type VideoContentAnalysis, type VideoEffectiveBoundary,
} from '../lib/media-core/adapters/video-analysis.ts';
import {
  boundaryBindingInputMismatches, boundaryVoiceSourceMatches,
} from '../lib/live-mixcut/formula/boundary-inputs.ts';
import {
  CURRENT_LUNA_FINAL_METHOD,
  isCurrentLunaFinalMethod,
} from '../lib/media-core/luna-boundary/final-method.ts';

const US = 1_000_000;

const facts: VideoAutomaticBoundaryFacts = {
  method: LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD,
  status: 'complete',
  route: 'non_speech_visual_inset',
  durationUs: 8 * US,
  coarseLocation: {
    status: 'complete',
    method: 'luna-coarse/1',
    rangeUs: { startUs: 200_000, endUs: 7_900_000 },
    reference: { kind: 'coarse_location', method: 'luna-coarse/1', cacheKey: 'coarse-s01' },
    message: null,
  },
  startReview: {
    status: 'complete',
    method: 'luna-edge-review/1',
    windowUs: { startUs: 0, endUs: 2_000_000 },
    endpointUs: 0,
    reference: { kind: 'start_review', method: 'luna-edge-review/1', cacheKey: 'start-s01' },
    message: null,
  },
  endReview: {
    status: 'complete',
    method: 'luna-edge-review/1',
    windowUs: { startUs: 6_300_000, endUs: 8_000_000 },
    endpointUs: 7_800_000,
    reference: { kind: 'end_review', method: 'luna-edge-review/1', cacheKey: 'end-s01' },
    message: null,
  },
  reviewedRangeUs: { startUs: 0, endUs: 7_800_000 },
  asr: {
    status: 'not_applicable',
    reference: null,
    wordRangeUs: null,
    cleaned: null,
    message: null,
  },
  commands: {
    start: null,
    end: null,
  },
  edges: {
    start: {
      source: 'visual_review_inset',
      status: 'resolved',
      basisUs: 0,
      offsetUs: US,
      finalUs: US,
      reference: { kind: 'start_review', method: 'luna-edge-review/1', cacheKey: 'start-s01' },
      reason: '按画面复核入点向内保留一秒',
    },
    end: {
      source: 'visual_review_inset',
      status: 'resolved',
      basisUs: 7_800_000,
      offsetUs: -US,
      finalUs: 6_800_000,
      reference: { kind: 'end_review', method: 'luna-edge-review/1', cacheKey: 'end-s01' },
      reason: '按画面复核出点向内保留一秒',
    },
  },
  finalRangeUs: { startUs: US, endUs: 6_800_000 },
  renderRangeUs: { startUs: US, endUs: 6_800_000 },
  audio: {
    status: 'no_audio_stream',
    checked: false,
    reference: null,
    message: '没有音轨，不调用 ASR',
  },
  pendingReasons: [],
  warnings: [],
  failure: null,
  cacheIdentity: {
    method: CURRENT_LUNA_FINAL_METHOD,
    projectTaskScope: 'project:p/batch:b',
    contentFingerprint: 'content-s01',
    videoStream: {
      startUs: 0,
      endUs: 8 * US,
      durationUs: 8 * US,
      frameRate: null,
      variableFrameRate: null,
    },
    provider: { id: 'luna', model: 'gpt-5-6-luna-standard', executionScope: 'hosted' },
    methods: {
      coarse: 'luna-coarse/1',
      startReview: 'luna-edge-review/1',
      endReview: 'luna-edge-review/1',
      prompt: 'luna-boundary-prompt/1',
      sampling: 'boundary-sampling/1',
      motion: 'boundary-motion/1',
      parser: 'boundary-parser/1',
      asr: null,
    },
  },
  bindingInputs: {
    method: 'automatic-boundary-inputs/1',
    speechType: 'non_speech',
    speechTypeSource: 'vision_observation',
    plannedLine: null,
    asrCleaningMethod: null,
    manualRangeRevision: null,
  },
};

const serialized = JSON.stringify({ automaticFacts: facts, startUs: US, endUs: 6_800_000 });
const decoded = readStoredVideoEffectiveBoundary(JSON.parse(serialized));
assert(decoded);
assert.deepEqual(decoded.automaticFacts?.reviewedRangeUs, facts.reviewedRangeUs);
assert.deepEqual(decoded.automaticFacts?.finalRangeUs, facts.finalRangeUs);
assert.deepEqual(videoEffectiveUsableRanges(decoded), [{ startUs: US, endUs: 6_800_000, qualityScore: 1 }]);
assert.deepEqual(readAutomaticVideoBoundaryFacts(facts).issues, []);
assert.equal(readStoredVideoBoundaryVersion(facts), 'luna_boundary_facts');
assert.equal(CURRENT_LUNA_FINAL_METHOD, 'formula-luna-binding-final/7');
assert.equal(isCurrentLunaFinalMethod(CURRENT_LUNA_FINAL_METHOD), true);
assert.equal(isCurrentLunaFinalMethod('filming-commands/1'), false);
assert.equal(isCurrentLunaFinalMethod('legacy-visual/1'), false);

// 解析端允许 5 毫秒取整余量（秒 → 微秒），回读校验必须用同一余量；
// 真实批次 3 的 M98 就是因为这里不一致被判成「待处理」。
{
  const withTail = (endUs: number): VideoAutomaticBoundaryFacts => ({
    ...facts,
    endReview: {
      ...facts.endReview,
      uncertaintyUs: { startUs: 7_000_000, endUs },
    },
  });
  assert.deepEqual(readAutomaticVideoBoundaryFacts(withTail(facts.durationUs + 5_000)).issues, [],
    '5 毫秒取整余量内的不确定区间仍应可用');
  assert.deepEqual(readAutomaticVideoBoundaryFacts(withTail(facts.durationUs + 333)).issues, [],
    '真实批次里多出的 333 微秒不应把素材判成待处理');
  assert(readAutomaticVideoBoundaryFacts(withTail(facts.durationUs + 5_001)).issues
    .some(issue => issue.includes('uncertaintyUs超出素材时长')),
  '明显越过真实时长的区间仍然拒绝');
}

assert.equal(boundaryVoiceSourceMatches('audio', 'vision_audio'), false,
  'ASR-only evidence and visual-plus-ASR evidence are not interchangeable');
assert.equal(boundaryVoiceSourceMatches('legacy_code', 'planned_line'), true,
  'old collapsed planned-line facts remain readable without a false stale warning');
const sourceChanged = structuredClone(facts);
sourceChanged.bindingInputs.speechType = 'speech';
sourceChanged.bindingInputs.speechTypeSource = 'audio';
assert(boundaryBindingInputMismatches(sourceChanged, {
  speechType: 'speech',
  speechTypeSource: 'vision_audio',
  plannedLine: null,
  asrReference: null,
  manualRangeRevision: null,
}).some(reason => /口播身份已变化/.test(reason)),
'changing from audio-only to vision_audio evidence must invalidate the decision');

const reread = readStoredVideoEffectiveBoundary(JSON.parse(JSON.stringify(decoded)));
assert.deepEqual(videoEffectiveUsableRanges(reread), [{ startUs: US, endUs: 6_800_000, qualityScore: 1 }],
  '重复序列化与读取不能再次内缩');

const cloneFacts = (): VideoAutomaticBoundaryFacts => structuredClone(facts);
const stored = (value: VideoAutomaticBoundaryFacts) => ({
  automaticFacts: value,
  startUs: value.renderRangeUs?.startUs ?? null,
  endUs: value.renderRangeUs?.endUs ?? null,
});
for (const staleMethod of ['formula-luna-binding-final/1', 'formula-luna-binding-final/2', 'formula-luna-binding-final/3', 'formula-luna-binding-final/4', 'formula-luna-binding-final/5', 'formula-luna-binding-final/6']) {
  assert.equal(isCurrentLunaFinalMethod(staleMethod), false);
  const stale = structuredClone(facts);
  stale.cacheIdentity.method = staleMethod;
  const staleRead = readStoredVideoEffectiveBoundary(stored(stale));
  assert.equal(staleRead?.status, 'incomplete', `${staleMethod} must not read as a current complete boundary`);
  assert.deepEqual(videoEffectiveUsableRanges(staleRead), [], `${staleMethod} must not provide a render range`);
  assert.equal(staleRead?.automaticFacts?.cacheIdentity.method, staleMethod,
    'historical Luna stage facts remain available for audit');
}

const speech = cloneFacts();
speech.route = 'speech_asr';
speech.coarseLocation = { status: 'not_required', method: null, rangeUs: null, reference: null, message: null };
speech.startReview = { status: 'not_required', method: null, windowUs: null, endpointUs: null, reference: null, message: null };
speech.endReview = { status: 'not_required', method: null, windowUs: null, endpointUs: null, reference: null, message: null };
speech.asr = {
  status: 'complete',
  reference: { kind: 'asr', method: 'source-speech/1', cacheKey: 'asr-s05' },
  wordRangeUs: { startUs: 2_710_000, endUs: 6_110_000 },
  cleaned: {
    text: '实际台词', wordRangeUs: { startUs: 2_710_000, endUs: 6_110_000 },
    removedHead: ['3 2 1 action'], removedTail: [], headCutEndUs: 2_700_000, tailCutStartUs: null,
  },
  message: null,
};
speech.reviewedRangeUs = { startUs: 2_710_000, endUs: 6_110_000 };
speech.commands = { start: null, end: null };
speech.edges.start = {
  source: 'asr_cleaned', status: 'resolved', basisUs: 2_710_000, offsetUs: 500_000, finalUs: 2_210_000,
  reference: speech.asr.reference, reason: '台词起点前留 0.5 秒开场气口',
};
speech.edges.end = {
  source: 'asr_cleaned', status: 'resolved', basisUs: 6_110_000, offsetUs: -200_000, finalUs: 6_310_000,
  reference: speech.asr.reference, reason: '台词终点后留 0.2 秒',
};
speech.finalRangeUs = { startUs: 2_210_000, endUs: 6_310_000 };
speech.renderRangeUs = { startUs: 2_240_000, endUs: 6_280_000 };
speech.bindingInputs = { ...speech.bindingInputs, speechType: 'speech', plannedLine: '计划台词', asrCleaningMethod: 'source-speech-clean/1' };
assert.deepEqual(readAutomaticVideoBoundaryFacts(stored(speech)).issues, []);
const speechRead = readStoredVideoEffectiveBoundary(stored(speech));
assert.deepEqual(speechRead?.automaticFacts?.finalRangeUs, { startUs: 2_210_000, endUs: 6_310_000 },
  '冻结 ASR 决策值保持不变');
assert.deepEqual(videoEffectiveUsableRanges(speechRead), [{ startUs: 2_240_000, endUs: 6_280_000, qualityScore: 1 }],
  '实际取用向内对齐到完整 25 fps 帧');
assert.equal(speechRead?.automaticFacts?.edges.start.source, 'asr_cleaned');
assert.equal(speechRead?.automaticFacts?.edges.end.source, 'asr_cleaned');

const commands = cloneFacts();
commands.route = 'non_speech_commands';
commands.durationUs = 10 * US;
commands.cacheIdentity.videoStream = {
  startUs: 0, endUs: 10 * US, durationUs: 10 * US, frameRate: null, variableFrameRate: null,
};
commands.coarseLocation = { status: 'not_required', method: null, rangeUs: null, reference: null, message: null };
commands.startReview = { status: 'not_required', method: null, windowUs: null, endpointUs: null, reference: null, message: null };
commands.endReview = { status: 'not_required', method: null, windowUs: null, endpointUs: null, reference: null, message: null };
commands.asr = { status: 'not_applicable', reference: null, wordRangeUs: null, cleaned: null, message: null };
commands.commands = {
  start: { text: '3 2 1 action', startUs: 1_000_000, endUs: 1_800_000,
    reference: { kind: 'filming_command', method: 'command/1', cacheKey: 'start-command' } },
  end: { text: 'OK cut', startUs: 8_400_000, endUs: 8_700_000,
    reference: { kind: 'filming_command', method: 'command/1', cacheKey: 'end-command' } },
};
commands.reviewedRangeUs = { startUs: 1_800_000, endUs: 8_400_000 };
commands.edges.start = {
  source: 'filming_command', status: 'resolved', basisUs: 1_800_000, offsetUs: 0, finalUs: 1_800_000,
  reference: commands.commands.start!.reference, reason: '开拍口令结束',
};
commands.edges.end = {
  source: 'filming_command', status: 'resolved', basisUs: 8_400_000, offsetUs: 0, finalUs: 8_400_000,
  reference: commands.commands.end!.reference, reason: '停拍口令开始',
};
commands.finalRangeUs = { startUs: 1_800_000, endUs: 8_400_000 };
commands.renderRangeUs = { startUs: 1_800_000, endUs: 8_400_000 };
assert.deepEqual(readAutomaticVideoBoundaryFacts(stored(commands)).issues, []);
const commandsRead = readStoredVideoEffectiveBoundary(stored(commands));
assert.deepEqual(videoEffectiveUsableRanges(commandsRead), [{ startUs: 1_800_000, endUs: 8_400_000, qualityScore: 1 }]);
assert.equal(commandsRead?.automaticFacts?.edges.start.offsetUs, 0);
assert.equal(commandsRead?.automaticFacts?.edges.end.offsetUs, 0);

const mixed = cloneFacts();
mixed.route = 'non_speech_mixed_commands';
mixed.asr = { status: 'not_applicable', reference: null, wordRangeUs: null, cleaned: null, message: null };
mixed.commands = {
  start: { text: 'action', startUs: 600_000, endUs: 1_800_000,
    reference: { kind: 'filming_command', method: 'command/1', cacheKey: 'mixed-start-command' } },
  end: null,
};
mixed.edges.start = {
  source: 'filming_command', status: 'resolved', basisUs: 1_800_000, offsetUs: 0, finalUs: 1_800_000,
  reference: mixed.commands.start!.reference, reason: '开拍口令结束',
};
mixed.reviewedRangeUs = { startUs: 1_800_000, endUs: 7_800_000 };
mixed.finalRangeUs = { startUs: 1_800_000, endUs: 6_800_000 };
mixed.renderRangeUs = { startUs: 1_800_000, endUs: 6_800_000 };
assert.deepEqual(readAutomaticVideoBoundaryFacts(stored(mixed)).issues, []);
const mixedRead = readStoredVideoEffectiveBoundary(stored(mixed));
assert.deepEqual(videoEffectiveUsableRanges(mixedRead), [{ startUs: 1_800_000, endUs: 6_800_000, qualityScore: 1 }]);
assert.deepEqual(
  [mixedRead?.automaticFacts?.edges.start.source, mixedRead?.automaticFacts?.edges.start.offsetUs],
  ['filming_command', 0],
);
assert.deepEqual(
  [mixedRead?.automaticFacts?.edges.end.source, mixedRead?.automaticFacts?.edges.end.offsetUs],
  ['visual_review_inset', -US],
);

const pending = cloneFacts();
pending.status = 'needs_evidence';
pending.finalRangeUs = null;
pending.renderRangeUs = null;
pending.pendingReasons = ['ASR 词级时间缺失'];
const pendingRead = readStoredVideoEffectiveBoundary(stored(pending));
assert.equal(pendingRead?.status, 'incomplete');
assert.deepEqual(videoEffectiveUsableRanges(pendingRead), [], '待补证据不能落成完整片段');
assert.equal(pendingRead?.automaticFacts?.status, 'needs_evidence');

const short = cloneFacts();
short.status = 'needs_manual';
short.finalRangeUs = null;
short.renderRangeUs = null;
short.pendingReasons = ['不足 13 个完整输出帧'];
const shortRead = readStoredVideoEffectiveBoundary(stored(short));
assert.equal(shortRead?.status, 'incomplete');
assert.deepEqual(videoEffectiveUsableRanges(shortRead), [], '短片段不能回退整段');
assert.deepEqual(shortRead?.automaticFacts?.pendingReasons, ['不足 13 个完整输出帧']);

const failed = cloneFacts();
failed.status = 'failed';
failed.finalRangeUs = null;
failed.renderRangeUs = null;
failed.failure = { stage: 'end_review', code: 'provider_timeout', message: '出点复核超时' };
const failedRead = readStoredVideoEffectiveBoundary(stored(failed));
assert.equal(failedRead?.status, 'incomplete');
assert.deepEqual(videoEffectiveUsableRanges(failedRead), []);
assert.equal(failedRead?.automaticFacts?.failure?.code, 'provider_timeout');

const visualWithUnconfirmedAudio = cloneFacts();
visualWithUnconfirmedAudio.audio = {
  status: 'failed', checked: false, reference: null, message: '声音检查失败，视觉边界保留，可重试',
};
const unconfirmedRead = readStoredVideoEffectiveBoundary(stored(visualWithUnconfirmedAudio));
assert.equal(unconfirmedRead?.status, 'automatic', '声音失败可与完整视觉边界并存');
assert.equal(unconfirmedRead?.automaticFacts?.audio.status, 'failed');
assert.match(videoBoundaryAudioLabel(unconfirmedRead!), /声音检查失败/);

const missingFinal = cloneFacts();
missingFinal.finalRangeUs = null;
assert(readAutomaticVideoBoundaryFacts(stored(missingFinal)).issues.some(issue => issue.includes('缺少 finalRangeUs')));
assert.equal(readStoredVideoEffectiveBoundary(stored(missingFinal))?.status, 'incomplete');

const missingRender = cloneFacts();
missingRender.renderRangeUs = null;
assert(readAutomaticVideoBoundaryFacts(stored(missingRender)).issues.some(issue => issue.includes('缺少 renderRangeUs')));
assert.equal(readStoredVideoEffectiveBoundary(stored(missingRender))?.status, 'incomplete');

const misalignedRender = cloneFacts();
misalignedRender.renderRangeUs = { startUs: 1_001_000, endUs: 6_800_000 };
assert(readAutomaticVideoBoundaryFacts(stored(misalignedRender)).issues.some(issue => issue.includes('renderRangeUs')));
assert.equal(readStoredVideoEffectiveBoundary(stored(misalignedRender))?.status, 'incomplete');

const invalid = cloneFacts();
invalid.finalRangeUs = { startUs: 5_000_000, endUs: 4_000_000 };
assert(readAutomaticVideoBoundaryFacts(stored(invalid)).issues.some(issue => issue.includes('finalRangeUs')));
assert.equal(readStoredVideoEffectiveBoundary(stored(invalid))?.status, 'incomplete', '非法事实不能读成完整范围');
const invalidEmbedded = { ...stored(facts), automaticFacts: invalid };
assert.deepEqual(videoEffectiveUsableRanges(invalidEmbedded as VideoEffectiveBoundary), [],
  '底层取段也不能绕过非法新事实');

const outOfBounds = cloneFacts();
outOfBounds.finalRangeUs = { startUs: US, endUs: 9 * US };
outOfBounds.renderRangeUs = { startUs: US, endUs: 9 * US };
outOfBounds.edges.end = { ...outOfBounds.edges.end, finalUs: 9 * US, basisUs: 10 * US };
assert(readAutomaticVideoBoundaryFacts(stored(outOfBounds)).issues.some(issue => issue.includes('超出素材时长')));
assert.equal(readStoredVideoEffectiveBoundary(stored(outOfBounds))?.status, 'incomplete');

const wrongOffset = cloneFacts();
wrongOffset.edges.start = { ...wrongOffset.edges.start, offsetUs: 0 };
assert(readAutomaticVideoBoundaryFacts(stored(wrongOffset)).issues.some(issue => issue.includes('偏移')));

const missingEdgeReference = cloneFacts();
missingEdgeReference.edges.end = { ...missingEdgeReference.edges.end, reference: null };
assert(readAutomaticVideoBoundaryFacts(stored(missingEdgeReference)).issues.some(issue => issue.includes('证据引用')));

const missingMixedCommand = cloneFacts();
missingMixedCommand.route = 'non_speech_mixed_commands';
missingMixedCommand.asr = { status: 'not_applicable', reference: null, wordRangeUs: null, cleaned: null, message: null };
missingMixedCommand.commands = { start: null, end: null };
missingMixedCommand.edges.start = {
  source: 'filming_command', status: 'resolved', basisUs: 1_800_000, offsetUs: 0, finalUs: 1_800_000,
  reference: { kind: 'filming_command', method: 'command/1', cacheKey: 'missing-command' }, reason: '声称有开拍口令',
};
missingMixedCommand.reviewedRangeUs = { startUs: 1_800_000, endUs: 7_800_000 };
missingMixedCommand.finalRangeUs = { startUs: 1_800_000, endUs: 6_800_000 };
missingMixedCommand.renderRangeUs = { startUs: 1_800_000, endUs: 6_800_000 };
assert(readAutomaticVideoBoundaryFacts(stored(missingMixedCommand)).issues.some(issue => issue.includes('口令事实')));

const mismatched = { ...stored(facts), endUs: 7_800_000 };
assert.equal(readStoredVideoEffectiveBoundary(mismatched)?.status, 'incomplete', '顶层范围不能与事实各走一套');

const legacyVisual = {
  status: 'model_entire', startUs: 0, endUs: 8 * US, raw: { kind: 'entire' }, corrections: [],
  evidence: { startReason: '旧画面判断', endReason: '旧画面判断', startEvidence: [], endEvidence: [],
    usedAudioEvidence: false, reviewed: false },
};
assert.equal(readStoredVideoBoundaryVersion(legacyVisual), 'legacy_visual');
assert.deepEqual(videoEffectiveUsableRanges(readStoredVideoEffectiveBoundary(legacyVisual)),
  [{ startUs: 0, endUs: 8 * US, qualityScore: 1 }], '旧视觉记录保持原值');
assert.equal(readAutomaticVideoBoundaryFacts(legacyVisual).facts, null, '旧视觉记录不能冒充 Luna 事实');

const legacyCommands = {
  ...legacyVisual, status: 'automatic', startUs: US, endUs: 7 * US,
  policy: {
    method: AUTOMATIC_VIDEO_BOUNDARY_METHOD, defaultTrimUs: US, audioStatus: 'transcribed',
    startSource: 'command', endSource: 'command',
    startCommand: { text: 'action', startUs: 0, endUs: US },
    endCommand: { text: 'cut', startUs: 7 * US, endUs: 7_200_000 },
  },
};
assert.equal(readStoredVideoBoundaryVersion(legacyCommands), 'legacy_filming_commands');
const legacyCommandsRead = readStoredVideoEffectiveBoundary(legacyCommands);
assert.deepEqual(videoEffectiveUsableRanges(legacyCommandsRead), [{ startUs: US, endUs: 7 * US, qualityScore: 1 }]);
assert.equal(legacyCommandsRead?.policy?.method, AUTOMATIC_VIDEO_BOUNDARY_METHOD);
assert.equal(legacyCommandsRead?.automaticFacts, undefined, '旧口令策略不自动升级为新事实');

const policyWithoutMethod = {
  ...legacyVisual, status: 'automatic', startUs: US, endUs: 7 * US,
  policy: { ...legacyCommands.policy, method: undefined },
};
assert.equal(readStoredVideoBoundaryVersion(policyWithoutMethod), 'unknown');
assert.equal(readStoredVideoEffectiveBoundary(policyWithoutMethod)?.status, 'incomplete',
  '仅凭存在 policy 不能判定为旧口令版本');
assert.deepEqual(videoEffectiveUsableRanges(readStoredVideoEffectiveBoundary(policyWithoutMethod)), []);

const futurePolicy = { ...legacyCommands, policy: { ...legacyCommands.policy, method: 'filming-commands/2' } };
assert.equal(readStoredVideoBoundaryVersion(futurePolicy), 'unknown');
assert.equal(readStoredVideoEffectiveBoundary(futurePolicy)?.status, 'incomplete', '未知策略版本不能静默沿用');

assert.deepEqual(videoEffectiveUsableRanges(readStoredVideoEffectiveBoundary({})), [], '空记录不能成为全片');
assert.equal(readStoredVideoEffectiveBoundary(null), null);

const otherBinding = cloneFacts();
otherBinding.bindingInputs = { ...otherBinding.bindingInputs, plannedLine: '另一条绑定的计划台词', manualRangeRevision: 7 };
const firstBindingRead = readStoredVideoEffectiveBoundary(stored(facts));
const otherBindingRead = readStoredVideoEffectiveBoundary(stored(otherBinding));
assert.equal(firstBindingRead?.automaticFacts?.bindingInputs.plannedLine, null);
assert.equal(otherBindingRead?.automaticFacts?.bindingInputs.plannedLine, '另一条绑定的计划台词');
assert.deepEqual(videoEffectiveUsableRanges(firstBindingRead), videoEffectiveUsableRanges(otherBindingRead),
  '同内容可复用边界，但绑定输入分别保留');
assert.equal(readStoredVideoBoundaryVersion(stored(facts)), 'luna_boundary_facts');
assert.equal(LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD, 'luna-boundary-facts/1');

const db = new Database(':memory:');
try {
  db.exec(`CREATE TABLE live_mixcut_formula_material_analysis (
    id TEXT PRIMARY KEY,
    projectId TEXT NOT NULL,
    contentFingerprint TEXT NOT NULL,
    durationUs INTEGER NOT NULL,
    usableInUs INTEGER NOT NULL,
    usableOutUs INTEGER NOT NULL,
    description TEXT NOT NULL,
    providerId TEXT NOT NULL,
    providerName TEXT NOT NULL,
    model TEXT NOT NULL,
    analysisJson TEXT NOT NULL,
    analyzedAt TEXT NOT NULL,
    UNIQUE(projectId, contentFingerprint)
  )`);
  const { saveFormulaMaterialAnalysis, readFormulaMaterialAnalysis } =
    await import('../lib/live-mixcut/formula/material-analysis.ts');
  const provider = { id: 'fixture', name: '边界契约', model: 'fixture/1' };
  const analysisFor = (boundary: VideoContentAnalysis['boundary'], summary: string): VideoContentAnalysis => ({
    method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
    durationUs: 8 * US,
    summary,
    sellingPoints: [],
    semanticTags: [],
    qualityIssues: [],
    coverFrameTimesUs: [],
    scenes: [{ startUs: 0, endUs: 8 * US, description: summary, labels: [], qualityScore: 1 }],
    usableRanges: videoEffectiveUsableRanges(boundary),
    boundary,
  });

  const storedFactsBoundary = readStoredVideoEffectiveBoundary(stored(facts))!;
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: 'storage-valid', analysis: analysisFor(storedFactsBoundary, '有效新事实'), provider,
  });
  const saved = readFormulaMaterialAnalysis(db, 'p', 'storage-valid')!;
  assert.deepEqual([saved.usableInUs, saved.usableOutUs], [US, 6_800_000]);
  assert.deepEqual(saved.analysis.boundary?.automaticFacts?.reviewedRangeUs, facts.reviewedRangeUs);
  assert.deepEqual(saved.analysis.boundary?.automaticFacts?.finalRangeUs, facts.finalRangeUs);
  assert.deepEqual(saved.analysis.boundary?.automaticFacts?.renderRangeUs, facts.renderRangeUs);
  assert.deepEqual(videoEffectiveUsableRanges(saved.analysis.boundary),
    [{ startUs: US, endUs: 6_800_000, qualityScore: 1 }]);
  const readAgain = readFormulaMaterialAnalysis(db, 'p', 'storage-valid')!;
  assert.deepEqual([readAgain.usableInUs, readAgain.usableOutUs], [US, 6_800_000], '数据库回读不二次内缩');

  const badFactsBoundary = {
    status: 'automatic' as const,
    startUs: US,
    endUs: 6_800_000,
    evidence: {
      startReason: '伪造的顶层值', endReason: '伪造的顶层值', startEvidence: [], endEvidence: [],
      usedAudioEvidence: false, reviewed: false,
    },
    raw: null,
    corrections: [],
    automaticFacts: invalid,
  };
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: 'storage-invalid', analysis: analysisFor(badFactsBoundary, '非法新事实'), provider,
  });
  const bad = readFormulaMaterialAnalysis(db, 'p', 'storage-invalid')!;
  assert.equal(bad.analysis.boundary?.status, 'incomplete', '数据库读取必须校验新事实');
  assert.deepEqual([bad.usableInUs, bad.usableOutUs], [0, 0], '非法事实不能保留看似完整的顶层范围');
  assert.deepEqual(videoEffectiveUsableRanges(bad.analysis.boundary), []);

  const unknownPolicyBoundary = {
    ...legacyCommands,
    policy: { ...legacyCommands.policy, method: 'filming-commands/2' },
  };
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: 'storage-unknown-policy',
    analysis: analysisFor(unknownPolicyBoundary as unknown as VideoEffectiveBoundary, '未知策略版本'), provider,
  });
  const unknown = readFormulaMaterialAnalysis(db, 'p', 'storage-unknown-policy')!;
  assert.equal(unknown.analysis.boundary?.status, 'incomplete');
  assert.deepEqual([unknown.usableInUs, unknown.usableOutUs], [0, 0]);
} finally {
  db.close();
}

console.log('boundary facts contract: routes, fail-closed states, versions, storage and idempotent read passed');
