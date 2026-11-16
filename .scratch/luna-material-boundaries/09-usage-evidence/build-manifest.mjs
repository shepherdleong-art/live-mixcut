import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { formulaSpeechCacheRange } from '../../../lib/live-mixcut/formula/speech-cache.ts';

const baseSamplesPath = 'I:/实拍混剪工作台-PUIKIN/outputs/verification/gemini-material-input-comparison/samples.json';
const baseSamples = JSON.parse(fs.readFileSync(baseSamplesPath, 'utf8'));
const db = new Database('.scratch/luna-material-boundaries/09-usage-evidence/db-snapshot/data/workbench.db',
  { readonly: true, fileMustExist: true });

const added = [
  { sampleId: 'S08', assetId: 'a24bd731-d505-4fe2-a349-4c07ee0b0e5f', label: 'VO10 预算机会钩子（促销边界）' },
  { sampleId: 'S09', assetId: '82298ea0-5308-4346-80c9-70982e2d93c3', label: 'VO72 三千与三万对比（价格悬念）' },
  { sampleId: 'S10', assetId: '02fb0c30-cbe1-4fd2-8082-69fc956a36db', label: 'VO19 养猫三年（痛点）' },
  { sampleId: 'S11', assetId: '2fb5908e-9a1d-4b90-92cb-4c0ba2f7f227', label: 'VO21 难打理反驳（痛点词陷阱）' },
  { sampleId: 'S12', assetId: '8832dfad-c85c-4c07-8f46-6510da67b488', label: 'VO66 一分钟看懂（弱钩子）' },
  { sampleId: 'S13', assetId: '729bf6ed-d469-4a43-b291-678d14be20bd', label: 'VO71 无钩子正式开场（负例）' },
  { sampleId: 'S14', assetId: '07c6263c-aefe-4bf1-9524-6b5ef2451c17', label: 'TG1T M82 网购家具最怕啥（痛点＋钩子）' },
  { sampleId: 'S15', assetId: 'b008e157-ccc3-42f5-a9f0-6f836afad5df', label: 'TG1T M86 长 ASR（铺垫＋痛点＋卖点）' },
  { sampleId: 'S16', assetId: '3379c648-821c-4bc1-b97e-960674a12e36', label: 'G10 按压回弹（纯画面卖点）' },
  { sampleId: 'S17', assetId: 'd606b03a-7ce7-4ea7-8845-b565ba0f8dac', label: 'G11 猫抓皮面（纯画面钩子）' },
  { sampleId: 'S18', assetId: '4606b558-fdc0-48bf-8ce1-bab48a73e0d8', label: 'G12 拳捶靠包（纯画面钩子）' },
  { sampleId: 'S19', assetId: 'f8f9cd08-4be2-4da6-8ee2-9558c92cc3ef', label: 'P74 人工钩子（人工用途参考）' },
  { sampleId: 'S20', assetId: '5b70a252-3a6b-4335-8e16-57f7290d032f', label: 'P89 人工体验（人工用途参考）' },
  { sampleId: 'S21', assetId: '1d72ab4c-07e8-4c60-b94f-42675cf62696', label: 'S64 人工氛围结尾（人工用途参考）' },
  { sampleId: 'S22', assetId: 'c6a91740-c5d6-42cf-a422-c9bbf506059e', label: 'S68 人工体验（人工用途参考）' },
];

function latestProfile(collectionId, assetId) {
  const binding = db.prepare(`select id, sourceName, sourcePath, logicalCode, contentFingerprint
    from live_mixcut_formula_asset_bindings where collectionId = ? and assetId = ?
    order by createdAt desc limit 1`).get(collectionId, assetId);
  if (!binding) return { binding: null, profile: null, source: {} };
  const profile = db.prepare(`select sourceJson, contentJson, revision
    from live_mixcut_formula_material_profiles
    where collectionId = ? and bindingId = ? order by revision desc limit 1`).get(collectionId, binding.id);
  let source = {};
  try { source = profile ? JSON.parse(profile.sourceJson) : {}; } catch { /* ignore */ }
  return { binding, profile, source };
}

function manualSet(collectionId, assetId) {
  return db.prepare(`select s.origin, s.revision, s.updatedAt,
    group_concat(f.folder, ',') as folders
    from live_mixcut_formula_material_folder_sets s
    left join live_mixcut_formula_material_folders f
      on f.collectionId = s.collectionId and f.assetId = s.assetId
    where s.collectionId = ? and s.assetId = ?
    group by s.collectionId, s.assetId`).get(collectionId, assetId) ?? null;
}

function addFileFacts(mediaPath) {
  if (!mediaPath) return { exists: false, bytes: null, mtimeMs: null };
  try {
    const stat = fs.statSync(mediaPath);
    return { exists: true, bytes: stat.size, mtimeMs: Math.round(stat.mtimeMs) };
  } catch {
    return { exists: false, bytes: null, mtimeMs: null };
  }
}

function cleanSpeech(text, words, durationUs, plannedLine) {
  if (!text || !Array.isArray(words) || !words.length) return null;
  const range = formulaSpeechCacheRange({
    status: 'transcribed', text, words, mediaDurationUs: durationUs,
  }, plannedLine);
  return range ? {
    text: range.text,
    inUs: range.inUs,
    outUs: range.outUs,
    cleaned: range.cleaned,
  } : null;
}

const samples = [];

for (const item of baseSamples) {
  const collectionId = db.prepare(`select collectionId from live_mixcut_formula_asset_bindings
    where assetId = ? limit 1`).get(item.assetId)?.collectionId;
  const { binding, source } = collectionId ? latestProfile(collectionId, item.assetId) : { binding: null, source: {} };
  const plannedLine = source.voLine ?? null;
  const durationUs = Math.round((item.media?.durationSec ?? item.durationSec) * 1_000_000);
  const cleaned = cleanSpeech(item.speech?.text, item.speech?.words, durationUs, plannedLine);
  samples.push({
    sampleId: item.sampleId,
    label: item.label,
    origin: 'existing_boundary_batch',
    assetId: item.assetId,
    projectId: item.projectId,
    collectionId,
    bindingId: binding?.id ?? null,
    code: item.codes?.[0] ?? null,
    product: item.product,
    sourceName: item.media?.displayName ?? item.sourceNames?.[0] ?? '',
    mediaPath: item.path,
    file: addFileFacts(item.path),
    contentFingerprint: item.fingerprint,
    durationUs,
    observation: {
      method: item.analysis?.method ?? null,
      summary: item.analysis?.summary ?? '',
      scenes: (item.analysis?.scenes ?? []).map(scene => scene.description).filter(Boolean),
      sellingPoints: item.analysis?.sellingPoints ?? [],
      semanticTags: item.analysis?.semanticTags ?? [],
      actionDescription: item.analysis?.action?.description ?? null,
    },
    speech: {
      status: item.speech?.status ?? 'missing',
      rawText: item.speech?.text ?? null,
      plannedLine,
      actualCleanedText: cleaned?.text ?? null,
      cleaning: cleaned ? { inUs: cleaned.inUs, outUs: cleaned.outUs } : null,
      words: item.speech?.words?.length ?? 0,
      transcriptionIdentity: item.speech?.transcriptionIdentity ?? null,
    },
    manual: collectionId ? manualSet(collectionId, item.assetId) : null,
  });
}

for (const item of added) {
  const binding = db.prepare(`select b.*, c.projectId from live_mixcut_formula_asset_bindings b
    left join live_mixcut_formula_collections c on c.id = b.collectionId
    where b.assetId = ? order by b.createdAt desc limit 1`).get(item.assetId);
  if (!binding) throw new Error(`missing binding ${item.assetId}`);
  const { profile, source } = latestProfile(binding.collectionId, item.assetId);
  const analysis = db.prepare(`select * from live_mixcut_formula_material_analysis
    where projectId = ? and contentFingerprint = ? order by analyzedAt desc limit 1`)
    .get(binding.projectId, binding.contentFingerprint);
  let parsedAnalysis = null;
  try { parsedAnalysis = analysis ? JSON.parse(analysis.analysisJson) : null; } catch { /* ignore */ }
  const speechEntry = db.prepare(`select * from live_mixcut_formula_source_speech_cache
    where projectId = ? and contentFingerprint = ? order by createdAt desc limit 1`)
    .get(binding.projectId, binding.contentFingerprint);
  let transcript = null;
  try { transcript = speechEntry ? JSON.parse(speechEntry.transcriptJson) : null; } catch { /* ignore */ }
  const plannedLine = source.voLine ?? null;
  const durationUs = Math.round((parsedAnalysis?.durationUs ?? analysis?.durationUs
    ?? (transcript ? speechEntry.mediaDurationUs : 0)) || 0)
    || Math.round((db.prepare(`select mediaJson from live_mixcut_assets where id = ?`).get(item.assetId)
      ?.mediaJson ? JSON.parse(db.prepare(`select mediaJson from live_mixcut_assets where id = ?`)
        .get(item.assetId).mediaJson).durationSec * 1_000_000 : 0));
  const cleaned = speechEntry?.status === 'transcribed'
    ? cleanSpeech(transcript?.text, transcript?.words, durationUs, plannedLine) : null;
  const mediaPath = binding.sourcePath || null;
  samples.push({
    sampleId: item.sampleId,
    label: item.label,
    origin: 'added_real_material',
    assetId: item.assetId,
    projectId: binding.projectId,
    collectionId: binding.collectionId,
    bindingId: binding.id,
    code: binding.logicalCode,
    product: null,
    sourceName: binding.sourceName,
    mediaPath,
    file: addFileFacts(mediaPath),
    contentFingerprint: binding.contentFingerprint,
    durationUs,
    observation: {
      method: parsedAnalysis?.method ?? null,
      summary: parsedAnalysis?.summary ?? '',
      scenes: (parsedAnalysis?.scenes ?? []).map(scene => scene.description).filter(Boolean),
      sellingPoints: parsedAnalysis?.sellingPoints ?? [],
      semanticTags: parsedAnalysis?.semanticTags ?? [],
      actionDescription: parsedAnalysis?.action?.description ?? null,
    },
    speech: {
      status: speechEntry?.status ?? 'missing',
      rawText: transcript?.text ?? null,
      plannedLine,
      actualCleanedText: cleaned?.text ?? null,
      cleaning: cleaned ? { inUs: cleaned.inUs, outUs: cleaned.outUs } : null,
      words: transcript?.words?.length ?? 0,
      transcriptionIdentity: transcript?.transcriptionIdentity ?? null,
    },
    manual: manualSet(binding.collectionId, item.assetId),
    profileRevision: profile?.revision ?? null,
    analysisId: analysis?.id ?? null,
  });
}

samples.sort((left, right) => left.sampleId.localeCompare(right.sampleId));
const manifest = {
  frozenAt: new Date().toISOString(),
  baseSource: {
    path: baseSamplesPath,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(baseSamplesPath)).digest('hex'),
  },
  dbSnapshotSha256: '01BDF10D7886A15F1246A15DCD0DD0F68D7AB5B363C0904DC1629D0F012062A1',
  inputRule: 'visual arm = cached observation only; asr arm = same observation plus actual cleaned ASR text',
  samples,
};
fs.writeFileSync('.scratch/luna-material-boundaries/09-usage-evidence/samples.frozen.json',
  `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify(samples.map(sample => ({
  sampleId: sample.sampleId,
  code: sample.code,
  speechStatus: sample.speech.status,
  plannedLine: sample.speech.plannedLine,
  actualCleanedText: sample.speech.actualCleanedText,
  manual: sample.manual?.folders ?? null,
  observationSummary: sample.observation.summary.slice(0, 40),
})), null, 2));
db.close();
