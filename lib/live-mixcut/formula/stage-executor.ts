import type { BatchTaskExecutor } from '../executors.ts';
import { BatchDomainError } from '../errors.ts';
import { matchingScripts, readFormulaGenerationRequest, type FormulaGenerationRequest } from './generation.ts';
import { queueFormulaSelection, type FormulaStage } from './selection-store.ts';
import { planFormulaFixedLineMatching, planFormulaGenerationLineMatching, resolveFormulaLineMatchingModel } from './line-matching.ts';
import { formulaLineMatchUsage, insertFormulaLineMatch, readFormulaLineMatch } from './line-match-store.ts';
import { recheckSelectionFiles, selectFormulaOutput } from './selection.ts';
import { resolveFormulaJudgmentFallbackModel, resolveFormulaReplacementModel } from './replacements.ts';
import type { TextJsonModel } from '../../media-core/adapters/text-json.ts';
import { readFormulaStageOverrides } from './reselection.ts';
import { findReusableFormulaSpeech, queueFormulaSpeech, readFormulaSpeechStage } from './speech-store.ts';
import { resolveFormulaSpeechService } from './speech-provider.ts';
import { analyzeFormulaSourceSpeech, withCleanedSourceSpeech } from './source-speech.ts';
import { recheckFormulaCandidate, verifyFormulaCandidate, type FormulaVerifiedCandidate } from './candidate-media.ts';
import type { FormulaSelection } from './selection.ts';
import { selectFormulaOutputV2 } from './selection-v2.ts';
import { isFormulaRulesV2 } from './rules-version.ts';
import {
  queueFormulaV2Plan, readFormulaJudgmentStage, readFormulaVoiceStage, readFormulaVoiceNarrationInput,
  verifyFormulaVoicePlanFiles, recheckFormulaVoicePlanFiles,
  type FormulaJudgmentStageResult, type FormulaVoiceStageResult, type FormulaVoiceNarrationStageResult,
} from './pipeline-v2.ts';
import { verifyFormulaCandidateCached, recheckFormulaCandidateCached } from './candidate-cache.ts';
import { formulaSourceSpeechFromCache, readFormulaSourceSpeechCache } from './speech-cache.ts';
import {
  plannedLineForGeneration, speechCacheForGeneration, formulaGenerationMaterialSnapshot,
  formulaGenerationBoundaryForBinding, isVersionedFormulaMaterialSnapshot,
} from './generation-materials.ts';
import { buildFormulaSchedulePlan, formulaBatchShotUsage, readFormulaScheduleInput, readFormulaScheduleStage, readFormulaScheduleStageResult,
  scheduleScriptOf, verifyFormulaScheduleFiles, withFormulaFrozenActions, withFormulaFrozenTakeActions,
  type FormulaScheduleStageResult } from './schedule.ts';
import { measureFormulaScheduleAudioLoudness } from './schedule-audio-loudness.ts';
import { readPriorFormulaManualGapFills, withFormulaManualGapFillDecisions } from './manual-gap-line-takes.ts';
import { judgeFormulaFilm } from './judgment.ts';
import { assignFormulaVoice } from '../scheduling/voice.ts';
import { linesToNarrate } from '../scheduling/voice.ts';
import { mapFormulaAudio } from './audio-mapping.ts';
import { queueFormulaAudioMapping, readFormulaAudioMappingInput } from './audio-mapping-store.ts';
import { queueFormulaNarration, readFormulaNarrationInput, type FormulaNarrationStageResult } from './narration-store.ts';
import { assertFormulaNarrationAudio, synthesizeFormulaNarration, type FormulaNarrationResult } from './narration.ts';
import { alignUnifiedNarration, UNIFIED_NARRATION_VERSION } from './unified-narration-align.ts';
import { queueFormulaTimeline, readFormulaTimelineInput } from './timeline-store.ts';
import { buildFormulaTimeline } from './timeline.ts';
import { materializeFormulaOutput } from './output-store.ts';
import { checkBatchFormulaExecution } from '../batch-renderer.ts';
import { formulaExecutionContentHash, formulaExecutionInputKey, type FormulaExecutionResult } from './execution-store.ts';
import { MEDIA_DURATION_BASIS_VERSION } from '../media-duration-basis.ts';
import { resolveFullRenderContract } from '../cover-contract.ts';
import { createBatchTask } from '../tasks.ts';
import path from 'node:path';
import { dataRoot } from '../../data-root.ts';
import { ensureBgmTrackLoudness } from '../../media-core/bgm-loudness.ts';
import { buildCoverRenderTaskRequestKey } from '../render-task-key.ts';
import { readFrozenFormulaManualAudio } from './manual-audio-mapping.ts';

/** 模型是外部服务边界；生产与隔离验收均使用同一个任务执行和提交流程。 */
export function createFormulaStageExecutor(resolveModel: (request: FormulaGenerationRequest, projectId: string,
  purpose?: 'replacement' | 'audio_mapping' | 'judgment') => Promise<TextJsonModel | null>
  = resolveFormulaReplacementModel, resolveMatchingModel = resolveFormulaLineMatchingModel): BatchTaskExecutor {
  return {
    workTypes: ['formula_stage'],
    async execute({ db, claim, signal, reportProgress }) {
      if (!claim.task.batchId || claim.task.targetKind !== 'formula_stage') throw new BatchDomainError('invalid_input', '公式任务目标无效');
      const stage = db.prepare('SELECT * FROM live_mixcut_formula_execution_stages WHERE id=?').get(claim.task.targetId) as
        (Omit<FormulaStage, 'kind'> & { kind: 'select' | 'source_speech' | 'audio_mapping' | 'narration' | 'timeline' | 'execution'
          | 'judgment' | 'voice' | 'voice_narration' | 'schedule'; selectionStageId: string }) | undefined;
      if (!stage) throw new BatchDomainError('invalid_input', '尚不支持此公式制作阶段');
      const request = readFormulaGenerationRequest(db, claim.task.projectId, claim.task.batchId, stage.requestId);
      const output = request.outputs.find(item => item.planId === stage.planId);
      if (!output) throw new BatchDomainError('conflict', '公式阶段与输出身份不一致');
      if (stage.kind === 'execution') {
        const check = db.prepare('SELECT outputVersionId,inputKey,sourceKind FROM live_mixcut_formula_execution_lineage WHERE id=?')
          .get(stage.id) as { outputVersionId: string; inputKey: string; sourceKind: 'timeline' | 'schedule' } | undefined;
        if (!check) throw new BatchDomainError('conflict', '执行检查记录不存在');
        const resultTable = check.sourceKind === 'schedule'
          ? 'live_mixcut_stage_results' : 'live_mixcut_stage_results';
        const current = () => {
          const row = db.prepare(`SELECT o.arrangementJson FROM live_mixcut_output_versions o JOIN live_mixcut_output_plans p ON p.currentVersionId=o.id
            WHERE o.id=? AND p.id=? AND p.batchVersionId=?`).get(check.outputVersionId, stage.planId, request.batchVersionId) as { arrangementJson: string } | undefined;
          if (!row) throw new BatchDomainError('conflict', '执行检查已被新的成片版本替代');
          const arrangement = JSON.parse(row.arrangementJson) as Record<string, unknown>;
          if (formulaExecutionInputKey(db, check.outputVersionId, arrangement) !== check.inputKey) throw new BatchDomainError('conflict', '成片已修改，等待新的执行检查');
          return arrangement;
        };
        current();
        reportProgress({ phase: 'formula_execution', description: '检查实际画面、声音、字幕和包装', percent: null });
        const verified = await checkBatchFormulaExecution({ db, projectId: claim.task.projectId, batchId: claim.task.batchId,
          batchVersionId: request.batchVersionId, planId: stage.planId, outputVersionId: check.outputVersionId, signal });
        const contentContractHash = formulaExecutionContentHash(verified.contract);
        return { commit() {
          const arrangement = current();
          verified.recheck();
          if (contentContractHash !== formulaExecutionContentHash(resolveFullRenderContract(db, check.outputVersionId))) {
            throw new BatchDomainError('conflict', '检查期间制作输入已改变');
          }
          const result: FormulaExecutionResult = { version: 2, status: 'ready', executionReady: true,
            durationBasisVersion: MEDIA_DURATION_BASIS_VERSION,
            outputVersionId: check.outputVersionId, checkedEditRevision: verified.contract.editRevision, contentContractHash,
            audioMode: verified.audioMode, contract: verified.contract, checkedAt: new Date().toISOString() };
          db.prepare(`INSERT INTO ${resultTable} (stageId,resultJson,createdAt) VALUES (?,?,?)`)
            .run(stage.id, JSON.stringify(result), result.checkedAt);
          arrangement.productionReady = true;
          arrangement.formulaExecution = { stageId: stage.id, contentContractHash };
          arrangement.blockers = (Array.isArray(arrangement.blockers) ? arrangement.blockers : []).filter(value => value !== 'formula_execution_pending');
          db.prepare('UPDATE live_mixcut_output_versions SET arrangementJson=? WHERE id=?').run(JSON.stringify(arrangement), check.outputVersionId);
          createBatchTask(db, claim.task.projectId, { batchId: claim.task.batchId!, workType: 'render', targetKind: 'output_version_cover',
            targetId: check.outputVersionId, requestKey: buildCoverRenderTaskRequestKey(check.outputVersionId, verified.contract.coverContractHash) });
          return { resultJson: result, progress: { phase: 'formula_execution_done', percent: 1, description: '制作检查通过，正在准备审片封面' } };
        } };
      }
      if (stage.kind === 'judgment') {
        const existing = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(stage.id) as
          { resultJson: string } | undefined;
        if (existing) return { commit() {
          queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.selectionStageId, planId: stage.planId }, request, output);
          return { resultJson: JSON.parse(existing.resultJson) };
        } };
        const input = readFormulaJudgmentStage(db, stage.id).input;
        reportProgress({ phase: 'formula_judgment', description: '判断哪行文案和哪段口播意思相近，排出相关素材', percent: null });
        const empty = !input.judgment.voiceOvers.length && !input.judgment.materials.length;
        const view = empty
          ? { judgment: { similar: [], bestVo: null, related: [] }, provider: { id: 'none', name: '无需判断', model: 'none' }, cached: false }
          : await (async () => {
            const model = await resolveModel(request, claim.task.projectId, 'judgment');
            if (!model) throw new BatchDomainError('invalid_input', 'AI 判断使用的脚本模型未配置或不可用，请到设置中检查后重试');
            const fallback = await resolveFormulaJudgmentFallbackModel(request);
            return judgeFormulaFilm(db, claim.task.projectId, input.judgment, model, signal, fallback);
          })();
        signal.throwIfAborted();
        const result: FormulaJudgmentStageResult = { status: 'ready', algorithmVersion: 'formula-judgment-stage/1',
          executionReady: false, judgment: view.judgment, provider: view.provider, cached: view.cached };
        return { commit() {
          db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
            .run(stage.id, JSON.stringify(result), new Date().toISOString());
          queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.selectionStageId, planId: stage.planId }, request, output);
          return { resultJson: result, progress: { phase: 'formula_judgment_done', percent: 1, description: 'AI 判断已保存，等待定声音' } };
        } };
      }
      if (stage.kind === 'voice') {
        const existing = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(stage.id) as
          { resultJson: string } | undefined;
        if (existing) return { commit() {
          queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.selectionStageId, planId: stage.planId }, request, output);
          return { resultJson: JSON.parse(existing.resultJson) };
        } };
        const input = readFormulaVoiceStage(db, stage.id).input;
        reportProgress({ phase: 'formula_voice', description: '按文案定原声、配音和画面', percent: null });
        let plan;
        try { plan = assignFormulaVoice(input); }
        catch (error) { throw new BatchDomainError('invalid_input', `定声音失败：${error instanceof Error ? error.message : String(error)}`); }
        signal.throwIfAborted();
        const verified = await verifyFormulaVoicePlanFiles(db, claim.task.projectId, request, plan, signal);
        signal.throwIfAborted();
        const fallback = input.unifiedNarrationFallback;
        const result: FormulaVoiceStageResult = { status: 'ready', algorithmVersion: 'formula-voice/1', executionReady: false,
          mode: plan.mode, plan, narrationLines: linesToNarrate(plan), missingCodes: plan.missingCodes,
          ...(fallback ? { narrationMode: 'per-line/1' as const, unifiedNarrationFallback: fallback }
            : input.unifiedNarrationVersion === UNIFIED_NARRATION_VERSION ? { narrationMode: 'single-take/1' as const } : {}) };
        return { commit() {
          recheckFormulaVoicePlanFiles(db, claim.task.projectId, verified);
          db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
            .run(stage.id, JSON.stringify(result), new Date().toISOString());
          queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.selectionStageId, planId: stage.planId }, request, output);
          return { resultJson: result, progress: { phase: 'formula_voice_done', percent: 1,
            description: result.narrationLines.length ? `已定声音，等待合成 ${result.narrationLines.length} 行配音` : '全部文案由原声覆盖，无需配音' } };
        } };
      }
      if (stage.kind === 'voice_narration') {
        const existing = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(stage.id) as
          { resultJson: string } | undefined;
        if (existing) return { commit() {
          queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.selectionStageId, planId: stage.planId }, request, output);
          return { resultJson: JSON.parse(existing.resultJson) };
        } };
        const input = readFormulaVoiceNarrationInput(db, stage.id);
        const singleTake = input.unifiedNarrationVersion === UNIFIED_NARRATION_VERSION
          && !input.unifiedNarrationFallback && !input.externalNarration;
        if (singleTake) {
          const wholeText = input.items.map(item => item.text).join('\n');
          reportProgress({ phase: 'formula_voice_narration', description: '整稿配音一次合成，并把真实逐词时间对齐回原文行', percent: 0.1 });
          let synthesized: FormulaNarrationResult;
          try {
            synthesized = await synthesizeFormulaNarration(db, claim.task.projectId, {
              text: wholeText, service: input.service, forceRealign: claim.attempt.attemptNumber > 1,
            }, signal);
          } catch (error) {
            signal.throwIfAborted();
            if (error instanceof BatchDomainError) throw new BatchDomainError(error.code, `整稿配音合成失败：${error.message}`);
            throw new BatchDomainError('conflict', '整稿配音合成失败，请检查服务后重试或显式回退逐行配音');
          }
          signal.throwIfAborted();
          if (synthesized.status === 'needs_alignment') {
            throw new BatchDomainError('conflict',
              `整稿配音未可靠对齐：${synthesized.message} 可重试对齐（复用已保存的整段声音），或显式回退逐行配音。`);
          }
          if (synthesized.status !== 'ready') {
            throw new BatchDomainError('conflict', `整稿配音合成失败：${synthesized.message} 可重试或显式回退逐行配音。`);
          }
          const aligned = alignUnifiedNarration({
            lines: input.items.map(item => ({ lineIndex: item.lineIndex, text: item.text })),
            words: synthesized.audio.words, durationUs: synthesized.audio.durationUs,
          });
          if (!aligned.ok) {
            const error = aligned.error;
            throw new BatchDomainError('conflict',
              `整稿配音未可靠对齐（${error.code}）：${error.message}。可重试对齐，或显式回退逐行配音（保留原逐行方案）。`);
          }
          const alignment = aligned.alignment;
          const result: FormulaVoiceNarrationStageResult = {
            status: 'ready', algorithmVersion: 'formula-narration-stage/2', executionReady: false,
            items: [], narrationMode: 'single-take/1',
            unifiedNarration: {
              version: UNIFIED_NARRATION_VERSION, alignmentVersion: alignment.alignmentVersion,
              pausePolicy: alignment.pausePolicy, text: alignment.text, audio: synthesized.audio,
              lines: alignment.lines, words: alignment.words,
            },
          };
          return { commit() {
            try { assertFormulaNarrationAudio(claim.task.projectId, alignment.text, synthesized.audio); }
            catch (error) {
              if (error instanceof BatchDomainError) {
                throw new BatchDomainError(error.code, `整稿配音提交校验失败：${error.message}`);
              }
              throw error;
            }
            db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
              .run(stage.id, JSON.stringify(result), new Date().toISOString());
            queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.selectionStageId, planId: stage.planId }, request, output);
            return { resultJson: result, progress: { phase: 'formula_voice_narration_done', percent: 1,
              description: '整稿配音已对齐保存，正在排时间' } };
          } };
        }
        const items: FormulaVoiceNarrationStageResult['items'] = [];
        for (const item of input.items) {
          reportProgress({ phase: 'formula_voice_narration', description: input.externalNarration ? '核验已确认的整篇外部配音和字幕' : '只为要配音的文案合成声音', completed: items.length,
            total: input.items.length, percent: items.length / input.items.length });
          const narration = input.externalNarration?.audio
            ? { status: 'ready' as const, audio: input.externalNarration.audio }
            : await synthesizeFormulaNarration(db, claim.task.projectId, { text: item.text, service: input.service }, signal);
          if (narration.status !== 'ready') throw new BatchDomainError('conflict', narration.message);
          items.push({ ...item, audio: narration.audio });
        }
        signal.throwIfAborted();
        const result: FormulaVoiceNarrationStageResult = { status: 'ready', algorithmVersion: 'formula-narration-stage/2',
          executionReady: false, items,
          ...(input.unifiedNarrationFallback ? { narrationMode: 'per-line/1' as const,
            unifiedNarrationFallback: input.unifiedNarrationFallback } : {}) };
        return { commit() {
          for (const item of items) assertFormulaNarrationAudio(claim.task.projectId, item.text, item.audio);
          db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
            .run(stage.id, JSON.stringify(result), new Date().toISOString());
          queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.selectionStageId, planId: stage.planId }, request, output);
          return { resultJson: result, progress: { phase: 'formula_voice_narration_done', percent: 1,
            description: '配音已保存，正在排时间' } };
        } };
      }
      if (stage.kind === 'schedule') {
        const existing = readFormulaScheduleStageResult(db, stage.id);
        if (existing) return { commit() {
          queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.selectionStageId, planId: stage.planId }, request, output);
          return { resultJson: existing };
        } };
        const schedule = readFormulaScheduleStage(db, stage.id);
        const input = readFormulaScheduleInput(db, schedule);
        reportProgress({ phase: 'formula_schedule', description: '按实际配音时长排出画面、声音、字幕和审片标记', percent: null });
        for (const track of request.input.musicPool ?? []) {
          await ensureBgmTrackLoudness(db, path.join(dataRoot(), 'storage'), track.trackId, signal);
        }
        signal.throwIfAborted();
        // 人工补镜优先：这条成片此前人工补好的句子，重试重排后仍用人工取段，
        // 自动结果即使这次找到了候选也不能顶掉人工决定（ADR-0007）。
        const manualFills = readPriorFormulaManualGapFills(db, claim.task.projectId, output.planId);
        const scheduleInput = withFormulaManualGapFillDecisions({
          plan: input.plan.plan,
          materials: withFormulaFrozenActions(input.voiceStage.input.materials, request),
          lineTakes: withFormulaFrozenTakeActions(input.voiceStage.input.lineTakes, request) ?? [],
        }, manualFills);
        const timeline = buildFormulaSchedulePlan({ script: scheduleScriptOf(request, output, input.voiceStage.input.script.codes),
          batchUsage: formulaBatchShotUsage(request, output),
          plan: scheduleInput.plan,
          materials: scheduleInput.materials,
          lineTakes: scheduleInput.lineTakes,
          judgment: input.voiceStage.input.judgment, narration: input.narration,
          ...(request.input.editorialRulesVersion ? { editorialRulesVersion: request.input.editorialRulesVersion } : {}),
          ...(request.input.cutFitVersion ? { cutFitVersion: request.input.cutFitVersion } : {}),
          ...(schedule.input.unifiedNarrationVersion ? { unifiedNarrationVersion: schedule.input.unifiedNarrationVersion } : {}) });
        signal.throwIfAborted();
        const files = await verifyFormulaScheduleFiles(db, claim.task.projectId, request, timeline, signal);
        signal.throwIfAborted();
        const audioLoudness = await measureFormulaScheduleAudioLoudness({ db, projectId: claim.task.projectId,
          timeline, narration: input.narration, verified: files.verified, signal });
        signal.throwIfAborted();
        const result: FormulaScheduleStageResult = { status: 'planned', algorithmVersion: 'formula-schedule/1',
          executionReady: false, reviewStatus: 'pending', voiceStageId: schedule.voiceStageId,
          narrationStageId: schedule.narrationStageId, plan: scheduleInput.plan, timeline,
          lineGaps: timeline.lineGaps, audioLoudness, warnings: timeline.warnings };
        return { commit() {
          files.recheck();
          db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
            .run(stage.id, JSON.stringify(result), new Date().toISOString());
          queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.selectionStageId, planId: stage.planId }, request, output);
          return { resultJson: result, progress: { phase: 'formula_schedule_done', percent: 1,
            description: `已排出 ${(timeline.totalDurationUs / 1e6).toFixed(1)} 秒成片，正在检查制作条件` } };
        } };
      }
      if (stage.kind === 'timeline') {
        const existing = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(stage.id) as { resultJson: string } | undefined;
        if (existing) return { commit() {
          materializeFormulaOutput(db, claim.task.projectId, claim.task.batchId!, stage.id, request);
          return { resultJson: JSON.parse(existing.resultJson) };
        } };
        const { input, selection } = readFormulaTimelineInput(db, stage.id, request, stage.planId);
        reportProgress({ phase: 'formula_timeline', description: '按实际声音安排画面与字幕时间', percent: null });
        const verified: FormulaVerifiedCandidate[] = [];
        for (const slot of selection.slots) {
          if (verified.some(item => item.assetId === slot.assetId)) continue;
          const candidate = slot.candidate!;
          const actual = await verifyFormulaCandidate(db, claim.task.projectId, candidate.assetId, candidate.contentFingerprint,
            [{ id: candidate.sourceId, location: candidate.location }], signal);
          if (!actual) throw new BatchDomainError('conflict', '排片所需原片无法核验，请恢复同一内容后重试');
          verified.push(actual);
        }
        const verifyNarrations = () => {
          for (const item of input.narration?.result.items ?? []) assertFormulaNarrationAudio(claim.task.projectId, item.text, item.audio);
        };
        verifyNarrations();
        const result = buildFormulaTimeline(input);
        if (result.status === 'waiting_audio') throw new BatchDomainError('conflict', '排片所需声音尚未齐全');
        signal.throwIfAborted();
        return { commit() {
          for (const candidate of verified) recheckFormulaCandidate(db, claim.task.projectId, candidate);
          verifyNarrations();
          db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
            .run(stage.id, JSON.stringify(result), new Date().toISOString());
          materializeFormulaOutput(db, claim.task.projectId, claim.task.batchId!, stage.id, request);
          return { resultJson: result, progress: { phase: 'formula_timeline_done', percent: 1,
            description: result.status === 'planned' ? '画面、声音与字幕已保存，正在检查制作条件' : '当前素材与声音无法满足时长要求，请查看原因' } };
        } };
      }
      if (stage.kind === 'narration') {
        const existing = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(stage.id) as { resultJson: string } | undefined;
        if (existing) return { commit() {
          queueFormulaTimeline(db, claim.task.projectId, claim.task.batchId!, stage.selectionStageId, request);
          return { resultJson: JSON.parse(existing.resultJson) };
        } };
        const input = readFormulaNarrationInput(db, stage.id, request, stage.planId);
        const items: FormulaNarrationStageResult['items'] = [];
        for (const narration of input.narrations) {
          reportProgress({ phase: 'formula_narration', description: input.externalNarration ? '核验已确认的外部配音和字幕' : '生成剩余文案的声音并对齐字幕', completed: items.length,
            total: input.narrations.length, percent: items.length / input.narrations.length });
          const result = input.externalNarration?.audio ? { status: 'ready' as const, audio: input.externalNarration.audio }
            : await synthesizeFormulaNarration(db, claim.task.projectId, { text: narration.text, service: input.service }, signal);
          if (result.status !== 'ready') throw new BatchDomainError('conflict', result.message);
          items.push({ ...narration, audio: result.audio });
        }
        signal.throwIfAborted();
        const result: FormulaNarrationStageResult = { status: 'ready', executionReady: false, algorithmVersion: 'formula-narration-stage/1', items };
        return { commit() {
          for (const item of items) assertFormulaNarrationAudio(claim.task.projectId, item.text, item.audio);
          db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
            .run(stage.id, JSON.stringify(result), new Date().toISOString());
          queueFormulaTimeline(db, claim.task.projectId, claim.task.batchId!, stage.selectionStageId, request);
          return { resultJson: result, progress: { phase: 'formula_narration_done', percent: 1,
            description: '配音及字幕时间已保存，等待按实际声音安排画面' } };
        } };
      }
      if (stage.kind === 'audio_mapping') {
        const existing = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(stage.id) as { resultJson: string } | undefined;
        if (existing) return { commit() {
          queueFormulaNarration(db, claim.task.projectId, claim.task.batchId!, stage.selectionStageId, request);
          queueFormulaTimeline(db, claim.task.projectId, claim.task.batchId!, stage.selectionStageId, request);
          return { resultJson: JSON.parse(existing.resultJson) };
        } };
        const { input, selection } = readFormulaAudioMappingInput(db, stage.id, request, stage.planId);
        reportProgress({ phase: 'formula_audio_mapping', description: '核对原声已说内容，分配剩余配音文案', percent: null });
        const manual = readFrozenFormulaManualAudio(db, stage.selectionStageId, input);
        const external = request.input.externalNarrations?.find(item => item.scriptKey === request.outputs.find(output => output.planId === stage.planId)?.scriptKey);
        const imported = external ? { confirmed: true, blocks: [{ kind: 'tts', text: external.text, slotIds: input.slots.map(slot => slot.slotId) }] } : undefined;
        const result = await mapFormulaAudio({ ...input, ...(manual ? { manual: manual.manual } : imported ? { manual: imported } : {}) },
          () => resolveModel(request, claim.task.projectId, 'audio_mapping'), signal);
        if (manual && result.status === 'mapped') result.manualVerification = manual.verification;
        else if (external && result.status === 'mapped') result.manualVerification = { revisionId: external.id, confirmedAt: external.createdAt };
        if (result.status === 'waiting_speech') throw new BatchDomainError('conflict', '声音映射所需原声记录尚未齐全');
        const verified: FormulaVerifiedCandidate[] = [];
        for (const slot of selection.slots) {
          if (verified.some(item => item.assetId === slot.assetId)) continue;
          const candidate = slot.candidate!;
          const actual = await verifyFormulaCandidate(db, claim.task.projectId, candidate.assetId, candidate.contentFingerprint,
            [{ id: candidate.sourceId, location: candidate.location }], signal);
          if (!actual) throw new BatchDomainError('conflict', '声音编排后原片无法核验，请恢复同一内容后重试');
          verified.push(actual);
        }
        signal.throwIfAborted();
        return { commit() {
          for (const candidate of verified) recheckFormulaCandidate(db, claim.task.projectId, candidate);
          db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
            .run(stage.id, JSON.stringify(result), new Date().toISOString());
          queueFormulaNarration(db, claim.task.projectId, claim.task.batchId!, stage.selectionStageId, request);
          queueFormulaTimeline(db, claim.task.projectId, claim.task.batchId!, stage.selectionStageId, request);
          return { resultJson: result, progress: { phase: 'formula_audio_mapping_done', percent: 1,
            description: result.status === 'mapped' ? '已分清原声与剩余文案，等待实际配音和时间编排' : '原声与文案存在需要处理的对应问题' } };
        } };
      }
      if (stage.kind === 'source_speech') {
        const existing = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(stage.id) as { resultJson: string } | undefined;
        if (existing) return { commit() {
          if (isFormulaRulesV2(request.rulesVersion)) {
            queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.selectionStageId, planId: stage.planId }, request, output);
          } else queueFormulaAudioMapping(db, claim.task.projectId, claim.task.batchId!, stage.selectionStageId, request);
          return { resultJson: JSON.parse(existing.resultJson) };
        } };
        const source = readFormulaSpeechStage(db, stage.id);
        const row = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(source.selectionStageId) as { resultJson: string } | undefined;
        const selection: FormulaSelection | null = row ? JSON.parse(row.resultJson) : null;
        const candidate = selection?.slots.find(slot => slot.assetId === source.assetId)?.candidate;
        // 别处有缺口不影响这条口播：只校验这一段原声与已保存的选片一致。
        if (!candidate || candidate.contentFingerprint !== source.contentFingerprint) {
          throw new BatchDomainError('conflict', '原声任务与已保存的选片不一致');
        }
        reportProgress({ phase: 'formula_source_speech', description: '核验原片并识别实际台词', percent: null });
        // 清洗要用冻结的计划台词判断「这句本来就以口令开头/结尾」；
        // 它只用于清洗，实际字幕仍来自识别出的演员原声。
        const plannedLine = plannedLineForGeneration(request, source.assetId);
        let checkAnalysisInput: (() => void) | undefined;
        let result = (() => {
          // 新快照已经冻结识别原文和逐字时间；执行只认快照，不读今天的缓存表。
          const snapshot = formulaGenerationMaterialSnapshot(request);
          const item = snapshot?.view.items.find(candidateItem => candidateItem.assetId === source.assetId);
          const frozenBindingId = source.bindingId ?? item?.sources
            .find(candidateSource => candidateSource.sourceId === candidate.sourceId)?.bindingId ?? null;
          const frozen = !source.manualSpeech
            ? speechCacheForGeneration(request, source.assetId, source.contentFingerprint, frozenBindingId)
            : null;
          const frozenBoundary = formulaGenerationBoundaryForBinding(request, frozenBindingId);
          const needsExactSpeech = !source.manualSpeech && (
            frozenBoundary?.route === 'speech_asr'
            || (snapshot !== null && snapshot !== undefined && isVersionedFormulaMaterialSnapshot(snapshot.structureVersion)
              && !frozenBindingId
              && Object.values(snapshot.boundaries?.byBinding ?? {})
                .some(boundary => boundary.assetId === source.assetId && boundary.route === 'speech_asr'))
          );
          if (!frozen && needsExactSpeech) {
            throw new BatchDomainError('conflict',
              '冻结的口播边界找不到对应 ASR 证据，不能改用同内容的另一条转写；请重新生成请求');
          }
          if (frozen) return formulaSourceSpeechFromCache(frozen, source.assetId, candidate.sourceId, plannedLine);
          // 「分析素材」已经识别过同一内容、同一服务：直接复用，不再调识别服务。
          const identity = !source.manualSpeech && source.service?.configured ? JSON.stringify(source.service.identity) : null;
          const cached = identity ? readFormulaSourceSpeechCache(db, claim.task.projectId, source.contentFingerprint, identity) : null;
          return cached ? formulaSourceSpeechFromCache(cached, source.assetId, candidate.sourceId, plannedLine) : null;
        })() ?? findReusableFormulaSpeech(db, claim.task.projectId, source) ?? await analyzeFormulaSourceSpeech(db, claim.task.projectId, { assetId: source.assetId,
          contentFingerprint: source.contentFingerprint, sources: [{ id: candidate.sourceId, location: candidate.location }], manualSpeech: source.manualSpeech,
          plannedLine, batchId: claim.task.batchId, onPrepared(media) { checkAnalysisInput = media.check; } },
        () => resolveFormulaSpeechService(source.service), signal);
        // 旧批次的识别结果在这里按同一份计划台词补做清洗，不再调用识别服务。
        result = withCleanedSourceSpeech(result, plannedLine);
        const frozenReference = formulaGenerationMaterialSnapshot(request)?.view.items
          .find(item => item.assetId === source.assetId)?.speechReference ?? null;
        if (frozenReference && result.status === 'transcribed' && result.cleaned
          && result.cleaned.text !== frozenReference.actualText) {
          throw new BatchDomainError('conflict', '实际原声与这次生成冻结的原声引用不一致，请恢复原片或创建新的生成请求');
        }
        signal.throwIfAborted();
        if (isFormulaRulesV2(request.rulesVersion)) {
          // 新规矩没有人工核对：识别服务真的出错就让这条成片失败、写明原因、可重试。
          if (result.status === 'needs_attention') throw new BatchDomainError('conflict', result.message);
        } else if (result.status === 'needs_attention' && ['source_unavailable', 'transcription_failed'].includes(result.reason)) {
          throw new BatchDomainError('conflict', result.message);
        }
        // 内容恢复为同一指纹可继续；发布时用本次核验的文件身份，不能沿用旧选片时的 mtime。
        const verified = isFormulaRulesV2(request.rulesVersion)
          ? await verifyFormulaCandidateCached(db, claim.task.projectId, source.assetId, source.contentFingerprint,
            [{ id: candidate.sourceId, location: candidate.location }], signal)
          : await verifyFormulaCandidate(db, claim.task.projectId, source.assetId, source.contentFingerprint,
            [{ id: candidate.sourceId, location: candidate.location }], signal);
        if (!verified) throw new BatchDomainError('conflict', '原声检查后原片无法核验，请恢复同一内容后重试');
        if (result.status !== 'needs_attention') result = { ...result, sourceId: verified.sourceId };
        signal.throwIfAborted();
        return { commit() {
          checkAnalysisInput?.();
          if (isFormulaRulesV2(request.rulesVersion)) recheckFormulaCandidateCached(db, claim.task.projectId, verified);
          else recheckFormulaCandidate(db, claim.task.projectId, verified);
          db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
            .run(stage.id, JSON.stringify(result), new Date().toISOString());
          if (isFormulaRulesV2(request.rulesVersion)) {
            queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.selectionStageId, planId: stage.planId }, request, output);
          } else queueFormulaAudioMapping(db, claim.task.projectId, claim.task.batchId!, stage.selectionStageId, request);
          return { resultJson: result, progress: { phase: 'formula_source_speech_done', percent: 1,
            description: result.status === 'transcribed' ? result.manualVerification ? '采用人工核对的台词和时间，等待编排与审片' : '原声台词已识别，等待逐条声音编排与审片'
              : result.status === 'no_speech' ? result.manualVerification ? '人工确认没有人声，等待编排其余声音' : '识别服务未检测到人声，等待编排其余声音'
                : result.status === 'no_audio_stream' ? '原片没有音轨，等待配置这条成片的配音' : result.message } };
        } };
      }
      const existing = db.prepare('SELECT resultJson FROM live_mixcut_stage_results WHERE stageId=?').get(stage.id) as { resultJson: string } | undefined;
      if (existing) return { commit() {
        const result = JSON.parse(existing.resultJson) as FormulaSelection;
        if (isFormulaRulesV2(request.rulesVersion)) {
          queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.id, planId: stage.planId }, request, output);
          return { resultJson: result };
        }
        queueFormulaSpeech(db, claim.task.projectId, claim.task.batchId!, { ...stage, kind: 'select' }, request, result);
        queueFormulaAudioMapping(db, claim.task.projectId, claim.task.batchId!, stage.id, request);
        return { resultJson: result };
      } };
    if (isFormulaRulesV2(request.rulesVersion)) {
      // 同稿第一份的持久任务负责配镜。其余份次等这一次判断提交后再排选片。
      const batchId = claim.task.batchId;
      const projectId = claim.task.projectId;
      const matchScript = request.input.scripts.find(script => script.key === output.scriptKey);
      const shouldMatch = request.input.backgroundMatching && !readFormulaLineMatch(db, output.planId);
      const snapshot = formulaGenerationMaterialSnapshot(request);
      if (shouldMatch && (!matchScript || !snapshot)) throw new BatchDomainError('conflict', '首次配镜缺少冻结的文案或素材依据');
      if (shouldMatch) reportProgress({ phase: 'formula_line_matching', description: '正在逐句匹配画面', percent: null });
      // 升级前创建的后台请求连固定稿也只有空槽，须按冻结公式补回逐句依据。
      const source = shouldMatch ? {
        scripts: matchingScripts(db, projectId, batchId, request.input, [matchScript!]),
        settings: request.input.settings, selectionRules: request.input.selectionRules, materialSnapshot: snapshot!,
        editorialRulesVersion: request.input.editorialRulesVersion,
      } : null;
      const documents = !source ? [] : source.scripts[0]!.codes !== undefined
        ? planFormulaFixedLineMatching(source, { usage: formulaLineMatchUsage(db, request.id, output.planId) })
        : await planFormulaGenerationLineMatching(db, projectId, source, {
          model: await resolveMatchingModel({ sessions: request.input.sessions, materialNotes: request.input.materialNotes, refId: request.id }),
          usage: () => formulaLineMatchUsage(db, request.id, output.planId), signal,
        });
      const result = await selectFormulaOutputV2(db, claim.task.projectId, request, output, signal, {
        document: documents.find(document => document.copyIndex === output.copyIndex),
        verify: (assetId, contentFingerprint, sources, verifySignal) =>
          verifyFormulaCandidateCached(db, claim.task.projectId, assetId, contentFingerprint, sources, verifySignal),
        onProgress: (completed, total) => reportProgress({ phase: 'formula_select', description: '按公式编号核验并选择素材',
          completed, total, percent: completed / total }),
      });
      signal.throwIfAborted();
      return { commit() {
        const siblings = new Set<string>();
        for (const document of documents) {
          const copy = request.outputs.find(item => item.scriptKey === output.scriptKey && item.copyIndex === document.copyIndex)!;
          insertFormulaLineMatch(db, { planId: copy.planId, projectId, batchId, requestId: request.id,
            scriptKey: output.scriptKey, inputFingerprint: document.inputFingerprint,
            modelIdentityJson: document.modelIdentity ? JSON.stringify(document.modelIdentity) : null, document });
          if (copy.planId !== output.planId) siblings.add(copy.planId);
          copy.slots = copy.slots.map(slot => ({ ...slot, logicalCode: document.lines[slot.clipId]?.code ?? '' }));
        }
        if (siblings.size) queueFormulaSelection(db, projectId, batchId, request.id, siblings);
        for (const slot of result.slots) if (slot.candidate) recheckFormulaCandidateCached(db, claim.task.projectId, slot.candidate);
        db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
          .run(stage.id, JSON.stringify(result), new Date().toISOString());
        queueFormulaV2Plan(db, claim.task.projectId, claim.task.batchId!, { id: stage.id, planId: stage.planId }, request, output);
        return { resultJson: result, progress: { phase: 'formula_select_done', percent: 1,
          description: result.missingCodes?.length
            ? `已选定文件；${result.missingCodes.length} 个缺号留给定声音替代` : '已选定文件，等待核验原声与 AI 判断' } };
      } };
    }
    const revised = readFormulaStageOverrides(db, stage.id);
    if (stage.revision > 1 && !revised) throw new BatchDomainError('conflict', '这次重选的输入记录缺失，不能沿用旧输入');
    const result = await selectFormulaOutput(db, claim.task.projectId, revised ? { ...request, seed: revised.seed } : request, output, signal, (completed, total) => {
      reportProgress({ phase: 'formula_select', description: '按公式编号核验并选择素材', completed, total, percent: completed / total });
    }, () => resolveModel(request, claim.task.projectId), revised?.overrides);
    signal.throwIfAborted();
    return { commit() {
      recheckSelectionFiles(db, claim.task.projectId, result);
      db.prepare('INSERT INTO live_mixcut_stage_results (stageId,resultJson,createdAt) VALUES (?,?,?)')
        .run(stage.id, JSON.stringify(result), new Date().toISOString());
      queueFormulaSpeech(db, claim.task.projectId, claim.task.batchId!, { ...stage, kind: 'select' }, request, result);
      queueFormulaAudioMapping(db, claim.task.projectId, claim.task.batchId!, stage.id, request);
      return { resultJson: result, progress: { phase: 'formula_select_done', percent: 1,
        description: result.status === 'selected' ? (result.slots.some(slot => slot.replacement || slot.manualReplacement)
          ? `已选定文件，替换 ${result.slots.filter(slot => slot.replacement || slot.manualReplacement).length} 处待审；等待核验声音和区间`
          : result.slots.every(slot => slot.rangeStatus === 'confirmed')
          ? '已选定文件与人工确认区间，等待核验声音和最终裁切' : '已选定文件，等待核验声音与可用区间')
          : '已检查公式，有缺失或不可用素材需要处理' } };
    } };
  },
};
}

export const formulaStageExecutor = createFormulaStageExecutor();
