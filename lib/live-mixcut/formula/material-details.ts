import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { listAssetSources, isFormalSourceKind } from '../media-catalog.ts';
import { normalizeLogicalCode } from './parse.ts';
import {
  assertFormulaBatch,
  getFormulaCollection,
} from './collection-store.ts';
import {
  FORMULA_MATERIAL_CONTENT_FIELDS,
  readFormulaMaterialNotes,
  validateFormulaMaterialContent,
  type FormulaMaterialContent,
  type FormulaMaterialContentField,
  type FormulaMaterialNoteItem,
} from './material-notes.ts';
import { readFormulaMaterialView, type FormulaMaterialViewItem } from './material-view.ts';
import { readFormulaAssetRanges } from './asset-ranges.ts';
import { parseFormulaAvailableRanges } from './range-contract.ts';
import { verifyFormulaCandidate, recheckFormulaCandidate } from './candidate-media.ts';
import {
  readFormulaMaterialDetailAssignment,
  appendFormulaMaterialDetailAssignment,
  normalizeFormulaMaterialPlatforms,
  type FormulaMaterialDetailAssignment,
} from './material-detail-store.ts';
import type {
  FormulaMaterialDetailAssignmentSnapshot,
  FormulaMaterialDetailsInput,
  FormulaMaterialDetailsSaveResult,
  FormulaMaterialSavedDetailChange,
} from './material-details-contract.ts';

function invalid(message = '片段或说明格式无效，请修改后重试'): never {
  throw new BatchDomainError('invalid_input', message);
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function assertInput(value: unknown): FormulaMaterialDetailsInput {
  const input = object(value);
  if (typeof input.assetId !== 'string' || !input.assetId
    || Object.keys(input).some(key => !['assetId', 'profile', 'range', 'platforms', 'voiceOver', 'logicalCode'].includes(key))) invalid();
  const output: FormulaMaterialDetailsInput = { assetId: input.assetId };
  if (input.profile !== undefined) {
    const profile = object(input.profile);
    if (typeof profile.bindingId !== 'string' || !profile.bindingId
      || (profile.expectedProfileId !== null && typeof profile.expectedProfileId !== 'string')
      || Object.keys(profile).some(key => !['bindingId', 'expectedProfileId', 'description', 'category', 'sellingPoints', 'actions', 'speech'].includes(key))) invalid();
    output.profile = {
      bindingId: profile.bindingId,
      expectedProfileId: profile.expectedProfileId as string | null,
      ...(profile.description === undefined ? {} : { description: profile.description as string }),
      ...(profile.category === undefined ? {} : { category: profile.category as string }),
      ...(profile.sellingPoints === undefined ? {} : { sellingPoints: profile.sellingPoints as string[] }),
      ...(profile.actions === undefined ? {} : { actions: profile.actions as string[] }),
      ...(profile.speech === undefined ? {} : { speech: profile.speech as FormulaMaterialContent['speech'] }),
    };
  }
  if (input.range !== undefined) {
    const range = object(input.range);
    if (!Number.isSafeInteger(range.expectedRevision) || (range.expectedRevision as number) < 0
      || !Number.isSafeInteger(range.inUs) || !Number.isSafeInteger(range.outUs)
      || Object.keys(range).some(key => !['expectedRevision', 'inUs', 'outUs'].includes(key))) invalid('有效片段必须使用完整的微秒时间');
    output.range = range as unknown as FormulaMaterialDetailsInput['range'];
  }
  if (input.platforms !== undefined) {
    const platforms = object(input.platforms);
    if (!Number.isSafeInteger(platforms.expectedRevision) || (platforms.expectedRevision as number) < 0
      || !Array.isArray(platforms.value) || platforms.value.length > 4
      || Object.keys(platforms).some(key => !['expectedRevision', 'value'].includes(key))) invalid('平台限制格式无效');
    try {
      output.platforms = {
        expectedRevision: platforms.expectedRevision as number,
        value: normalizeFormulaMaterialPlatforms(platforms.value),
      };
    } catch { invalid('平台限制包含未知平台'); }
  }
  if (input.voiceOver !== undefined) {
    const voiceOver = object(input.voiceOver);
    if (!Number.isSafeInteger(voiceOver.expectedRevision) || (voiceOver.expectedRevision as number) < 0
      || (voiceOver.value !== null && typeof voiceOver.value !== 'boolean')
      || Object.keys(voiceOver).some(key => !['expectedRevision', 'value'].includes(key))) invalid('镜头类型格式无效');
    output.voiceOver = voiceOver as unknown as FormulaMaterialDetailsInput['voiceOver'];
  }
  if (input.logicalCode !== undefined) {
    const code = object(input.logicalCode);
    if (typeof code.bindingId !== 'string' || !code.bindingId || (code.expected !== null && typeof code.expected !== 'string')
      || typeof code.value !== 'string' || Object.keys(code).some(key => !['bindingId', 'expected', 'value'].includes(key))) invalid('编号格式无效');
    output.logicalCode = code as unknown as FormulaMaterialDetailsInput['logicalCode'];
  }
  return output;
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function assignmentSnapshot(value: FormulaMaterialDetailAssignment | null): FormulaMaterialDetailAssignmentSnapshot | null {
  return value ? { revision: value.revision, platforms: value.platforms, voiceOver: value.voiceOver } : null;
}

function rangeSnapshot(saved: ReturnType<typeof readFormulaAssetRanges>['items'][number]['saved']) {
  return saved ? {
    id: saved.id,
    revision: saved.revision,
    ranges: saved.ranges.map(({ label, inUs, outUs, protected: protection }) => ({
      label, inUs, outUs,
      protected: protection ? { inUs: protection.inUs, outUs: protection.outUs } : null,
    })),
  } : null;
}

function ensureBinding(
  db: Database.Database,
  collectionId: string,
  assetId: string,
  bindingId: string,
): { id: string; logicalCode: string | null } {
  const row = db.prepare(`SELECT id,logicalCode FROM live_mixcut_formula_asset_bindings
    WHERE id=? AND collectionId=? AND assetId=?`).get(bindingId, collectionId, assetId) as
    { id: string; logicalCode: string | null } | undefined;
  if (!row) throw new BatchDomainError('not_found', '这条编号来源不在当前素材中');
  return row;
}

function ensureAssetInCollection(db: Database.Database, collectionId: string, assetId: string): void {
  if (!db.prepare('SELECT 1 FROM live_mixcut_formula_asset_bindings WHERE collectionId=? AND assetId=? LIMIT 1')
    .get(collectionId, assetId)) throw new BatchDomainError('not_found', '素材不在当前资料集合中');
}

function rangeProtection(
  item: FormulaMaterialViewItem,
  notes: readonly FormulaMaterialNoteItem[],
  saved: ReturnType<typeof readFormulaAssetRanges>['items'][number]['saved'],
): { inUs: number; outUs: number } | null {
  const spans: Array<{ inUs: number; outUs: number }> = [];
  for (const range of saved?.ranges ?? []) {
    if (range.protected) spans.push({ inUs: range.protected.inUs, outUs: range.protected.outUs });
  }
  const action = item.analysis?.action;
  if (action && (action.doneUs ?? action.endUs) > action.startUs) {
    // 动作打点不能把保护区间伸出正片边界；有效片段本身就是硬边界。
    const boundary = item.analysis?.boundary;
    const protectedInUs = Math.max(action.startUs, boundary?.startUs ?? 0);
    const protectedOutUs = Math.min(action.doneUs ?? action.endUs, boundary?.endUs ?? Number.POSITIVE_INFINITY);
    if (protectedOutUs > protectedInUs) spans.push({ inUs: protectedInUs, outUs: protectedOutUs });
  }
  for (const note of notes.filter(note => note.source.assetId === item.assetId)) {
    const speech = note.speech;
    if (speech?.status === 'transcribed' && speech.inUs !== null && speech.outUs !== null && speech.outUs > speech.inUs) {
      spans.push({ inUs: speech.inUs, outUs: speech.outUs });
    }
  }
  return spans.length ? {
    inUs: Math.min(...spans.map(span => span.inUs)),
    outUs: Math.max(...spans.map(span => span.outUs)),
  } : null;
}

function currentProfileContent(item: FormulaMaterialViewItem, note: FormulaMaterialNoteItem): FormulaMaterialContent {
  // 详情表单展示的是素材身份级有效值（可能来自同素材另一个来源的人工覆盖）。
  // 保存时以这份有效值为基线，只把本次真正改动的字段锁为人工，避免把旧
  // binding 的整份 profile 当基线而误锁其它来源已经补齐的字段。
  const base: FormulaMaterialContent = {
    description: item.description,
    category: item.category,
    sellingPoints: item.sellingPoints,
    actions: item.actions,
    speech: item.speech,
    evidence: note.profile?.content.evidence ?? [],
    ...(note.profile?.content.conflicts ? { conflicts: note.profile.content.conflicts } : {}),
  };
  return base;
}

function mergeProfileContent(
  content: FormulaMaterialContent,
  patch: NonNullable<FormulaMaterialDetailsInput['profile']>,
): FormulaMaterialContent {
  return {
    ...content,
    ...(patch.description === undefined ? {} : { description: patch.description }),
    ...(patch.category === undefined ? {} : { category: patch.category }),
    ...(patch.sellingPoints === undefined ? {} : { sellingPoints: patch.sellingPoints }),
    ...(patch.actions === undefined ? {} : { actions: patch.actions }),
    ...(patch.speech === undefined ? {} : { speech: patch.speech }),
  };
}

function currentBindingCode(db: Database.Database, collectionId: string, bindingId: string): string | null {
  return (db.prepare('SELECT logicalCode FROM live_mixcut_formula_asset_bindings WHERE id=? AND collectionId=?')
    .get(bindingId, collectionId) as { logicalCode: string | null } | undefined)?.logicalCode ?? null;
}

/**
 * 一次保存用户真正改动的资料字段。范围先用真实媒体核验，随后在同一事务中
 * 追加说明 profile、人工区间、平台/类型版本和编号；任一字段版本冲突则全不改。
 */
export async function saveFormulaMaterialDetails(
  db: Database.Database,
  projectId: string,
  batchId: string,
  inputValue: unknown,
  options: { signal?: AbortSignal; now?: Date } = {},
): Promise<FormulaMaterialDetailsSaveResult> {
  const input = assertInput(inputValue);
  assertFormulaBatch(db, projectId, batchId, true);
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) throw new BatchDomainError('not_found', '当前批次的资料集合不存在');
  ensureAssetInCollection(db, collection.id, input.assetId);
  if (input.profile) ensureBinding(db, collection.id, input.assetId, input.profile.bindingId);
  if (input.logicalCode) ensureBinding(db, collection.id, input.assetId, input.logicalCode.bindingId);

  const beforeView = readFormulaMaterialView(db, projectId, batchId);
  const beforeItem = beforeView.items.find(item => item.assetId === input.assetId);
  if (!beforeItem) throw new BatchDomainError('not_found', '素材不在当前资料集合中');
  let candidate: Awaited<ReturnType<typeof verifyFormulaCandidate>> = null;
  if (input.range) {
    if (input.range.inUs >= input.range.outUs) {
      throw new BatchDomainError('invalid_input', '有效片段起点必须小于终点');
    }
    const sources = listAssetSources(db, input.assetId)
      .filter(source => isFormalSourceKind(source.sourceKind))
      .map(source => ({ id: source.id, location: source.locationJson }));
    candidate = await verifyFormulaCandidate(db, projectId, input.assetId, beforeItem.contentFingerprint, sources,
      options.signal ?? new AbortController().signal);
    if (!candidate) throw new BatchDomainError('conflict', '无法核验原片，文件可能缺失、损坏或内容已变化');
    if (input.range.outUs > candidate.media.durationUs) {
      throw new BatchDomainError('invalid_input',
        `有效片段终点超出原片实际时长（${(candidate.media.durationUs / 1_000_000).toFixed(2)} 秒）`);
    }
  }

  const now = options.now ?? new Date();
  const write = db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const currentView = readFormulaMaterialView(db, projectId, batchId);
    const currentItem = currentView.items.find(item => item.assetId === input.assetId);
    if (!currentItem) throw new BatchDomainError('not_found', '素材已不在当前资料集合中');
    const notes = readFormulaMaterialNotes(db, projectId, batchId);
    const ranges = readFormulaAssetRanges(db, projectId, batchId);
    const currentRange = ranges.items.find(item => item.assetId === input.assetId)?.saved ?? null;
    const currentDetails = readFormulaMaterialDetailAssignment(db, collection.id, input.assetId);
    const change: FormulaMaterialSavedDetailChange = { kind: 'material', assetId: input.assetId };

    if (input.profile) {
      const note = notes.items.find(item => item.bindingId === input.profile!.bindingId);
      if (!note || note.source.assetId !== input.assetId) throw new BatchDomainError('not_found', '说明来源不在当前素材中');
      if ((note.profile?.id ?? null) !== input.profile.expectedProfileId) {
        throw new BatchDomainError('conflict', '素材说明已在其他窗口更新，请重新读取后核对');
      }
      const nextContent = validateFormulaMaterialContent(
        mergeProfileContent(currentProfileContent(currentItem, note), input.profile),
        note.source,
        false,
        true,
      );
      const baseContent = currentProfileContent(currentItem, note);
      if (sameJson(baseContent, nextContent)) {
        // No effective change.
      } else {
        // 旧页一次提交整份内容；以素材身份级有效值为基线，只锁真正改动的字段。
        const manualFields = new Set<FormulaMaterialContentField>(note.profile?.manualFields ?? []);
        for (const field of FORMULA_MATERIAL_CONTENT_FIELDS) {
          if (input.profile[field] !== undefined && !sameJson(nextContent[field], baseContent[field])) {
            manualFields.add(field);
          }
        }
        const revision = (note.profile?.revision ?? 0) + 1;
        const id = randomUUID();
        db.prepare(`INSERT INTO live_mixcut_formula_material_profiles
          (id,collectionId,bindingId,revision,inputFingerprint,sourceJson,contentJson,origin,provenanceJson,createdAt)
          VALUES (?,?,?,?,?,?,?, 'manual', ?, ?)`)
          .run(id, collection.id, note.bindingId, revision, note.inputFingerprint, JSON.stringify(note.source),
            JSON.stringify(nextContent),
            JSON.stringify({ previousProfileId: note.profile?.id ?? null, basis: 'manual-details',
              manualFields: FORMULA_MATERIAL_CONTENT_FIELDS.filter(field => manualFields.has(field)) }),
            now.toISOString());
        change.profile = {
          bindingId: note.bindingId,
          beforeContent: baseContent,
          beforeProfileId: note.profile?.id ?? null,
          afterProfileId: id,
          afterRevision: revision,
        };
      }
    }

    if (input.range) {
      const currentRevision = currentRange?.revision ?? 0;
      if (currentRevision !== input.range.expectedRevision) {
        throw new BatchDomainError('conflict', '有效片段已在其他窗口更新，请重新读取后核对');
      }
      if (!candidate) throw new BatchDomainError('conflict', '原片核验状态已失效，请重试');
      recheckFormulaCandidate(db, projectId, candidate);
      const protection = rangeProtection(currentItem, notes.items, currentRange);
      const parsed = parseFormulaAvailableRanges([{
        label: currentRange?.ranges[0]?.label ?? '有效片段',
        inUs: input.range.inUs,
        outUs: input.range.outUs,
        protected: protection,
      }], candidate.media.durationUs);
      const previousComparable = currentRange?.ranges.map(({ label, inUs, outUs, protected: protectionValue }) =>
        ({ label, inUs, outUs, protected: protectionValue })) ?? [];
      if (!sameJson(previousComparable, parsed)) {
        const revision = currentRevision + 1;
        const id = randomUUID();
        const content = {
          origin: 'manual' as const,
          audioStatus: 'pending' as const,
          mediaDurationUs: candidate.media.durationUs,
          ranges: parsed.map(range => ({ ...range, id: randomUUID() })),
        };
        db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges
          (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt)
          VALUES (?,?,?,?,?,?,?)`)
          .run(id, collection.id, input.assetId, currentItem.contentFingerprint, revision,
            JSON.stringify(content), now.toISOString());
        change.range = {
          contentFingerprint: currentItem.contentFingerprint,
          mediaDurationUs: candidate.media.durationUs,
          before: rangeSnapshot(currentRange),
          after: { id, revision },
        };
      }
    }

    if (input.platforms || input.voiceOver) {
      const expected = input.platforms?.expectedRevision ?? input.voiceOver!.expectedRevision;
      if ((currentDetails?.revision ?? 0) !== expected) {
        throw new BatchDomainError('conflict', '平台或镜头类型已在其他窗口更新，请重新读取后核对');
      }
      const nextPlatforms = input.platforms
        ? input.platforms.value
        : currentDetails?.platforms ?? null;
      const nextVoiceOver = input.voiceOver
        ? input.voiceOver.value
        : currentDetails?.voiceOver ?? null;
      if (!currentDetails
        || !sameJson(currentDetails.platforms, nextPlatforms)
        || currentDetails.voiceOver !== nextVoiceOver) {
        const after = appendFormulaMaterialDetailAssignment(
          db,
          collection.id,
          input.assetId,
          (currentDetails?.revision ?? 0) + 1,
          { platforms: nextPlatforms, voiceOver: nextVoiceOver },
          now,
        );
        change.details = {
          before: assignmentSnapshot(currentDetails),
          after: assignmentSnapshot(after)!,
        };
      }
    }

    if (input.logicalCode) {
      const binding = ensureBinding(db, collection.id, input.assetId, input.logicalCode.bindingId);
      if (binding.logicalCode !== input.logicalCode.expected) {
        throw new BatchDomainError('conflict', '素材编号已在其他窗口更新，请重新读取后核对');
      }
      let code: string;
      try { code = normalizeLogicalCode(input.logicalCode.value); }
      catch { throw new BatchDomainError('invalid_input', '素材编号须为完整的字母加数字，例如 G1、VO13'); }
      if (code !== binding.logicalCode) {
        db.prepare('UPDATE live_mixcut_formula_asset_bindings SET logicalCode=?,updatedAt=? WHERE id=?')
          .run(code, now.toISOString(), binding.id);
        change.logicalCode = {
          bindingId: binding.id,
          before: binding.logicalCode,
          after: code,
        };
      }
    }

    const changed = Boolean(change.profile || change.range || change.details || change.logicalCode);
    if (!changed) return { revision: currentView.revision, change: null };
    db.prepare('UPDATE live_mixcut_formula_collections SET revision=revision+1,updatedAt=? WHERE id=?')
      .run(now.toISOString(), collection.id);
    return { revision: currentView.revision + 1, change };
  });
  return write.immediate();
}

function currentProfile(db: Database.Database, bindingId: string): { id: string; revision: number; contentJson: string; inputFingerprint: string; sourceJson: string } | null {
  return db.prepare(`SELECT id,revision,contentJson,inputFingerprint,sourceJson
    FROM live_mixcut_formula_material_profiles WHERE bindingId=? ORDER BY revision DESC LIMIT 1`)
    .get(bindingId) as { id: string; revision: number; contentJson: string; inputFingerprint: string; sourceJson: string } | undefined ?? null;
}

/**
 * 撤销一次素材资料修改。先核对所有受影响字段的当前值/版本，再在同一事务
 * 恢复；任一字段被其他窗口改过则整条撤销拒绝，不部分覆盖。
 */
export function undoFormulaMaterialDetails(
  db: Database.Database,
  projectId: string,
  batchId: string,
  changeValue: unknown,
  now = new Date(),
): { revision: number } {
  const change = object(changeValue) as unknown as FormulaMaterialSavedDetailChange;
  if (change.kind !== 'material' || typeof change.assetId !== 'string' || !change.assetId
    || (!change.profile && !change.range && !change.details && !change.logicalCode)) {
    throw new BatchDomainError('invalid_input', '撤销记录不完整');
  }
  assertFormulaBatch(db, projectId, batchId, true);
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) throw new BatchDomainError('not_found', '当前批次的资料集合不存在');
  ensureAssetInCollection(db, collection.id, change.assetId);
  const write = db.transaction(() => {
    assertFormulaBatch(db, projectId, batchId, true);
    const notes = readFormulaMaterialNotes(db, projectId, batchId);
    const ranges = readFormulaAssetRanges(db, projectId, batchId);
    const currentRange = ranges.items.find(item => item.assetId === change.assetId)?.saved ?? null;
    const currentDetails = readFormulaMaterialDetailAssignment(db, collection.id, change.assetId);

    // 全部字段先核对。任何一项冲突都尚未写业务值。
    if (change.profile) {
      const note = notes.items.find(item => item.bindingId === change.profile!.bindingId);
      if (!note || note.source.assetId !== change.assetId) throw new BatchDomainError('not_found', '说明来源已不存在');
      if ((note.profile?.id ?? null) !== change.profile.afterProfileId) {
        throw new BatchDomainError('conflict', '素材说明已更新，无法撤销；请重新核对当前资料');
      }
    }
    if (change.range) {
      if (!currentRange || currentRange.id !== change.range.after.id
        || currentRange.revision !== change.range.after.revision) {
        throw new BatchDomainError('conflict', '有效片段已更新，无法撤销；请重新核对当前资料');
      }
      if (!change.range.before && (!Number.isSafeInteger(change.range.mediaDurationUs) || change.range.mediaDurationUs <= 0)) {
        throw new BatchDomainError('invalid_input', '撤销记录缺少原片时长');
      }
    }
    if (change.details) {
      if (!currentDetails || currentDetails.revision !== change.details.after.revision
        || !sameJson(currentDetails.platforms, change.details.after.platforms)
        || currentDetails.voiceOver !== change.details.after.voiceOver) {
        throw new BatchDomainError('conflict', '平台或镜头类型已更新，无法撤销；请重新核对当前资料');
      }
      if (change.details.before && change.details.before.platforms !== null) {
        normalizeFormulaMaterialPlatforms(change.details.before.platforms);
      }
      if (change.details.before
        && change.details.before.voiceOver !== null && typeof change.details.before.voiceOver !== 'boolean') {
        throw new BatchDomainError('invalid_input', '撤销记录中的镜头类型无效');
      }
    }
    if (change.logicalCode) {
      ensureBinding(db, collection.id, change.assetId, change.logicalCode.bindingId);
      if (currentBindingCode(db, collection.id, change.logicalCode.bindingId) !== change.logicalCode.after) {
        throw new BatchDomainError('conflict', '素材编号已更新，无法撤销；请重新核对当前资料');
      }
      if (change.logicalCode.before !== null) normalizeLogicalCode(change.logicalCode.before);
    }

    if (change.profile) {
      const note = notes.items.find(item => item.bindingId === change.profile!.bindingId)!;
      const latest = currentProfile(db, note.bindingId);
      if (!latest) throw new BatchDomainError('conflict', '素材说明已变化，无法撤销');
      const beforeContent = validateFormulaMaterialContent(change.profile.beforeContent, note.source, false);
      db.prepare(`INSERT INTO live_mixcut_formula_material_profiles
        (id,collectionId,bindingId,revision,inputFingerprint,sourceJson,contentJson,origin,provenanceJson,createdAt)
        VALUES (?,?,?,?,?,?,?, 'manual', ?, ?)`)
        .run(randomUUID(), collection.id, note.bindingId, latest.revision + 1,
          latest.inputFingerprint, latest.sourceJson, JSON.stringify(beforeContent),
          JSON.stringify({ basis: 'undo', previousProfileId: change.profile.afterProfileId }), now.toISOString());
    }
    if (change.range) {
      const latest = currentRange!;
      const rangesToRestore = parseFormulaAvailableRanges(
        change.range.before?.ranges ?? [],
        change.range.mediaDurationUs,
      );
      db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges
        (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt)
        VALUES (?,?,?,?,?,?,?)`)
        .run(randomUUID(), collection.id, change.assetId, change.range.contentFingerprint,
          latest.revision + 1,
          JSON.stringify({
            origin: 'manual',
            audioStatus: 'pending',
            mediaDurationUs: change.range.mediaDurationUs,
            ranges: rangesToRestore.map(range => ({ ...range, id: randomUUID() })),
          }), now.toISOString());
    }
    if (change.details) {
      appendFormulaMaterialDetailAssignment(
        db,
        collection.id,
        change.assetId,
        currentDetails!.revision + 1,
        {
          platforms: change.details.before?.platforms == null
            ? null : normalizeFormulaMaterialPlatforms(change.details.before.platforms),
          voiceOver: change.details.before?.voiceOver ?? null,
        },
        now,
      );
    }
    if (change.logicalCode) {
      db.prepare('UPDATE live_mixcut_formula_asset_bindings SET logicalCode=?,updatedAt=? WHERE id=?')
        .run(change.logicalCode.before === null ? null : normalizeLogicalCode(change.logicalCode.before),
          now.toISOString(), change.logicalCode.bindingId);
    }
    const currentRevision = (getFormulaCollection(db, projectId, batchId)?.revision ?? 0);
    db.prepare('UPDATE live_mixcut_formula_collections SET revision=revision+1,updatedAt=? WHERE id=?')
      .run(now.toISOString(), collection.id);
    return { revision: currentRevision + 1 };
  });
  return write.immediate();
}
