/**
 * 口播名额与位置：把素材文件夹换算成位置提示、按平台建口播名额池、扣减旧稿占用，
 * 并按规矩为单条脚本预分配至多 1 个口播镜头。
 *
 * 纯计算：不读数据库、不调模型、不碰文件。写脚本计划、审脚本表补写和单稿写文案
 * 三处都从这里取同一套口径（台词归一化、位置分类、名额扣减、卖点匹配）。
 * 配镜只借这里的「平台 × 素材编号」键（`voiceQuotaKey`）和台词归一化
 * （`normalizeVoiceOverLine`）：配镜的占用按已排成片实时扣减，不走本模块的名额池，
 * 也不做预分配。
 *
 * 名额口径是「平台 × 素材编号」：同一平台内一个素材编号只用 1 次；
 * 标注为全平台或不限平台的口播镜头，由调用方按平台分别建池，因此在不同
 * 平台各可用 1 次。本模块不做跨平台去重。
 */

import {
  FORMULA_MATERIAL_FOLDER_IDS,
  isFormulaMaterialFolder,
  type FormulaMaterialFolder,
} from '../formula/material-folders.ts';
import { hasFormulaPlacement } from '../formula/material-placement.ts';
import { splitBatchScriptSentences } from '../script-sentences.ts';
import { naturalCompare, parseJson, voiceLineText } from './common.ts';
import type { ViralMaterialItem } from './material-catalog.ts';
import { isViralPlatformUsable, type ViralPlatform } from './platforms.ts';

/** 口播镜头的用途位置：适合开头 / 适合中段 / 适合结尾 / 位置不限。 */
export type ViralVoicePlacement = 'opening' | 'middle' | 'ending' | 'any';

/** 位置提示的中文标签；写脚本提示词和审脚本表共用。 */
export function voicePlacementLabel(placement: ViralVoicePlacement): string {
  switch (placement) {
    case 'opening': return '适合开头';
    case 'middle': return '适合中段';
    case 'ending': return '适合结尾';
    default: return '位置不限';
  }
}

/**
 * 位置分类的优先级：开头 > 结尾 > 中段 > 不限。
 * 同一个编号有多个素材文件夹、或同一句口播有多份素材时取最靠前的一种；
 * 单稿写文案的逐句位置映射也复用这张表，不再各写一份顺序。
 */
export const VOICE_PLACEMENT_PRIORITY: Readonly<Record<ViralVoicePlacement, number>> = {
  opening: 0, ending: 1, middle: 2, any: 3,
};

/** 过程验证类素材文件夹：卖点过程验证和体验过程验证都适合放正文中部。 */
const MIDDLE_FOLDERS: ReadonlySet<FormulaMaterialFolder> = new Set([
  'selling_process',
  'experience_process',
]);

/**
 * 素材文件夹 → 位置分类。
 *
 * 开头用途集合和结尾用途集合直接复用 `material-placement.ts` 的同一套语义；
 * 过程验证类算中段；空或未分类位置不限。一个编号有多个文件夹时按
 * `VOICE_PLACEMENT_PRIORITY` 取最靠前的一种。
 */
export function voiceSlotPlacementOf(
  folders: readonly FormulaMaterialFolder[] | null | undefined,
): ViralVoicePlacement {
  if (!folders?.length) return 'any';
  const matched: ViralVoicePlacement[] = [];
  if (hasFormulaPlacement(folders, 'opening')) matched.push('opening');
  if (hasFormulaPlacement(folders, 'ending')) matched.push('ending');
  if (folders.some(folder => MIDDLE_FOLDERS.has(folder))) matched.push('middle');
  return matched.reduce<ViralVoicePlacement>(
    (best, placement) => VOICE_PLACEMENT_PRIORITY[placement] < VOICE_PLACEMENT_PRIORITY[best]
      ? placement : best,
    'any',
  );
}

/** 台词归一化：NFKC + 小写 + 去掉空白、标点和符号，和配镜的口径一致。 */
export function normalizeVoiceOverLine(text: string): string {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

/**
 * 口播占用的键：「平台 × 素材编号」。
 *
 * 同一平台内一个素材编号算 1 个名额；配镜的实时占用计数和本模块的名额池
 * 共用这一个键口径，避免两边各写一份拼键方式。
 */
export function voiceQuotaKey(platform: ViralPlatform, code: string): string {
  return `${platform}#${code}`;
}

/**
 * 一个平台名额：同一素材编号算 1 个额度，可以对应几份文件。
 * 注意它是名额池里的一个平台名额，不是配镜输出里按行记录的镜头槽位。
 */
export interface ViralVoiceSlot {
  /** 素材编号。 */
  code: string;
  /** 口播台词（计划台词优先）；原样，不归一化。决定采用后要逐字保留的就是这一句。 */
  line: string;
  /**
   * 演员实际说出的原声；判断「这段原声适不适合本稿」看这里。
   * 没有实际原声时退回 line；逐字门禁仍只认 line。
   */
  actualText?: string;
  /** 素材文件夹换算出的位置提示。 */
  placement: ViralVoicePlacement;
  /** 同编号多份文件的素材文件夹并集。 */
  folders: FormulaMaterialFolder[];
}

/** 同编号多份文件的文件夹并集，按词表顺序去重；认不出的旧值直接丢掉。 */
function unionFolders(items: readonly ViralMaterialItem[]): FormulaMaterialFolder[] {
  const selected = new Set<FormulaMaterialFolder>();
  for (const item of items) {
    for (const folder of item.folders ?? []) {
      if (isFormulaMaterialFolder(folder)) selected.add(folder);
    }
  }
  return FORMULA_MATERIAL_FOLDER_IDS.filter(folder => selected.has(folder));
}

/**
 * 一个平台可用的口播名额池。
 *
 * 只认「确认为口播且能取到台词、平台标注允许当前平台」的素材；按素材编号
 * 去重（同编号多份文件合并成 1 个名额并取文件夹并集），按编号自然排序，
 * 同一输入永远得到同一个顺序。
 */
export function buildPlatformVoiceSlots(
  materials: readonly ViralMaterialItem[],
  platform: ViralPlatform,
): ViralVoiceSlot[] {
  const groups = new Map<string, ViralMaterialItem[]>();
  for (const item of materials) {
    if (!item.voiceOver || !isViralPlatformUsable(item.platforms, platform)) continue;
    if (!voiceLineText(item)) continue;
    const list = groups.get(item.logicalCode) ?? [];
    list.push(item);
    groups.set(item.logicalCode, list);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => naturalCompare(left, right))
    .map(([code, items]) => {
      // 同编号多份文件的台词应一致；不一致时按输入顺序取第一条，结果可复现。
      const line = items.map(item => voiceLineText(item) ?? '').find(Boolean) ?? '';
      // 实际原声只用于适配判断；没有转写时退回计划台词，避免多出另一种「必填」口径。
      const actualText = items
        .map(item => item.voiceReference?.actualText ?? item.speechText ?? '')
        .find(text => Boolean(String(text ?? '').trim())) ?? line;
      const folders = unionFolders(items);
      return { code, line, actualText: String(actualText).trim(), placement: voiceSlotPlacementOf(folders), folders };
    });
}

/** 已经被占用的名额：优先按素材编号，缺编号时按台词。 */
export interface ViralVoiceOccupation {
  code?: string | null;
  line?: string | null;
}

/**
 * 扣减同平台未删除旧稿已占用的名额。
 *
 * 有素材编号记录时只按编号精确扣减，不拿台词去猜（手工改稿也可能换了编号）；
 * 没有编号记录时按归一化台词扣减首个匹配的剩余名额。
 */
export function deductVoiceSlots(
  slots: readonly ViralVoiceSlot[],
  occupied: readonly ViralVoiceOccupation[],
): ViralVoiceSlot[] {
  const exactCodes = new Set(occupied.map(item => item.code).filter(Boolean));
  const remaining = slots.filter(slot => !exactCodes.has(slot.code));
  for (const item of occupied) {
    if (item.code) continue;
    const target = normalizeVoiceOverLine(item.line ?? '');
    if (!target) continue;
    const index = remaining.findIndex(slot => normalizeVoiceOverLine(slot.line) === target);
    if (index >= 0) remaining.splice(index, 1);
  }
  return remaining;
}

/** 先抽出逐字引用，再切前后配音；同一段原声含多句话也只占一个口播镜头。 */
export function assignedVoiceParts(text: string, assignedLine: string | null) {
  const parts: Array<{ text: string; assigned: boolean }> = [];
  if (assignedLine && text.includes(assignedLine)) {
    for (const [index, narration] of text.split(assignedLine).entries()) {
      if (index > 0) parts.push({ text: assignedLine, assigned: true });
      for (const sentence of splitBatchScriptSentences(narration)) {
        parts.push({ text: sentence.textWithPunctuation, assigned: false });
      }
    }
    return parts;
  }
  // 模型只改了标点时，继续支持按完整句子归一化匹配，并恢复素材原句。
  const sentences = splitBatchScriptSentences(text);
  const words = sentences.map(sentence => normalizeVoiceOverLine(sentence.text));
  const expected = splitBatchScriptSentences(assignedLine ?? '').map(sentence => normalizeVoiceOverLine(sentence.text));
  for (let index = 0; index < sentences.length;) {
    if (assignedLine && expected.length && expected.every((word, offset) => word && word === words[index + offset])) {
      parts.push({ text: assignedLine, assigned: true });
      index += expected.length;
    } else {
      parts.push({ text: sentences[index]!.textWithPunctuation, assigned: false });
      index += 1;
    }
  }
  return parts;
}

/** 识别旧稿占用时用到的一行脚本落库事实。 */
export interface ViralVoiceLedgerRow {
  notesJson: string;
  linesJson: string;
  bodyText: string;
}

/** 手改后只保留正文仍引用的原分配。新加的引用由当前正文匹配，不能猜编号。 */
export function voiceNotesAfterEdit(notesJson: string, bodyText: string): string {
  const notes = parseJson<{ voiceOver?: ViralVoiceOccupation | null }>(notesJson, {});
  if (!Object.hasOwn(notes, 'voiceOver')) return notesJson;
  const line = normalizeVoiceOverLine(notes.voiceOver?.line ?? '');
  // 只存编号的旧记录仍需用素材池里的原句来验证。
  if (notes.voiceOver?.code && !line) return notesJson;
  if (line && normalizeVoiceOverLine(bodyText).includes(line)) return notesJson;
  delete notes.voiceOver;
  return JSON.stringify(notes);
}

/** 每条文案的每句不同台词只扣一次。已保存的编号仅在原句仍出现在稿中时有效。 */
export function voiceOccupationsOf(rows: readonly ViralVoiceLedgerRow[],
  slots: readonly ViralVoiceSlot[]): ViralVoiceOccupation[] {
  const occupied: ViralVoiceOccupation[] = [];
  const lines = new Map(slots.map(slot => [normalizeVoiceOverLine(slot.line), slot.line]));
  const longestFirst = [...lines].sort(([a], [b]) => b.length - a.length);
  for (const row of rows) {
    const { voiceOver } = parseJson<{ voiceOver?: ViralVoiceOccupation | null }>(row.notesJson, {});
    const lineText = parseJson<Array<{ text?: string }>>(row.linesJson, []).map(line => line.text ?? '').join('\n');
    // 同一篇稿的正文与逐行文本可能一方只有节选；先拼回完整台词，避免单独扫描节选时再扣短句。
    const versions = [...new Set([row.bodyText, lineText].map(normalizeVoiceOverLine))].filter(Boolean);
    let fragments = versions.filter(text => !versions.some(other => other !== text && other.includes(text)));
    const consume = (phrase: string): boolean => {
      if (!phrase || !fragments.some(text => text.includes(phrase))) return false;
      fragments = fragments.flatMap(text => text.split(phrase)).filter(Boolean);
      return true;
    };
    const assignedLine = normalizeVoiceOverLine(voiceOver?.line ??
      slots.find(slot => slot.code === voiceOver?.code)?.line ?? '');
    if (voiceOver?.code && consume(assignedLine)) {
      occupied.push({ code: voiceOver.code });
    }
    for (const [target, line] of longestFirst) {
      if (consume(target)) occupied.push({ line });
    }
  }
  return occupied;
}

/**
 * 卖点对照给出的、与本卖点匹配且实际原声与引用台词一致的口播台词。
 *
 * 只有 06 明确点名对上本条卖点、且素材实际原声与引用台词一致的那句才承认；
 * 中段口播的预分配和单稿写文案的兼容分支共用这一套判断。
 */
export function relatedDouyinVoiceLines(lines: readonly string[], materials: readonly ViralMaterialItem[],
  reviewedVoiceLines: readonly string[] | undefined): string[] {
  const reviewed = new Set((reviewedVoiceLines ?? []).map(normalizeVoiceOverLine).filter(Boolean));
  if (!reviewed.size) return [];
  return lines.filter(line => {
    const reference = normalizeVoiceOverLine(line);
    if (!reference || !reviewed.has(reference)) return false;
    return materials.every(item => {
      if (!item.voiceOver || normalizeVoiceOverLine(voiceLineText(item) ?? '') !== reference) return true;
      const actual = item.voiceReference?.actualText || item.speechText || line;
      return normalizeVoiceOverLine(actual) === reference;
    });
  });
}

/** 一条待预分配的脚本。 */
export interface ViralVoiceCandidate {
  /**
   * 抖音专用模板：中段类口播只配给与本条主卖点对上的脚本，
   * 其余按开头类、结尾类、位置不限的口播依次分配。
   */
  douyin: boolean;
  /** 抖音主卖点；调用方可带上便于追溯，分配规则只看下面这句台词清单。 */
  focusPointId?: string | null;
  /**
   * 卖点对照给出的、与本卖点匹配且实际原声与引用一致的口播台词。
   * 中段口播只有出现在这里才承认（判断方式同写文案的 relatedDouyinVoiceLines）。
   */
  matchedVoiceLines?: readonly string[];
}

/**
 * 逐条预分配口播名额：每条最多 1 个，领到就从剩余池移除；没有合适项返回 null。
 *
 * 非抖音模板按名额池顺序依次取第一个剩余名额。抖音模板的候选顺序是
 * ①与本条主卖点匹配的中段口播 → ②开头类 → ③结尾类 → ④位置不限；
 * 中段口播不硬塞给没对上主卖点的脚本，宁可不配。
 */
export function assignVoiceSlots(
  slots: readonly ViralVoiceSlot[],
  candidates: readonly ViralVoiceCandidate[],
): Array<ViralVoiceSlot | null> {
  const remaining = [...slots];
  const take = (index: number): ViralVoiceSlot => remaining.splice(index, 1)[0]!;
  return candidates.map(candidate => {
    if (!candidate.douyin) return remaining.length ? take(0) : null;
    const matched = new Set((candidate.matchedVoiceLines ?? [])
      .map(normalizeVoiceOverLine).filter(Boolean));
    const middle = remaining.findIndex(slot => slot.placement === 'middle'
      && matched.has(normalizeVoiceOverLine(slot.line)));
    if (middle >= 0) return take(middle);
    const other = (['opening', 'ending', 'any'] as const)
      .map(placement => remaining.findIndex(slot => slot.placement === placement))
      .find(index => index >= 0);
    return other === undefined ? null : take(other);
  });
}
