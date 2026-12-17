/**
 * 工单 01 · 合成重放夹具（去标识化）。
 *
 * 只保存合成事实和相对时间（原片微秒）。不含真实媒体、真实路径、真实用户库或凭据。
 * 合成模型编号、M 编号只在各自夹具内有效；夹具事实用于固定模型返回下重放配镜与排时间。
 */
export type MixcutSyntheticPlatform = '抖音' | '淘宝信息流' | '小红书' | '详情页';

export interface MixcutSyntheticAction {
  readonly label: string;
  readonly kind: 'discrete' | 'continuous';
  readonly seen: boolean;
  readonly startUs: number;
  readonly doneUs: number | null;
  readonly endUs: number;
}

export interface MixcutSyntheticMaterial {
  readonly code: string;
  readonly assetId: string;
  readonly fileName: string;
  readonly description: string;
  readonly sellingPoints: readonly string[];
  readonly actionLabels: readonly string[];
  readonly action: MixcutSyntheticAction | null;
  readonly durationUs: number;
  readonly usableInUs: number | null;
  readonly usableOutUs: number | null;
  readonly platforms: readonly MixcutSyntheticPlatform[];
  readonly voiceOver: boolean;
  readonly plannedLine: string | null;
  readonly speech: {
    readonly status: string;
    readonly text: string | null;
    readonly inUs: number | null;
    readonly outUs: number | null;
  } | null;
  readonly wide: boolean;
  readonly wideExperience: boolean;
  readonly folders: readonly string[];
  readonly disabled?: boolean;
  readonly excluded?: boolean;
  readonly available?: boolean;
}

export interface MixcutSyntheticScript {
  readonly key: string;
  readonly scriptNumber: string;
  readonly platform: MixcutSyntheticPlatform;
  readonly bodyText: string;
  readonly copies: number;
}

export interface MixcutSyntheticJudgmentCandidate {
  readonly code: string;
  readonly score: number;
  readonly subject?: string | null;
  readonly detail?: string | null;
  readonly action?: string | null;
  readonly moment?: string | null;
}

export interface MixcutSyntheticJudgmentLine {
  readonly lineIndex: number;
  readonly candidates: readonly MixcutSyntheticJudgmentCandidate[];
  readonly need?: {
    readonly subject?: string | null;
    readonly detail?: string | null;
    readonly action?: string | null;
  };
}

export interface MixcutSyntheticManualRules {
  readonly fixed?: ReadonlyArray<{ readonly lineIndex: number; readonly code: string; readonly assetId: string }>;
  readonly primary?: ReadonlyArray<{ readonly logicalCode: string; readonly assetId: string }>;
}

export interface MixcutSyntheticCase {
  readonly id: string;
  readonly title: string;
  readonly provenance: {
    readonly family: 'XQ15A' | 'RC005' | 'PS838' | 'synthetic';
    readonly recoverability: 'replayable' | 'unrecoverable';
    readonly note: string;
  };
  readonly voiceMode: 'mixed' | 'narration';
  readonly script: MixcutSyntheticScript;
  readonly materials: readonly MixcutSyntheticMaterial[];
  /** 固定模型返回：每句的候选与依据（合成）。 */
  readonly modelReturn: readonly MixcutSyntheticJudgmentLine[];
  /** 固定模型返回的错误模式：用于复现部分模型失败与重试。 */
  readonly modelFailure?: {
    readonly mode: 'timeout-once' | 'invalid-once' | 'always';
    readonly lineIndexes?: readonly number[];
  };
  readonly manualRules?: MixcutSyntheticManualRules;
  /** 每句配音的合成时长（秒）；缺省按字数估算。 */
  readonly narrationSeconds?: Readonly<Record<number, number>>;
  readonly expected: {
    readonly lineCodes: readonly (string | null)[];
    readonly statuses: readonly string[];
    readonly takeInUs?: Readonly<Record<number, number>>;
    readonly takeOutUs?: Readonly<Record<number, number>>;
    readonly lineGaps?: readonly { readonly lineIndex: number; readonly status: string }[];
    readonly reasonIncludes?: Readonly<Record<number, string>>;
  };
}

export const MIXCUT_SYNTHETIC_CASES: readonly MixcutSyntheticCase[] = [
  {
    id: 'xq15a-book-put',
    title: '绘本放书与取书分开：放书句不裁到取书',
    provenance: {
      family: 'XQ15A',
      recoverability: 'replayable',
      note: '合成事实按 12 月 17 日核对记录重建：旧版 M84 放书后接 M85 取书；本夹具以合成动作时段检查放书句能否选中放书时段。',
    },
    voiceMode: 'mixed',
    script: {
      key: 'xq15a-1',
      scriptNumber: '3',
      platform: '抖音',
      bodyText: '床头还能放绘本\n把绘本放上去\n明天再拿下来',
      copies: 1,
    },
    materials: [
      {
        code: 'M84',
        assetId: 'xq15a-m84',
        fileName: 'M84_中景_人物使用_绘本_抖快.mp4',
        description: '床头柜上，手把绘本放到位后松手',
        sellingPoints: ['床头还能放绘本'],
        actionLabels: ['把绘本放上去'],
        action: { label: '放绘本', kind: 'discrete', seen: true, startUs: 200_000, doneUs: 1_400_000, endUs: 1_700_000 },
        durationUs: 4_000_000,
        usableInUs: 0,
        usableOutUs: 4_000_000,
        platforms: ['抖音'],
        voiceOver: false,
        plannedLine: null,
        speech: null,
        wide: false,
        wideExperience: false,
        folders: ['seling_process'],
      },
      {
        code: 'M85',
        assetId: 'xq15a-m85',
        fileName: 'M85_中景_人物使用_取书_抖快.mp4',
        description: '手从床头柜把绘本拿走',
        sellingPoints: [],
        actionLabels: ['把绘本拿下来'],
        action: { label: '取绘本', kind: 'discrete', seen: true, startUs: 300_000, doneUs: 1_200_000, endUs: 1_500_000 },
        durationUs: 4_000_000,
        usableInUs: 0,
        usableOutUs: 4_000_000,
        platforms: ['抖音'],
        voiceOver: false,
        plannedLine: null,
        speech: null,
        wide: false,
        wideExperience: false,
        folders: ['seling_process'],
      },
    ],
    modelReturn: [
      {
        lineIndex: 0,
        need: { subject: '床头', detail: '绘本放置', action: null },
        candidates: [{ code: 'M84', score: 8, subject: '床头', detail: '绘本', action: null, moment: '把绘本放上去' }],
      },
      {
        lineIndex: 1,
        need: { subject: '绘本', detail: '放到位', action: '把绘本放上去' },
        candidates: [
          { code: 'M85', score: 9, subject: '绘本', detail: '手拿书', action: '把绘本放上去', moment: '把绘本拿下来' },
          { code: 'M84', score: 8, subject: '绘本', detail: '放到位', action: '把绘本放上去', moment: '把绘本放上去' },
        ],
      },
      {
        lineIndex: 2,
        need: { subject: '绘本', detail: '取书', action: '明天再拿下来' },
        candidates: [{ code: 'M85', score: 9, subject: '绘本', detail: '取书', action: '把绘本拿下来', moment: '把绘本拿下来' }],
      },
    ],
    expected: {
      // 改前基线：当前生产规则仍先按最高分排序，M85 的 9 分压过 M84 的 8 分。
      // 反向动作纠正留给工单 02；本夹具先锁定可重放的改前行为。
      lineCodes: ['M84', 'M85', 'M85'],
      statuses: ['matched', 'matched', 'matched'],
    },
  },
  {
    id: 'rc005-storage-before-after',
    title: '收纳前后分开：先保证位置和收纳状态，再避重',
    provenance: {
      family: 'RC005',
      recoverability: 'replayable',
      note: '合成事实按核对记录重建：M16 地面堆放与 M36 收纳后状态；主镜与补镜都不得拿错状态。',
    },
    voiceMode: 'narration',
    script: {
      key: 'rc005-1',
      scriptNumber: '3',
      platform: '抖音',
      bodyText: '被子行李箱堆在角落\n房间看起来整洁多了',
      copies: 1,
    },
    materials: [
      {
        code: 'M16',
        assetId: 'rc005-m16',
        fileName: 'M16_全景_空间-卧室_抖快.mp4',
        description: '地面角落堆着被子和行李箱',
        sellingPoints: ['被子行李箱堆在角落'],
        actionLabels: ['堆放在角落'],
        action: { label: '堆放', kind: 'continuous', seen: true, startUs: 0, doneUs: null, endUs: 3_000_000 },
        durationUs: 5_000_000,
        usableInUs: 0,
        usableOutUs: 5_000_000,
        platforms: ['抖音'],
        voiceOver: false,
        plannedLine: null,
        speech: null,
        wide: true,
        wideExperience: false,
        folders: ['selling_process'],
      },
      {
        code: 'M36',
        assetId: 'rc005-m36',
        fileName: 'M36_全景_空间-卧室_抖快.mp4',
        description: '被子和行李箱已经放进床箱，地面清空',
        sellingPoints: ['房间看起来整洁多了'],
        actionLabels: ['收纳进床箱'],
        action: { label: '收纳完成', kind: 'discrete', seen: true, startUs: 500_000, doneUs: 2_100_000, endUs: 2_400_000 },
        durationUs: 5_000_000,
        usableInUs: 0,
        usableOutUs: 5_000_000,
        platforms: ['抖音'],
        voiceOver: false,
        plannedLine: null,
        speech: null,
        wide: true,
        wideExperience: false,
        folders: ['selling_process'],
      },
    ],
    modelReturn: [
      {
        lineIndex: 0,
        need: { subject: '被子行李箱', detail: '堆在角落', action: null },
        candidates: [
          { code: 'M36', score: 8, subject: '房间', detail: '收纳完成', action: null, moment: '收纳进床箱后' },
          { code: 'M16', score: 8, subject: '被子行李箱', detail: '地面堆放', action: null, moment: '堆放在角落' },
        ],
      },
      {
        lineIndex: 1,
        need: { subject: '房间', detail: '整洁', action: null },
        candidates: [
          { code: 'M36', score: 8, subject: '房间', detail: '地面清空', action: null, moment: '收纳进床箱后' },
          { code: 'M16', score: 6, subject: '房间', detail: '堆放', action: null, moment: '堆放在角落' },
        ],
      },
    ],
    expected: {
      lineCodes: ['M16', 'M36'],
      statuses: ['matched', 'matched'],
    },
  },
  {
    id: 'ps838-magazine-direction',
    title: 'PS838 方向回归：取杂志与放杂志',
    provenance: {
      family: 'PS838',
      recoverability: 'unrecoverable',
      note: 'PS838 独立版 3 条导出在本机没有关联逐句配镜记录，不能还原原始候选与分数；本夹具只做合成方向回归，不计入模型错配率。',
    },
    voiceMode: 'mixed',
    script: {
      key: 'ps838-1',
      scriptNumber: '1',
      platform: '抖音',
      bodyText: '把杂志放上茶几\n再把杂志拿起来',
      copies: 1,
    },
    materials: [
      {
        code: 'M29',
        assetId: 'ps838-m29',
        fileName: 'M29_近景_人物使用_杂志_抖快.mp4',
        description: '手把杂志放到茶几上',
        sellingPoints: [],
        actionLabels: ['放杂志'],
        action: { label: '放杂志', kind: 'discrete', seen: true, startUs: 200_000, doneUs: 1_100_000, endUs: 1_400_000 },
        durationUs: 3_000_000,
        usableInUs: 0,
        usableOutUs: 3_000_000,
        platforms: ['抖音'],
        voiceOver: false,
        plannedLine: null,
        speech: null,
        wide: false,
        wideExperience: false,
        folders: ['selling_process'],
      },
      {
        code: 'M28',
        assetId: 'ps838-m28',
        fileName: 'M28_近景_人物使用_杂志_抖快.mp4',
        description: '手从茶几拿起杂志',
        sellingPoints: [],
        actionLabels: ['取杂志'],
        action: { label: '取杂志', kind: 'discrete', seen: true, startUs: 300_000, doneUs: 1_200_000, endUs: 1_500_000 },
        durationUs: 3_000_000,
        usableInUs: 0,
        usableOutUs: 3_000_000,
        platforms: ['抖音'],
        voiceOver: false,
        plannedLine: null,
        speech: null,
        wide: false,
        wideExperience: false,
        folders: ['selling_process'],
      },
    ],
    modelReturn: [
      {
        lineIndex: 0,
        need: { subject: '杂志', detail: '放到茶几', action: '把杂志放上茶几' },
        candidates: [
          { code: 'M28', score: 9, subject: '杂志', detail: '拿起', action: '把杂志放上茶几', moment: '取杂志' },
          { code: 'M29', score: 8, subject: '杂志', detail: '放下', action: '把杂志放上茶几', moment: '放杂志' },
        ],
      },
      {
        lineIndex: 1,
        need: { subject: '杂志', detail: '拿起', action: '再把杂志拿起来' },
        candidates: [
          { code: 'M28', score: 9, subject: '杂志', detail: '拿起', action: '再把杂志拿起来', moment: '取杂志' },
          { code: 'M29', score: 8, subject: '杂志', detail: '放下', action: '再把杂志拿起来', moment: '放杂志' },
        ],
      },
    ],
    expected: {
      // 改前基线：当前生产规则没有把模型写的 moment 当动作方向硬校验。
      lineCodes: ['M28', 'M29'],
      statuses: ['matched', 'matched'],
    },
  },
  {
    id: 'manual-binding-invalid',
    title: '人工绑定失效：不拿同号或别的候选顶上',
    provenance: {
      family: 'XQ15A',
      recoverability: 'replayable',
      note: '合成人工绑定与废片事实；人工指定原片失效时该句留缺口。',
    },
    voiceMode: 'mixed',
    script: {
      key: 'manual-1',
      scriptNumber: '21',
      platform: '抖音',
      bodyText: '这个皮面纹理很细\n同样的户型更显大',
      copies: 1,
    },
    materials: [
      {
        code: 'M24',
        assetId: 'manual-m24',
        fileName: 'M24_近景_材质-牛皮_抖快.mp4',
        description: '皮面纹理近景',
        sellingPoints: ['皮面纹理很细'],
        actionLabels: [],
        action: null,
        durationUs: 3_000_000,
        usableInUs: 0,
        usableOutUs: 3_000_000,
        platforms: ['抖音'],
        voiceOver: false,
        plannedLine: null,
        speech: null,
        wide: false,
        wideExperience: false,
        folders: [],
        disabled: true,
      },
      {
        code: 'M12',
        assetId: 'manual-m12',
        fileName: 'M12_全景_空间-客厅_抖快.mp4',
        description: '空沙发客厅全景',
        sellingPoints: ['同样的户型更显大'],
        actionLabels: [],
        action: null,
        durationUs: 3_000_000,
        usableInUs: 0,
        usableOutUs: 3_000_000,
        platforms: ['抖音'],
        voiceOver: false,
        plannedLine: null,
        speech: null,
        wide: true,
        wideExperience: false,
        folders: [],
      },
    ],
    modelReturn: [
      {
        lineIndex: 0,
        need: { subject: '皮面', detail: '纹理', action: null },
        candidates: [
          { code: 'M24', score: 9, subject: '皮面', detail: '纹理', action: null, moment: null },
          { code: 'M12', score: 8, subject: '客厅', detail: null, action: null, moment: null },
        ],
      },
      {
        lineIndex: 1,
        need: { subject: '户型', detail: '显大', action: null },
        candidates: [{ code: 'M12', score: 8, subject: '户型', detail: '显大', action: null, moment: null }],
      },
    ],
    manualRules: {
      fixed: [{ lineIndex: 0, code: 'M24', assetId: 'manual-m24' }],
    },
    expected: {
      lineCodes: [null, 'M12'],
      statuses: ['no_candidate', 'matched'],
      reasonIncludes: { 0: '人工指定' },
    },
  },
  {
    id: 'no-candidate-gap',
    title: '无候选：该句留缺口，不拿无关全景填空',
    provenance: {
      family: 'XQ15A',
      recoverability: 'replayable',
      note: '合成无候选事实；验证缺口句保留句位与原因。',
    },
    voiceMode: 'mixed',
    script: {
      key: 'gap-1',
      scriptNumber: '18',
      platform: '抖音',
      bodyText: '这个皮面纹理很细\n这里有一个特别的开场动作',
      copies: 1,
    },
    materials: [
      {
        code: 'M24',
        assetId: 'gap-m24',
        fileName: 'M24_近景_材质-牛皮_抖快.mp4',
        description: '皮面纹理近景',
        sellingPoints: ['皮面纹理很细'],
        actionLabels: [],
        action: null,
        durationUs: 3_000_000,
        usableInUs: 0,
        usableOutUs: 3_000_000,
        platforms: ['抖音'],
        voiceOver: false,
        plannedLine: null,
        speech: null,
        wide: false,
        wideExperience: false,
        folders: [],
      },
      {
        code: 'M12',
        assetId: 'gap-m12',
        fileName: 'M12_全景_空间-客厅_抖快.mp4',
        description: '空沙发客厅全景',
        sellingPoints: [],
        actionLabels: [],
        action: null,
        durationUs: 3_000_000,
        usableInUs: 0,
        usableOutUs: 3_000_000,
        platforms: ['抖音'],
        voiceOver: false,
        plannedLine: null,
        speech: null,
        wide: true,
        wideExperience: false,
        folders: [],
      },
    ],
    modelReturn: [
      {
        lineIndex: 0,
        need: { subject: '皮面', detail: '纹理', action: null },
        candidates: [{ code: 'M24', score: 9, subject: '皮面', detail: '纹理', action: null, moment: null }],
      },
      {
        lineIndex: 1,
        need: { subject: '开场动作', detail: null, action: '开场动作' },
        candidates: [],
      },
    ],
    expected: {
      lineCodes: ['M24', null],
      statuses: ['matched', 'no_candidate'],
      lineGaps: [{ lineIndex: 1, status: 'no_candidate' }],
    },
  },
  {
    id: 'partial-model-failure',
    title: '部分模型失败：可重试状态与缺口保留',
    provenance: {
      family: 'synthetic',
      recoverability: 'replayable',
      note: '合成模型返回错误（一次超时）用于验证失败重试与确定性。',
    },
    voiceMode: 'mixed',
    script: {
      key: 'retry-1',
      scriptNumber: '18',
      platform: '抖音',
      bodyText: '这个皮面纹理很细\n这里有一个特别的开场动作',
      copies: 1,
    },
    materials: [
      {
        code: 'M24',
        assetId: 'retry-m24',
        fileName: 'M24_近景_材质-牛皮_抖快.mp4',
        description: '皮面纹理近景',
        sellingPoints: ['皮面纹理很细'],
        actionLabels: [],
        action: null,
        durationUs: 3_000_000,
        usableInUs: 0,
        usableOutUs: 3_000_000,
        platforms: ['抖音'],
        voiceOver: false,
        plannedLine: null,
        speech: null,
        wide: false,
        wideExperience: false,
        folders: [],
      },
    ],
    modelReturn: [
      {
        lineIndex: 0,
        need: { subject: '皮面', detail: '纹理', action: null },
        candidates: [{ code: 'M24', score: 9, subject: '皮面', detail: '纹理', action: null, moment: null }],
      },
      {
        lineIndex: 1,
        need: { subject: '开场动作', detail: null, action: '开场动作' },
        candidates: [],
      },
    ],
    // 合成模型首次返回无效 JSON、第二次成功；重放记录丢弃的首次结果并保留确定性结论。
    modelFailure: { mode: 'invalid-once' },
    expected: {
      lineCodes: ['M24', null],
      statuses: ['matched', 'no_candidate'],
    },
  },
];

export function caseById(id: string): MixcutSyntheticCase {
  const found = MIXCUT_SYNTHETIC_CASES.find(item => item.id === id);
  if (!found) throw new Error(`未找到合成夹具：${id}`);
  return found;
}

export function recoverabilityInventory(): Array<{ id: string; family: string; recoverability: string; note: string }> {
  return MIXCUT_SYNTHETIC_CASES.map(item => ({
    id: item.id,
    family: item.provenance.family,
    recoverability: item.provenance.recoverability,
    note: item.provenance.note,
  }));
}
