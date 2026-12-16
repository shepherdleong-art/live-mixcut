// Read-only replay of earlier acceptance evidence. No requests to model providers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sampleById, samplePath } from '../experiments/offline-benchmark/lib/samples.mjs';

const [dir, verification, xc] = process.argv.slice(2);
assert.ok(dir && verification && xc);
process.env.CREATIVE_STUDIO_DATA_ROOT = process.env.LIVE_MIXCUT_DATA_ROOT = dir;
globalThis.fetch = async () => { throw Error('Offline replay'); };
const { analysisClock, originalObservation } = await import('../lib/live-mixcut/formula/analysis-clock.ts');
const { prepareLunaVideo } = await import('../lib/media-core/luna-boundary/probe.ts');
const read = file => JSON.parse(fs.readFileSync(path.join(verification, file), 'utf8'));
const old = read('01-offline-benchmark/boundary-replay/results.json');
const grid = read('07-vision-grid/workbench-online-G07-G09/content-prompt-grid.json');
assert.equal(grid.annotationsSha256, old.annotationsSha256);
for (const id of ['G07','G09','P07','V01','B0133']) {
  const original = id === 'B0133' ? path.join(xc, id+'.MP4') : samplePath(sampleById(id));
  const paths = [path.join(dir,id+'.mp4')];
  if (id === 'B0133') paths.push(path.join(xc,'proxy',id+'_proxy.mp4'));
  for (const proxy of paths) {
    const clock = await analysisClock(original, proxy);
    const frames = async filePath => (await prepareLunaVideo({ filePath, packetsOnly:true })).frames;
    const source = await frames(original);
    const input = await frames(proxy);
    assert.equal(input.length, source.length);
    input.forEach((frame,i) => assert.equal(clock.toOriginal(frame.timeUs), source[i].timeUs));
    console.log(id, input.length, 'max raw delta us', clock.evidence.maxDeltaUs);
    if (id === 'B0133') continue;
    const {human,previous} = old.rawRows.find(x => x.sampleId === id);
    const observation = grid.results.find(x => x.id === id) ?? read('01-offline-benchmark/raw/ai-boundary/'+id+'.json');
    const {words} = read('01-offline-benchmark/raw/online/'+id+'.json');
    const fixture = {summary:observation.summary, folders:observation.folders, action:observation.action,
      words, range:observation.renderRangeUs ?? {startUs:previous.inUs,endUs:previous.outUs}};
    const mapped = originalObservation(fixture,clock);
    assert.equal(mapped.summary, fixture.summary);
    assert.deepEqual(mapped.folders, fixture.folders);
    assert.equal(mapped.action, fixture.action);
    const {startUs,endUs} = mapped.range;
    assert.ok(startUs>=0 && startUs<endUs && endUs<=clock.evidence.durationUs);
    if (id === 'V01') {
      assert.ok(startUs<=words[0].startUs && endUs>=words.at(-1).endUs);
      assert.ok(startUs<=mapped.words[0].startUs && endUs>=mapped.words.at(-1).endUs);
    }
    console.log(id, startUs, endUs, 'vs human us', startUs-human.inUs,endUs-human.outUs,
      'max word shift us',Math.max(0,...mapped.words.flatMap((w,i) =>
        [Math.abs(w.startUs-words[i].startUs),Math.abs(w.endUs-words[i].endUs)])));
  }
}
