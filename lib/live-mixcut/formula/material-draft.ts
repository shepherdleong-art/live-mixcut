/**
 * 程序底稿：只读文件名和素材表，不调用任何模型。
 *
 * 第一步「整理」由这里完成，覆盖所有选中的素材；第二步画面分析按字段并入，
 * 不整份覆盖。类别、口播判断这类文字模型看不到的信息始终以底稿为准。
 */
import type { VideoContentAnalysis } from '../../media-core/adapters/video-analysis.ts';
import type { FormulaMaterialContent } from './material-notes.ts';
import { formulaAnalysisDescription } from './material-analysis.ts';

export interface FormulaMaterialDraftSource {
  filename: string;
  /** 文件名里读到的编号。 */
  filenameCode: string | null;
  /** 库里生效的素材编号（可能人工改过）；与文件名不一致时是结构化冲突。 */
  logicalCode: string | null;
  voiceOver: boolean;
  /** 结构化口播类型；未知时不能按编号前缀或旧逻辑写成非口播。 */
  voiceType?: 'yes' | 'no' | 'unknown';
  voLine: string | null;
  wide: boolean;
  wideExperience: boolean;
  fields: Record<string, string>;
}

const DRAFT_VERSION = 'formula-material-draft/1';
const TABLE_WIDE_FALSE = /^(否|不是|无|非|非全景|不是全景|不展示)$/;

function firstField(fields: Record<string, string>, names: readonly string[]): string | null {
  for (const name of names) {
    const value = fields[name]?.trim();
    if (value) return value;
  }
  return null;
}

function splitList(value: string | null): string[] {
  if (!value) return [];
  return [...new Set(value.split(/[，,、；;/\n]+/).map(item => item.trim().slice(0, 120)).filter(Boolean))].slice(0, 10);
}

/** 文件名去掉扩展名和分隔符，只用来给底稿一句可读的出处。 */
function filenameWords(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').replace(/[_.\-]+/g, ' ').trim();
}

/**
 * 底稿内容。说明优先用素材表的画面描述，没有就用文件名信息；
 * 类别、卖点、动作、口播判断都只来自结构化字段。
 */
export function buildFormulaMaterialDraft(source: FormulaMaterialDraftSource): FormulaMaterialContent {
  const tableDescription = firstField(source.fields, ['画面描述', '描述', '场景描述']);
  const description = (tableDescription
    ?? (source.voiceOver && source.voLine
      ? `口播镜头「${source.voLine}」（来自文件名）；画面内容以实际画面为准。`
      : `文件名「${filenameWords(source.filename)}」；素材表没有画面描述。`)).slice(0, 400);
  const category = (firstField(source.fields, ['类别', '分类', '场景', '用途']) ?? '').slice(0, 100);
  const sellingPoints = splitList(firstField(source.fields, ['卖点', '主要卖点']));
  const actions = splitList(firstField(source.fields, ['动作', '画面动作']));
  const speech: FormulaMaterialContent['speech'] = source.voiceType
    ?? (source.logicalCode ? (source.voiceOver ? 'yes' : 'no') : 'unknown');

  const evidence: FormulaMaterialContent['evidence'] = [];
  if (tableDescription) evidence.push({ field: 'description', source: 'material_table', quote: tableDescription.slice(0, 300) });
  else evidence.push({ field: 'description', source: 'filename', quote: source.filename.slice(0, 300) });
  if (category) evidence.push({ field: 'category', source: 'material_table', quote: category });
  for (const quote of sellingPoints) evidence.push({ field: 'sellingPoints', source: 'material_table', quote });
  for (const quote of actions) evidence.push({ field: 'actions', source: 'material_table', quote });
  if (source.logicalCode && speech !== 'unknown') evidence.push({ field: 'speech', source: 'filename', quote: source.filenameCode ?? source.logicalCode });

  // 只比对程序能核对的结构化字段：编号、口播台词、全景标记。
  const conflicts: NonNullable<FormulaMaterialContent['conflicts']> = [];
  if (source.filenameCode && source.logicalCode && source.filenameCode !== source.logicalCode) {
    conflicts.push({ filenameQuote: source.filenameCode, tableQuote: source.logicalCode,
      message: `文件名编号 ${source.filenameCode} 与素材编号 ${source.logicalCode} 不一致` });
  }
  const tableLine = firstField(source.fields, ['口播台词', '台词', '脚本台词', '旁白']);
  if (source.voLine && tableLine && source.voLine.normalize('NFKC') !== tableLine.normalize('NFKC')) {
    conflicts.push({ filenameQuote: source.voLine.slice(0, 300), tableQuote: tableLine.slice(0, 300),
      message: '文件名口播台词与素材表台词不一致' });
  }
  const wideFlag = firstField(source.fields, ['是否全景', '全景']);
  if ((source.wide || source.wideExperience) && wideFlag && TABLE_WIDE_FALSE.test(wideFlag.trim())) {
    conflicts.push({ filenameQuote: source.wideExperience ? '全景' : '整体外观', tableQuote: wideFlag,
      message: '文件名标了全景，素材表写的是非全景' });
  }

  return { description, category, sellingPoints, actions, speech, evidence, conflicts };
}

export function formulaMaterialDraftProvenance(): Record<string, unknown> {
  return { basis: 'filename_and_table', visualObservation: false, timingAssessed: false, draftVersion: DRAFT_VERSION };
}

/**
 * 画面分析并入底稿：说明优先用画面，类别和口播判断用底稿，
 * 卖点、动作合并去重，两侧依据都保留，冲突仍记录底稿的。
 */
export function mergeFormulaMaterialContent(draft: FormulaMaterialContent, analysis: VideoContentAnalysis): FormulaMaterialContent {
  const videoDescription = formulaAnalysisDescription(analysis).slice(0, 400);
  const videoSellingPoints = [...new Set(analysis.sellingPoints.map(value => value.slice(0, 120).trim()).filter(Boolean))]
    .slice(0, 10);
  const videoActions = [...new Set(analysis.scenes.map(scene => scene.description.slice(0, 120).trim()).filter(Boolean))]
    .slice(0, 10);
  const unique = (values: readonly string[]) => [...new Set(values)];
  const evidence: FormulaMaterialContent['evidence'] = [];
  const addEvidence = (item: FormulaMaterialContent['evidence'][number]) => {
    if (evidence.length >= 24 || evidence.some(existing =>
      existing.field === item.field && existing.source === item.source && existing.quote === item.quote)) return;
    evidence.push(item);
  };
  if (videoDescription) addEvidence({ field: 'description', source: 'video_frame', quote: videoDescription.slice(0, 300) });
  for (const quote of videoSellingPoints) addEvidence({ field: 'sellingPoints', source: 'video_frame', quote });
  for (const quote of videoActions) addEvidence({ field: 'actions', source: 'video_frame', quote });
  for (const item of draft.evidence) addEvidence(item);
  return {
    description: videoDescription || draft.description,
    category: draft.category,
    sellingPoints: unique([...videoSellingPoints, ...draft.sellingPoints]).slice(0, 10),
    actions: unique([...videoActions, ...draft.actions]).slice(0, 10),
    speech: draft.speech,
    evidence,
    conflicts: draft.conflicts ?? [],
  };
}

export function sameMaterialContent(left: FormulaMaterialContent | null | undefined, right: FormulaMaterialContent): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right);
}
