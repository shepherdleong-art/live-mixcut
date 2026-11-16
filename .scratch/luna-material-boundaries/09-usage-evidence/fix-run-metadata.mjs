import fs from 'node:fs';

const root = '.scratch/luna-material-boundaries/09-usage-evidence';
for (const [dir, label] of [['run-main', 'main'], ['run-repeat', 'repeat']]) {
  const resultsPath = `${root}/${dir}/results.json`;
  const callsPath = `${root}/${dir}/calls.jsonl`;
  const results = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
  const calls = fs.readFileSync(callsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean)
    .map(line => JSON.parse(line));
  const temperatures = [...new Set(calls.map(call => call.request.capturedBody?.temperature)
    .filter(value => typeof value === 'number'))];
  results.runLabel = label;
  results.modelComparison.temperature = {
    adapterRequested: 0.1,
    actualProviderRequests: temperatures,
    note: 'The provider adapter forces temperature=1 for GPT-5-6-Luna-Standard; captured request bodies are authoritative.',
  };
  const byId = new Map(calls.map(call => [call.callId, call]));
  for (const summary of results.calls) {
    const call = byId.get(summary.callId);
    if (call) summary.actualTemperature = call.request.capturedBody?.temperature ?? null;
  }
  fs.writeFileSync(resultsPath, `${JSON.stringify(results, null, 2)}\n`);
  console.log(dir, 'temperatures', temperatures);
}
