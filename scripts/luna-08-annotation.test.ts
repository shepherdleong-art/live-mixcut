import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const packetPath = path.resolve(
  'docs/verification/luna-08-real-material-validation/annotation/missing-labels.json',
);
assert.equal(fs.existsSync(packetPath), true, `missing annotation packet: ${packetPath}`);
const packet = JSON.parse(fs.readFileSync(packetPath, 'utf8')) as {
  version: string;
  humanLabelCount: number;
  items: Array<{
    sampleId: string;
    humanReference: unknown;
    candidatePointers: Array<{
      path: string | null;
      sourceKind: string;
      candidateReason: string;
      isHumanLabel: boolean;
    }>;
    requiredHumanFields: string[];
  }>;
};

assert.equal(packet.version, 'luna08-missing-labels/1');
assert.deepEqual(packet.items.map(item => item.sampleId), [
  'N01', 'N02', 'N03', 'N04', 'N05',
  'N06', 'N07', 'N08', 'N09', 'N10',
]);
assert.equal(packet.humanLabelCount, 0, 'no missing sample may be pre-labelled');
for (const item of packet.items) {
  assert.equal(item.humanReference, null, `${item.sampleId} must not invent a human label`);
  assert.ok(item.requiredHumanFields.length >= 8);
  for (const pointer of item.candidatePointers) {
    assert.equal(pointer.isHumanLabel, false);
    assert.ok(pointer.candidateReason.trim().length > 0);
    if (pointer.path) assert.equal(fs.existsSync(pointer.path), true, `candidate missing: ${pointer.path}`);
  }
}

console.log('luna 08 annotation packet: N01-N10 present with no invented human labels');
