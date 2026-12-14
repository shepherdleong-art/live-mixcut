import type Database from 'better-sqlite3';
import { PREFERRED_MIN_SHOT_US } from '../scheduling/types.ts';
import { BatchDomainError } from '../errors.ts';
import { showsSurfaceContact, showsVisualDetail, visualDetailOf } from '../visual-detail.ts';
import { normalizeViralPlatforms, isViralPlatformUsable } from '../viral/platforms.ts';
import { frozenBoundaryIsGenerationReady } from './generation-boundaries.ts';
import type { FormulaGenerationMaterialSnapshot } from './generation-materials.ts';
import type { FormulaSelectionRules } from './selection-rules.ts';
import type { FormulaScriptRow } from './workbook.ts';

interface SavedSlot { code: string; pick: string; text: string; candidates?: unknown[] }

/** 只在创建新版本时补救旧 AI 稿的空候选。旧成片、导入表和人工选择保持不动。 */
export function recoverAutomaticDetails(db: Database.Database, projectId: string, batchId: string,
  sessionId: string, scripts: FormulaScriptRow[], snapshot: FormulaGenerationMaterialSnapshot,
  rules?: FormulaSelectionRules): FormulaScriptRow[] {
  const rows = db.prepare(`SELECT s.bodyText, json_extract(s.arrangementJson, '$.film.slots') AS slots
    FROM live_mixcut_viral_confirmations c JOIN live_mixcut_viral_scripts s ON s.runId=c.runId
    WHERE c.projectId=? AND c.batchId=? AND c.scriptsSessionId=?
      AND json_type(s.arrangementJson,'$.film.slots')='array' ORDER BY s.copyIndex,s.ordinal`)
    .all(projectId, batchId, sessionId) as { bodyText: string; slots: string }[];
  if (!rows.length || !snapshot.boundaries) return scripts;
  const fixed = new Set([...(rules?.primary ?? []), ...(rules?.rotation ?? []), ...(rules?.replacements ?? [])]
    .map(choice => choice.logicalCode));
  // 不同文件也可能连着展示同一间空客厅。只在未配镜的旧稿、文案允许时尝试生活场景。
  const roomShots = new Set<string>();
  for (const item of snapshot.view.items) {
    const text = item.analysis?.description ?? item.description ?? '';
    if (/客厅|室内/.test(text) && /沙发/.test(text) && /空镜|无人|没有人物|全景|整体外观|静止展示/.test(text)
      && !/模特|坐在|坐下|人物入画|特写/.test(text)) {
      for (const source of item.sources) if (source.logicalCode) roomShots.add(source.logicalCode);
    }
  }
  // 全批次先预留确定的主镜头，再按可选文件从少到多处理，避免普通材质句抢走唯一动作／纹理。
  const usage = new Map<string, number>();
  const record = (code: string, count: number) => usage.set(code, (usage.get(code) ?? 0) + count);
  for (const script of scripts) for (const code of script.codes) record(code, 1);
  type Candidate = { code: string; duration: number; contact: boolean };
  const pending: Array<{ script: FormulaScriptRow; index: number; text: string; label: string | undefined; candidates: Candidate[] }> = [];
  const result = scripts.map(script => ({ ...script, codes: [...script.codes] }));
  for (const script of result) {
    const row = rows[Number(script.scriptNumber) - 1];
    if (!row || row.bodyText !== script.bodyText) continue;
    const slots = JSON.parse(row.slots) as SavedSlot[];
    if (slots.length !== script.codes.length || slots.some((s, i) => s.code !== script.codes[i])) continue;
    const platform = normalizeViralPlatforms(script.platform)[0];
    slots.forEach((slot, index) => {
      const detail = visualDetailOf(slot.text ?? '');
      const varyRoom = !detail && index > 0 && index < slots.length - 1 && roomShots.has(slot.code)
        && roomShots.has(slots[index - 1].code) && /搭配|家居|客厅|空间感/.test(slot.text);
      if ((!detail && !varyRoom) || slot.pick !== 'fallback' || slot.candidates?.length !== 0 || fixed.has(slot.code)
        || rules?.overrides.some(rule => rule.scriptKey === script.key && rule.slotIndex === index)) return;

      // 同编号会轮换取文件，只有每份可选原片都能呈现本句才可自动换入。
      const eligible = new Map<string, Candidate>();
      for (const item of snapshot.view.items) {
        if (item.disabled || !item.available) continue;
        for (const source of item.sources) {
          const code = source.logicalCode;
          if (!code || source.excluded || !source.available || fixed.has(code)
            || (platform && !isViralPlatformUsable(source.platforms, platform))) continue;
          const boundary = snapshot.boundaries?.byBinding[source.bindingId];
          const range = boundary?.renderRangeUs;
          const evidence = [item.analysis?.description ?? item.description, ...item.actions, source.sourceName].join(' ');
          const matches = detail ? showsVisualDetail(detail, evidence)
            : /客厅/.test(evidence) && /坐在|盘腿坐|坐姿/.test(evidence) && /沙发/.test(evidence);
          const duration = !source.voiceOver && range && frozenBoundaryIsGenerationReady(boundary)
            && matches ? range.endUs - range.startUs : 0;
          const previous = eligible.get(code);
          eligible.set(code, { code, duration: Math.min(previous?.duration ?? Infinity, duration),
            contact: (previous?.contact ?? true) && showsSurfaceContact(evidence) });
        }
      }
      if (eligible.get(slot.code)?.duration) return;
      const candidates = [...eligible.values()].filter(item => item.duration > 0 && !script.codes.includes(item.code));
      pending.push({ script, index, text: slot.text, label: detail?.label, candidates });
    });
  }

  for (const { script, index, text, label, candidates } of pending.sort((a, b) =>
    Number(!a.label) - Number(!b.label) || a.candidates.length - b.candidates.length)) {
    const best = candidates.filter(item => !script.codes.includes(item.code)).sort((a, b) =>
      (usage.get(a.code) ?? 0) - (usage.get(b.code) ?? 0)
      || Number(a.duration < PREFERRED_MIN_SHOT_US) - Number(b.duration < PREFERRED_MIN_SHOT_US)
      || (label === '皮面手感' ? Number(b.contact) - Number(a.contact) : Number(a.contact) - Number(b.contact))
      || b.duration - a.duration)[0];
    // 构图变化是软偏好，不能因此制造缺镜、重复或碎切。
    if (!label && (!best || usage.get(best.code) || best.duration < PREFERRED_MIN_SHOT_US)) continue;
    if (!best) throw new BatchDomainError('conflict',
      `脚本 ${script.scriptNumber} 第 ${index + 1} 行「${text}」缺少可用的${label}近景，请补充素材或指定镜头。`);
    record(script.codes[index], -1);
    record(best.code, 1);
    script.codes[index] = best.code;
    script.formula = script.codes.join(' ');
  }
  return result.map((script, i) => script.codes.every((code, j) => code === scripts[i].codes[j]) ? scripts[i] : script);
}
