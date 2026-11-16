import fs from 'node:fs';

const root = '.scratch/luna-material-boundaries/09-usage-evidence';
const main = JSON.parse(fs.readFileSync(`${root}/run-main/results.json`, 'utf8'));
const repeat = JSON.parse(fs.readFileSync(`${root}/run-repeat/results.json`, 'utf8'));

const mainBy = new Map(main.samples.map(sample => [sample.sampleId, sample]));
const repeatBy = new Map(repeat.samples.map(sample => [sample.sampleId, sample]));
const folderSet = folders => [...(folders ?? [])].sort().join('|');

const rows = [];
let exactSameSets = 0;
let totalSets = 0;
const labelStability = { hook_opening: [], pain_opening: [], promo_ending: [] };
for (const sampleId of mainBy.keys()) {
  const left = mainBy.get(sampleId);
  const right = repeatBy.get(sampleId);
  for (const arm of ['visual', 'visual_asr']) {
    const leftFolders = left.arms[arm].folders ?? [];
    const rightFolders = right.arms[arm].folders ?? [];
    const sameSet = folderSet(leftFolders) === folderSet(rightFolders);
    if (sameSet) exactSameSets += 1;
    totalSets += 1;
    for (const folder of Object.keys(labelStability)) {
      labelStability[folder].push({
        sampleId, arm,
        main: leftFolders.includes(folder),
        repeat: rightFolders.includes(folder),
        same: leftFolders.includes(folder) === rightFolders.includes(folder),
      });
    }
    rows.push({
      sampleId, arm, sameSet,
      mainFolders: leftFolders,
      repeatFolders: rightFolders,
    });
  }
}

const summarizeStability = entries => ({
  total: entries.length,
  same: entries.filter(entry => entry.same).length,
  changed: entries.filter(entry => !entry.same).length,
  changedRows: entries.filter(entry => !entry.same),
});

const syntheticMain = new Map(main.syntheticPromoProbes.results.map(row => [row.id, row]));
const syntheticRepeat = new Map(repeat.syntheticPromoProbes.results.map(row => [row.id, row]));
const syntheticRows = [...syntheticMain.keys()].map(id => ({
  id,
  mainFolders: syntheticMain.get(id).folders,
  repeatFolders: syntheticRepeat.get(id).folders,
  same: folderSet(syntheticMain.get(id).folders) === folderSet(syntheticRepeat.get(id).folders),
  mainScore: syntheticMain.get(id).promoScore.kind,
  repeatScore: syntheticRepeat.get(id).promoScore.kind,
}));

const output = {
  generatedAt: new Date().toISOString(),
  runs: {
    main: { runAt: main.runAt, runLabel: main.runLabel, completeness: main.completeness },
    repeat: { runAt: repeat.runAt, runLabel: repeat.runLabel, completeness: repeat.completeness },
  },
  actualProviderTemperature: {
    main: main.modelComparison.temperature,
    repeat: repeat.modelComparison.temperature,
  },
  exactFolderSetAgreement: { same: exactSameSets, total: totalSets },
  labelStability: {
    hook_opening: summarizeStability(labelStability.hook_opening),
    pain_opening: summarizeStability(labelStability.pain_opening),
    promo_ending: summarizeStability(labelStability.promo_ending),
  },
  perSample: rows,
  synthetic: {
    rows: syntheticRows,
    exactSetAgreement: syntheticRows.filter(row => row.same).length,
    total: syntheticRows.length,
    scoreAgreement: syntheticRows.filter(row => row.mainScore === row.repeatScore).length,
  },
};
fs.writeFileSync(`${root}/stability.json`, `${JSON.stringify(output, null, 2)}\n`);
console.log(JSON.stringify(output, null, 2));
