/**
 * S0：冻结 + 预登记（不发任何模型请求）。
 *
 * 用法：node --import ./experiments/offline-benchmark/lib/alias-hook.mjs \
 *        experiments/t03-dual-model-benchmark/freeze.mjs
 *
 * 产物同时写两份：I:\t03-runs\artifacts\frozen（工作副本）与
 * docs/verification/t03-dual-model-benchmark/frozen（进版本库、可审计）。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ensureDirs, openLiveDb, freezeSamples, freezeHumanAnnotations, freezeReferences, freezeAsrCache,
  freezeDetailAndPoints, freezeMethodVersions, publishFrozen, sha256Json, readJson,
} from './lib/freeze.mjs';
import { DOCS_DIR, DOCS_FROZEN_DIR, FROZEN_DIR } from './lib/paths.mjs';

const log = message => console.log(`[freeze] ${message}`);

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

ensureDirs();
const db = openLiveDb();
try {
  const samples = freezeSamples(message => log(message));
  log(`样本冻结：${samples.items.length} 条，大小不一致 ${samples.sizeMismatch.length} 条`);
  publishFrozen('samples.frozen.json', samples);

  const human = freezeHumanAnnotations();
  const undetermined = human.items.filter(item => item.undetermined).map(item => item.id);
  const crossChecked = human.items.filter(item => item.crossCheckedInRoutingReplay).length;
  log(`人工端点：${human.items.length - undetermined.length} 条有值，废片 ${undetermined.join(',')}，跨文件一致 ${crossChecked}/${human.items.length}`);
  publishFrozen('human-annotations.json', human);

  const usageRecovered = readJson(path.join(DOCS_FROZEN_DIR, 'usage-reference.recovered.json'));
  const references = freezeReferences(usageRecovered.items);
  const scored = references.items.filter(item => item.folderScored && !item.folderExcludedReason).length;
  log(`用途参考：可计分 ${scored} 条（P07/G10 单列），口播参考 ${references.items.filter(item => item.speechExpected !== null).length} 条`);
  publishFrozen('references.frozen.json', references);

  const asr = freezeAsrCache(db);
  log(`原声缓存：${asr.rows.length} 条，缺失 ${asr.missing.length} 条，身份 ${asr.identities.length} 种`);
  publishFrozen('asr-cache.json', asr);

  const viral = freezeDetailAndPoints(db);
  log(`详情页 ${viral.detailPages.images.length} 张，卖点 ${viral.sellingPoints.points.length} 条，清单哈希 ${viral.sellingPoints.canonicalSha256.slice(0, 12)}`);
  publishFrozen('detail-pages.json', viral);

  const methods = await freezeMethodVersions();
  log(`方法版本：${methods.boundary} / ${methods.grid} / ${methods.analysisPromptVersion}`);
  publishFrozen('method-versions.json', methods);

  const acceptance = readJson(path.join(DOCS_FROZEN_DIR, 'selling-point-acceptance.json'));
  publishFrozen('selling-point-acceptance.json', acceptance);
  const preRegistrationPath = path.join(DOCS_FROZEN_DIR, 'pre-registration.json');
  if (!fs.existsSync(preRegistrationPath)) {
    log('预登记判据尚未写入 docs/verification/t03-dual-model-benchmark/frozen/pre-registration.json');
    process.exitCode = 1;
  } else {
    publishFrozen('pre-registration.json', readJson(preRegistrationPath));
    log(`预登记判据 SHA-256 = ${sha256File(preRegistrationPath)}`);
  }

  // 冻结摘要：把每份冻结物的 SHA-256 记在一起，供报告引用。
  const files = fs.readdirSync(DOCS_FROZEN_DIR).filter(name => name.endsWith('.json') && name !== 'freeze-summary.json');
  const summary = {
    schema: 't03-freeze-summary/1',
    frozenAt: new Date().toISOString(),
    directory: DOCS_FROZEN_DIR,
    workingCopy: FROZEN_DIR,
    artifacts: files.map(name => ({ file: name, sha256: sha256File(path.join(DOCS_FROZEN_DIR, name)),
      bytes: fs.statSync(path.join(DOCS_FROZEN_DIR, name)).size })),
    counts: {
      samples: samples.items.length,
      humanRanges: human.items.filter(item => !item.undetermined).length,
      undetermined: undetermined,
      usageScoredSamples: scored,
      speechReferences: references.items.filter(item => item.speechExpected !== null).length,
      asrCacheRows: asr.rows.length,
      asrCacheMissing: asr.missing,
      detailPages: viral.detailPages.images.length,
      sellingPoints: viral.sellingPoints.points.length,
      sellingPointLibraryHash: viral.sellingPoints.canonicalSha256,
      reshootPoints: acceptance.items.filter(item => item.reshootNeeded).length,
      pointsWithAcceptableFootage: acceptance.items.filter(item => item.acceptableSampleIds.length > 0).length,
    },
    salesPointAcceptanceHash: sha256Json(acceptance),
  };
  fs.writeFileSync(path.join(DOCS_FROZEN_DIR, 'freeze-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  fs.copyFileSync(path.join(DOCS_FROZEN_DIR, 'freeze-summary.json'), path.join(FROZEN_DIR, 'freeze-summary.json'));
  log(`冻结摘要 → ${path.join(DOCS_FROZEN_DIR, 'freeze-summary.json')}`);
  console.log(JSON.stringify({ ok: true, counts: summary.counts, artifacts: summary.artifacts }, null, 2));
} finally {
  db.close();
}
