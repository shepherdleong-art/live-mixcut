import type { FormulaNarrationAudio } from './narration.ts';
import { UNIFIED_NARRATION_SOUND_ID } from './unified-narration-align.ts';

export interface NarrationSourceStageView {
  items: ReadonlyArray<{ lineIndex: number; text: string; audio: FormulaNarrationAudio }>;
  unifiedNarration?: {
    version: 'single-take/1';
    text: string;
    audio: FormulaNarrationAudio;
  };
}
export interface NarrationSourceMatch {
  text: string;
  audio: FormulaNarrationAudio;
  unified: boolean;
}

/** 按声音身份取真实配音文本/音频：整稿只认整段来源，绝不拿它冒充某一行。 */
export function narrationSourceForMediaId(stage: NarrationSourceStageView | null | undefined, mediaId: string): NarrationSourceMatch | null {
  if (!stage) return null;
  if (stage.unifiedNarration) {
    if (mediaId !== UNIFIED_NARRATION_SOUND_ID) return null;
    return { text: stage.unifiedNarration.text, audio: stage.unifiedNarration.audio, unified: true };
  }
  const item = stage.items.find(entry => `narration:${entry.lineIndex}` === mediaId);
  return item ? { text: item.text, audio: item.audio, unified: false } : null;
}

export function narrationSourceForSound(stage: NarrationSourceStageView | null | undefined,
  sound: { id: string; unifiedNarrationVersion?: string }): NarrationSourceMatch | null {
  if (!stage) return null;
  if (sound.unifiedNarrationVersion) {
    if (sound.unifiedNarrationVersion !== stage.unifiedNarration?.version || sound.id !== UNIFIED_NARRATION_SOUND_ID) return null;
    return narrationSourceForMediaId(stage, sound.id);
  }
  return narrationSourceForMediaId(stage, sound.id);
}
