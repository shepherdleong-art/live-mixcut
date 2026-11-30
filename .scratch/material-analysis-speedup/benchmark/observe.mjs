export async function load(url, context, nextLoad) {
  const loaded = await nextLoad(url, context);
  if (![
    '/lib/media-core/luna-boundary/service.ts',
    '/lib/live-mixcut/formula/material-notes.ts',
    '/lib/media-core/adapters/volc-asr.ts',
    '/lib/script-providers/openai-compatible.ts',
  ].some(file => url.endsWith(file))) return loaded;
  let source = Buffer.from(loaded.source).toString('utf8');
  const bench = 'globalThis.__materialAnalysisBenchmark';
  if (url.endsWith('/service.ts')) {
    const estimate = 'await estimateLunaMotionFromJpeg(previousFile, currentFile)';
    if (source.includes(estimate)) {
      source = source.replace(estimate,
        `await ${bench}.measure('motion', () => estimateLunaMotionFromJpeg(previousFile, currentFile))`);
    }
  }
  if (url.endsWith('/material-notes.ts')) {
    source = source.replaceAll(/const (\w+) = new WorkGate\(MAX_ANALYSIS_CONCURRENCY\);/g,
      (line, gate) => `${line} ${bench}.observeGate(${gate}, '${gate}');`);
    source = source.replace(/await sleepUnlessAborted\((?:rateLimitDelays\[rateLimitAttempt\+\+\]|1_500), itemSignal\);/g,
      line => `${bench}.mark('retry', ${line.includes('rateLimitDelays') ? "'rate_limit'" : "'transient'"}); ${line}`);
    source = source.replace(/delay = (rateLimitDelays\[rateLimitAttempt\+\+\]|1_500);/g,
      (line, value) => `${bench}.mark('retry', ${value === '1_500' ? "'transient'" : "'rate_limit'"}); ${line}`);
    const dispatch = 'const next = boundaryCursor < boundaryWork.length ? boundaryWork[boundaryCursor++] : work[cursor++];';
    if (source.includes(dispatch)) {
      source = source.replace(/(?:boundaryWork|work)\.push\(\{ kind: '(video|speech|classify|boundary)', item \}\);/g,
        (line, kind) => `{ ${line} ${bench}.enqueue([{ kind: '${kind}', item }]); }`);
      source = source.replace("work.push({ kind: 'speech', items });",
        `work.push({ kind: 'speech', items }); ${bench}.enqueue([{ kind: 'speech', items }]);`);
      source = source.replace(dispatch, `${dispatch} if (next) ${bench}.dequeue(next);`);
      source = source.replace(/await analyze(?:Video|Speech)\(next.item\);/g,
        line => `${line} ${bench}.finish(next);`);
      source = source.replace('await analyzeSpeech(next.items);',
        `await analyzeSpeech(next.items); for (const item of next.items) ${bench}.finish({ kind: 'speech', item });`);
    } else {
      source = source.replace(/const work: AnalysisWork\[\] = \[([\s\S]*?)\n    \];/, (block) =>
        `${block} ${bench}.enqueue(work);`);
      source = source.replace('const next = work[cursor++];', `const next = work[cursor++]; if (next) ${bench}.dequeue(next);`);
      source = source.replace(': next.kind === \'classify\' ? analyzeCachedClassification(next.item) : analyzeSpeech(next.item));',
        `: next.kind === 'classify' ? analyzeCachedClassification(next.item) : analyzeSpeech(next.item)); ${bench}.finish(next);`);
      source = source.replace(
        'started.progress.review.total = boundaryWork.length;',
        `started.progress.review.total = boundaryWork.length;
        ${bench}.enqueue(boundaryWork.map(item => ({ kind: 'boundary', item })));`);
      source = source.replace('const item = boundaryWork[boundaryCursor++];',
        `const item = boundaryWork[boundaryCursor++]; if (item) ${bench}.dequeue({ kind: 'boundary', item });`);
    }
  }
  if (url.endsWith('/volc-asr.ts')) {
    source = source.replace('await delay(retryDelays[attempt], undefined, { signal: requestSignal });',
      `${bench}.mark('retry', 'asr_service_busy'); await delay(retryDelays[attempt], undefined, { signal: requestSignal });`);
  }
  if (url.endsWith('/openai-compatible.ts')) {
    source = source.replace('const fallbackResponse = await send(fallbackBody);',
      `${bench}.mark('retry', 'vision_temperature_fallback'); const fallbackResponse = await send(fallbackBody);`);
  }
  return { ...loaded, source };
}
