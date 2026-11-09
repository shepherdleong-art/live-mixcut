interface TimedWord { id: string; text: string; sourceInUs: number; sourceOutUs: number }

/** Group automatic word timings for display; retain the actual first/last word boundaries. */
export function groupFormulaSubtitleWords(words: readonly TimedWord[]): TimedWord[] {
  const cues: TimedWord[] = [];
  let group: TimedWord[] = [];
  const join = (left: string, right: string) => /[A-Za-z0-9]$/u.test(left) && /^[A-Za-z0-9]/u.test(right)
    ? `${left} ${right}` : left + right;
  const contentLength = (text: string) => Array.from(text.replace(/[\s\p{P}]/gu, '')).length;
  const stripPunctuation = (text: string) => text.replace(/[，。！？!?；;：:、]/gu, '').trim();
  const pushWords = (parts: TimedWord[]) => {
    const first = parts[0], last = parts.at(-1)!;
    const raw = parts.map(word => word.text).reduce(join);
    const text = stripPunctuation(raw);
    cues.push({ ...first, id: parts.length === 1 ? first.id : `${first.id}:phrase:${last.id}`,
      text: text || raw, sourceOutUs: last.sourceOutUs });
  };
  const splitGroup = (parts: TimedWord[]): TimedWord[][] => {
    const total = contentLength(parts.map(word => word.text).join(''));
    if (total <= 14) return [parts];
    let best = -1;
    let bestScore = Number.POSITIVE_INFINITY;
    let bestLeft = 0;
    for (let index = 1; index < parts.length; index += 1) {
      const leftText = parts.slice(0, index).map(word => word.text).join('');
      const rightText = parts.slice(index).map(word => word.text).join('');
      const left = contentLength(leftText);
      const right = total - left;
      if (left === 0 || right === 0 || left < total * 0.35 || right < total * 0.35) continue;
      // 尽量在中间切；优先切在名词/产品词后面或「其实/但/和」这类新分句前面。
      const particle = /^[的地得了着过]/u.test(rightText) ? 20 : 0;
      const nounBonus = /(沙发|真皮|牛皮|皮|框架|坐感|底架|结构|面料)$/u.test(leftText) ? 10 : 0;
      const starterBonus = /^(其实|但|但是|和|跟|与|而且|所以|不过|然后|如果|因为|这款|今天|预算|三千|最怕|过去)/u.test(rightText) ? 16 : 0;
      const score = Math.abs(left - total / 2) + particle + (left > 14 ? 100 : 0) + (right > 14 ? 100 : 0)
        - nounBonus - starterBonus;
      if (score < bestScore - 0.01 || (Math.abs(score - bestScore) <= 0.01 && left > bestLeft)) {
        bestScore = score; best = index; bestLeft = left;
      }
    }
    if (best < 0) return [parts];
    return [parts.slice(0, best), ...splitGroup(parts.slice(best))];
  };
  const flush = () => {
    if (!group.length) return;
    for (const chunk of splitGroup(group)) pushWords(chunk);
    group = [];
  };
  for (const word of words) {
    const previous = group.at(-1);
    if (previous) {
      const sentenceEnd = /[，。！？!?；;：:,][”’"'）)】\]]*$/u.test(previous.text)
        || (/\.$/u.test(previous.text) && !(/\d\.$/u.test(previous.text) && /^\d/u.test(word.text)));
      if (sentenceEnd || word.sourceInUs < previous.sourceOutUs || word.sourceInUs - previous.sourceOutUs > 350_000
        || word.sourceOutUs - group[0].sourceInUs > 4_000_000) flush();
    }
    group.push(word);
  }
  flush();
  return cues;
}
