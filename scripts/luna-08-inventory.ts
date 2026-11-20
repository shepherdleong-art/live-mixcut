import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const productionDataRoot = path.resolve(
  process.env.LUNA08_PRODUCTION_DATA_ROOT ?? 'I:/LiveMixcutData',
);
const productionDbPath = path.resolve(
  process.env.LUNA08_PRODUCTION_DB ?? path.join(productionDataRoot, 'data/workbench.db'),
);
const outputRoot = path.join(evidenceRoot, 'annotation');
const generatedAt = new Date().toISOString();

const sourceFrozen = JSON.parse(fs.readFileSync(
  path.join(evidenceRoot, 'frozen/source-media.frozen.json'), 'utf8',
)) as {
  samples: Array<{
    sampleId: string;
    sourcePath: string;
    sourceMode: string;
    sha256: string;
    videoDurationUs: number;
  }>;
};

function managedPath(locationJson: string | null): string | null {
  if (!locationJson) return null;
  try {
    const location = JSON.parse(locationJson) as { kind?: string; relativePath?: string };
    return location.kind === 'managed' && location.relativePath
      ? path.resolve(productionDataRoot, location.relativePath) : null;
  } catch {
    return null;
  }
}

function linkedPath(locationJson: string | null): string | null {
  if (!locationJson) return null;
  try {
    const location = JSON.parse(locationJson) as { kind?: string; absolutePath?: string };
    return location.kind === 'linked' && location.absolutePath
      ? path.resolve(location.absolutePath) : null;
  } catch {
    return null;
  }
}

function comparable(value: string): string {
  return path.resolve(value).replaceAll('/', '\\').toLowerCase();
}

const db = new Database(productionDbPath, { readonly: true });
const assetRows = db.prepare(`SELECT a.id assetId,a.projectId,a.contentFingerprint,a.mediaJson,
  s.sourceKind,s.locationJson FROM live_mixcut_assets a
  LEFT JOIN live_mixcut_asset_sources s ON s.assetId=a.id
  LEFT JOIN live_mixcut_formula_material_analysis ma
    ON ma.projectId=a.projectId AND ma.contentFingerprint=a.contentFingerprint`).all() as Array<{
  assetId: string;
  projectId: string;
  contentFingerprint: string;
  mediaJson: string;
  sourceKind: string | null;
  locationJson: string | null;
}>;
const catalog: Array<{
  path: string;
  assetId: string;
  projectId: string;
  contentFingerprint: string;
  sourceKind: string;
  durationSec: number;
  analysis: Record<string, unknown> | null;
}> = [];
for (const row of assetRows) {
  const sourcePath = linkedPath(row.locationJson) ?? managedPath(row.locationJson);
  if (!sourcePath || !fs.existsSync(sourcePath)) continue;
  let media: { durationSec?: number } = {};
  try {
    media = JSON.parse(row.mediaJson) as { durationSec?: number };
  } catch {
    // A malformed media row is still a real candidate only if the file exists.
  }
  const analysis = db.prepare(`SELECT analysisJson FROM live_mixcut_formula_material_analysis
    WHERE projectId=? AND contentFingerprint=?`).get(row.projectId, row.contentFingerprint) as
    { analysisJson: string } | undefined;
  let parsedAnalysis: Record<string, unknown> | null = null;
  if (analysis) {
    try {
      parsedAnalysis = JSON.parse(analysis.analysisJson) as Record<string, unknown>;
    } catch {
      parsedAnalysis = null;
    }
  }
  catalog.push({
    path: sourcePath,
    assetId: row.assetId,
    projectId: row.projectId,
    contentFingerprint: row.contentFingerprint,
    sourceKind: row.sourceKind ?? 'unknown',
    durationSec: media.durationSec ?? 0,
    analysis: parsedAnalysis,
  });
}
const catalogByPath = new Map(catalog.map(item => [comparable(item.path), item]));

function frozenPointer(sampleId: string) {
  const sample = sourceFrozen.samples.find(item => item.sampleId === sampleId);
  if (!sample) throw new Error(`missing frozen source ${sampleId}`);
  return {
    sampleId,
    path: sample.sourcePath,
  };
}

function dynamicNonSpeechCandidate(): string | null {
  for (const item of catalog) {
    if (item.durationSec < 5 || item.durationSec > 12.5) continue;
    const speech = item.analysis?.speechObservation as { onCamera?: string } | undefined;
    const summary = String(item.analysis?.summary ?? '');
    if (speech?.onCamera !== 'no') continue;
    if (/持续|缓慢|推近|横移|静止|展示/.test(summary)) return item.path;
  }
  return null;
}

const requirements = [
  {
    sampleId: 'N01',
    label: 'long-head-adjust',
    requirement: '非口播、无口令；开头连续数秒调机位/找构图/左右试探，之后进入稳定正式画面；8–12 秒。',
    candidates: [frozenPointer('S03').path],
    candidateReason: 'S03 的既有暂定观察只指出前段门框遮挡/移开，仍可作为“长开头建立”候选；观摩尚未由人签认。',
  },
  {
    sampleId: 'N02',
    label: 'tail-release',
    requirement: '非口播、无口令；尾部明确松手、下沉、回摆或甩动；8–12 秒。',
    candidates: [frozenPointer('S01').path],
    candidateReason: 'S01 的暂定观察提到尾部抬机回摆；不是新素材，且人工范围已存在，必须作为公开旧样本而非留出集。',
  },
  {
    sampleId: 'N03',
    label: 'normal-motion',
    requirement: '非口播、无口令；连续平稳推/拉/摇/移，构图成立；6–10 秒。',
    candidates: [frozenPointer('S04').path],
    candidateReason: 'S04 的旧实验说明为连续平稳靠近座椅，用于反查过度裁切；无人签认。',
  },
  {
    sampleId: 'N04',
    label: 'static-or-natural-ease',
    requirement: '非口播；构图成立的静止展示，或自然起幅/落幅；5–10 秒。',
    candidates: [dynamicNonSpeechCandidate()].filter((item): item is string => Boolean(item)),
    candidateReason: '从现有非口播画面描述中检索到持续/缓慢展示镜头；只能当候选，不能由模型描述替代人工标签。',
  },
  {
    sampleId: 'N05',
    label: 'nonvoice-both-commands',
    requirement: '非口播；画外完整开拍口令和停拍口令；8–12 秒。',
    candidates: ['G:\\2026\\20260207-PS289-强尼\\素材\\2026_02_07_14_57_IMG_0025.MP4'],
    candidateReason: '现有原声缓存可见“三秒走”与末尾“卡”的候选，但词级完整性和是否确属现场口令必须人工听看确认。',
  },
  {
    sampleId: 'N06',
    label: 'nonvoice-start-only',
    requirement: '非口播；只有明确开拍口令，尾部无停拍口令；8–12 秒。',
    candidates: ['G:\\2026\\20260312-TG1T-餐边柜-蕉皮\\素材\\2026_03_12_15_34_IMG_0601.MP4'],
    candidateReason: '现有 ASR 可见“三二一，开”候选，但该条把歌声/闲聊也识别为文字，必须人工确认口播身份与口令边界。',
  },
  {
    sampleId: 'N07',
    label: 'nonvoice-end-only',
    requirement: '非口播；只有明确停拍口令，开头无口令；8–12 秒。',
    candidates: ['G:\\2026\\20260312-TG1T-餐边柜-蕉皮\\素材\\2026_03_12_15_59_IMG_0635.MP4'],
    candidateReason: '现有原声缓存含末尾“OK”候选，但没有经人工确认的完整停拍口令；普通 OK 不得自动当口令。',
  },
  {
    sampleId: 'N08',
    label: 'extreme-short',
    requirement: '极短正式镜头，或内缩后不足 13 个完整 25 fps 输出帧。',
    candidates: ['I:\\LiveMixcutData\\storage\\live-mixcut\\media\\6a7a29bb-3e1f-47fc-96c3-5543e474f7d4\\e5cd9d931ade027034f9569f5bf56d736d1aad5ade1e41d04ef0bb4d9948c6d9.mp4'],
    candidateReason: '现有资产时长 0.48 秒，天然不足 13 帧；仍需人确认它是正式镜头而非误导入材料。',
  },
  {
    sampleId: 'N09',
    label: 'no-command-speech',
    requirement: '无口令口播；正式台词完整，不得额外裁一秒。',
    candidates: [frozenPointer('S07').path],
    candidateReason: 'S07 是无明确口令口播候选，但当前只有既有 ASR，没有人逐字听看签认。',
  },
  {
    sampleId: 'N10',
    label: 'asr-listening-check',
    requirement: 'S05/S06/S07 或新增口播的人工听看复核；确认完整正式词和被清洗现场话术。',
    candidates: [frozenPointer('S05').path, frozenPointer('S06').path, frozenPointer('S07').path],
    candidateReason: '三条既有口播可做人工听看复核候选；ASR 自身不能作为人工真值。',
  },
] as const;

const commonFields = [
  'sampleId',
  'sourcePath',
  'sourceSha256',
  'onCameraSpeech (yes|no|unknown)',
  'plannedLine',
  'startCommandTextAndWordTiming',
  'endCommandTextAndWordTiming',
  'formalStateDescription',
  'acceptableInSec [min,max]',
  'preferredInSec',
  'acceptableOutSec [min,max]',
  'preferredOutSec',
  'mustExcludeSec',
  'toleranceInterpretation',
  'reviewedBy',
  'reviewedAt',
];

const items = requirements.map(requirement => {
  const pointers = requirement.candidates.map(candidatePath => {
    const catalogItem = catalogByPath.get(comparable(candidatePath));
    const frozen = sourceFrozen.samples.find(item => comparable(item.sourcePath) === comparable(candidatePath));
    const analysis = catalogItem?.analysis ?? null;
    return {
      path: fs.existsSync(candidatePath) ? candidatePath : null,
      assetId: catalogItem?.assetId ?? null,
      projectId: catalogItem?.projectId ?? null,
      contentFingerprint: catalogItem?.contentFingerprint ?? (frozen
        ? `sha256:${frozen.sha256}` : null),
      sourceKind: catalogItem?.sourceKind ?? frozen?.sourceMode ?? 'unknown',
      durationSec: catalogItem?.durationSec ?? (frozen ? frozen.videoDurationUs / 1_000_000 : null),
      observedEvidence: analysis ? {
        summary: analysis.summary ?? null,
        speechObservation: analysis.speechObservation ?? null,
        boundary: analysis.boundary ?? null,
        source: 'existing production analysis observation; not a human label',
      } : null,
      candidateReason: requirement.candidateReason,
      isHumanLabel: false,
    };
  });
  return {
    sampleId: requirement.sampleId,
    label: requirement.label,
    requirement: requirement.requirement,
    labelStatus: 'missing_human_reference',
    humanReference: null,
    reviewedBy: null,
    reviewedAt: null,
    candidatePointers: pointers,
    requiredHumanFields: commonFields,
    freezeRule: 'Create a new frozen copy of this record before any inference. Model outputs and provisional analysis descriptions are never human labels.',
  };
});

const packet = {
  version: 'luna08-missing-labels/1',
  generatedAt,
  humanLabelCount: 0,
  statement: 'N01-N10 are unlabelled. Candidate pointers are media-search aids, not ground truth and not acceptance evidence.',
  acceptedExistingHumanReferences: {
    count: 2,
    samples: ['S01', 'S02'],
    note: 'These two saved ranges exist, but the one-second rule was proposed after seeing them and is not an independent holdout.',
  },
  items,
};

fs.mkdirSync(outputRoot, { recursive: true });
fs.writeFileSync(path.join(outputRoot, 'missing-labels.json'), `${JSON.stringify(packet, null, 2)}\n`, 'utf8');

const csvHeaders = [
  'sampleId', 'label', 'candidateIndex', 'path', 'assetId', 'durationSec',
  'onCameraSpeech', 'plannedLine', 'startCommandTextAndWordTiming',
  'endCommandTextAndWordTiming', 'formalStateDescription',
  'acceptableInSecMin', 'acceptableInSecMax', 'preferredInSec',
  'acceptableOutSecMin', 'acceptableOutSecMax', 'preferredOutSec',
  'mustExcludeSec', 'toleranceInterpretation', 'reviewedBy', 'reviewedAt',
];
const csvRows = items.flatMap(item => item.candidatePointers.map((pointer, index) => [
  item.sampleId,
  item.label,
  index + 1,
  pointer.path ?? '',
  pointer.assetId ?? '',
  pointer.durationSec ?? '',
  '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
]));
fs.writeFileSync(path.join(outputRoot, 'missing-labels.csv'),
  `${[csvHeaders, ...csvRows].map(row => row.map(value => {
    const text = String(value);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }).join(',')).join('\n')}\n`, 'utf8');

fs.writeFileSync(path.join(outputRoot, 'README.md'), `# Luna 08 human annotation packet

Generated: ${generatedAt}

There are **zero human labels** for N01–N10. Candidate media pointers were found from existing production records and the frozen S01–S07 experiment, but every \`isHumanLabel\` flag is \`false\`.

The human must fill every field in \`missing-labels.csv\` (or mirror it in \`missing-labels.json\`) before any new inference:

- \`onCameraSpeech\`: yes/no/unknown, based on watching the actual video.
- \`plannedLine\`: the planned spoken line, not the actual transcript.
- \`startCommandTextAndWordTiming\` / \`endCommandTextAndWordTiming\`: exact complete command text and human-checked word/millisecond timing.
- \`formalStateDescription\`: what visibly marks formal filming establishment/exit.
- Acceptable and preferred in/out ranges, with \`mustExcludeSec\` listing setup or release imagery.
- \`toleranceInterpretation\`: whether the tolerance comes from a clear state transition or an editing preference.
- \`reviewedBy\` and \`reviewedAt\`.

Freeze a copy of the completed packet before running any model. Do not paste model output into these fields.

The two existing S01/S02 saved human ranges remain the only human ranges; they are not an independent holdout. No claim about general 0.07-second accuracy is made.
`, 'utf8');

db.close();
console.log(JSON.stringify({
  outputRoot,
  items: items.map(item => ({
    sampleId: item.sampleId,
    candidates: item.candidatePointers.map(pointer => pointer.path),
  })),
  humanLabelCount: 0,
}, null, 2));
