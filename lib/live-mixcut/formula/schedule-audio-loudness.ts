import type Database from 'better-sqlite3';
import type { TimelinePlan } from '../scheduling/types.ts';
import { resolveSourceFilePath } from '../media-catalog.ts';
import { measureAudioLoudnessCached, type AudioLoudnessFact } from '../audio-loudness.ts';
import { assertFormulaNarrationAudio } from './narration.ts';
import type { FormulaVerifiedCandidate } from './candidate-media.ts';
import type { FormulaVoiceNarrationStageResult } from './pipeline-v2.ts';
import { narrationSourceForSound } from './narration-source.ts';

export interface FormulaScheduleAudioLoudness extends AudioLoudnessFact {
  soundId: string;
  contentFingerprint: string;
  sourceInUs: number;
  sourceOutUs: number;
}

/**
 * 排时间存结果前测量每段实际人声。
 * 原声只测成片取用区间，配音测整句；测不出不阻断出片。
 */
export async function measureFormulaScheduleAudioLoudness(input: {
  db: Database.Database;
  projectId: string;
  timeline: TimelinePlan;
  narration: FormulaVoiceNarrationStageResult | null;
  verified: readonly FormulaVerifiedCandidate[];
  signal: AbortSignal;
}): Promise<FormulaScheduleAudioLoudness[]> {
  const byAsset = new Map(input.verified.map(candidate => [candidate.assetId, candidate]));
  const facts: FormulaScheduleAudioLoudness[] = [];
  for (const sound of input.timeline.sounds) {
    input.signal.throwIfAborted();
    let filePath: string;
    if (sound.kind === 'source') {
      if (!sound.assetId) throw new Error('排时间原声缺少素材身份');
      const candidate = byAsset.get(sound.assetId);
      if (!candidate) throw new Error(`排时间原声素材无法定位：${sound.fileName ?? sound.assetId}`);
      filePath = resolveSourceFilePath(candidate.location);
    } else {
      const source = narrationSourceForSound(input.narration, sound);
      if (!source) throw new Error('排时间配音缺少已核验文件');
      filePath = assertFormulaNarrationAudio(input.projectId, source.text, source.audio);
    }
    const fact = await measureAudioLoudnessCached(input.db, {
      contentFingerprint: sound.contentFingerprint,
      sourceInUs: sound.sourceInUs,
      sourceOutUs: sound.sourceOutUs,
      filePath,
      channels: sound.kind === 'source' ? byAsset.get(sound.assetId!)?.media.audioChannels
        : narrationSourceForSound(input.narration, sound)?.audio.channels,
      signal: input.signal,
    });
    facts.push({ soundId: sound.id, contentFingerprint: sound.contentFingerprint,
      sourceInUs: sound.sourceInUs, sourceOutUs: sound.sourceOutUs, ...fact });
  }
  return facts;
}
