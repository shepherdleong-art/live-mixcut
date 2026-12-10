/**
 * PS838 真片：逐句配镜（用公司网关的 DeepSeek 文本模型）。
 *
 * 从真实「生成」入口验收工单 05/06：拿真片分析结果当素材事实，
 * 让模型逐句排候选，再由纯计算核验并定编号公式。
 * 重点看两句：
 *   - 「这张沙发的皮面纹理很细」应选到能看到皮面纹理的近景（M24/M25/M27 一类）；
 *   - 「颈和腰都能靠住」应选到动作打点落在有效片段里的倚靠镜头（M39 一类）。
 *
 * 用法：node scripts/ps838-matching-acceptance.manual.ts [--root <隔离数据根>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import ExcelJS from 'exceljs';

register('./typescript-extension-loader.mjs', import.meta.url);

const args = process.argv.slice(2);
const argOf = (name: string): string | null => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? null : null;
};

const root = path.resolve(argOf('--root') ?? path.join('.cache', 'ps838-live'));
const appDataRoot = path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'LiveMixcut');
const gatewayPort = process.env.PS838_GATEWAY ?? '4001';

fs.mkdirSync(path.join(root, 'data'), { recursive: true });
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const envFile = path.join(appDataRoot, '.env.local');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
}

const started = Date.now();
const log = (message: string): void => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${message}`);

const { getDb } = await import('../lib/db.ts');
const db = getDb();
db.pragma('foreign_keys=ON');

const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
const { saveFormulaSettings, readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
const { createFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
const { readFormulaLineMatch } = await import('../lib/live-mixcut/formula/line-match-store.ts');
const { resolveTextJsonModel } = await import('../lib/media-core/adapters/text-json.ts');
const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');

const projectId = 'ps838-live';
const batch = db.prepare(`SELECT id FROM live_mixcut_productions WHERE projectId=? AND name=?
  ORDER BY createdAt DESC LIMIT 1`).get(projectId, 'PS838 画面验收') as { id: string } | undefined;
if (!batch) throw new Error('先跑 ps838-live-acceptance.manual.ts 建立真片批次');
const batchId = batch.id;
log(`batch ${batchId}`);

// 一条按规格写的稿子：皮纹、倚靠、显大各一句。
const LINES = ['这张沙发的皮面纹理很细', '颈和腰都能靠住', '同样的户型，为什么我们家的更显大'];
const workbook = new ExcelJS.Workbook();
workbook.addWorksheet('脚本').addRows([
  ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
  [838, '抖音', LINES.length, 12, 'M24 M39 M12', LINES.join('\n')],
]);
const inputs = await import('../lib/live-mixcut/formula/import-store.ts').then(module =>
  module.readFormulaInputs(db, projectId, batchId));
const imported = await createFormulaImportSession(db, projectId, batchId, {
  kind: 'scripts', filename: 'AI脚本-ps838.xlsx',
  bytes: Buffer.from(await workbook.xlsx.writeBuffer()), expectedRevision: inputs.revision,
});
confirmFormulaImportSession(db, projectId, batchId, imported.id,
  { expectedRevision: inputs.revision, excludedKeys: [] });
log(`script imported ${imported.id}`);

const afterImport = await import('../lib/live-mixcut/formula/import-store.ts').then(module =>
  module.readFormulaInputs(db, projectId, batchId));
const row = afterImport.scripts!.rows[0]!;
const production = defaultFormulaProductionSettings();
// 逐句配镜只看画面依据，不依赖配音：默认设置（混合声音、未选配音）就够。
// 真跑配音要另配供应商，属于工单 04 的范围。
production.packaging = { mode: 'none', templateIds: [] };
const settingsBefore = readFormulaSettings(db, projectId, batchId);
const saved = await saveFormulaSettings(db, projectId, batchId, {
  expectedInputRevision: afterImport.revision,
  expectedSettingsRevision: settingsBefore.saved?.revision ?? 0,
  scriptsSessionId: afterImport.scripts!.sessionId,
  settings: { selections: [{ key: row.key, copies: 1 }], bgm: { mode: 'none', trackIds: [] }, production },
});
log(`settings saved ${saved.saved!.id} rev ${saved.saved!.revision}`);

const model = await resolveTextJsonModel('deepseek',
  { projectId, refType: 'live_mixcut_line_matching', refId: 'ps838-acceptance' },
  { maxTokens: 16_384, timeoutMs: 600_000 });
log(`text model ${model.model}`);
const view = readFormulaSettings(db, projectId, batchId);
const matchingStarted = Date.now();
const request = await createFormulaGenerationRequest(db, projectId, batchId, {
  requestKey: `ps838-matching-${matchingStarted}`,
  settingsId: saved.saved!.id,
  expectedInputRevision: view.inputRevision,
  rulesVersion: 'formula-generation/2',
  matchModel: model,
});
log(`generation ${request.id}, 配镜 ${((Date.now() - matchingStarted) / 1000).toFixed(1)}s`);

const document = readFormulaLineMatch(db, request.outputs[0]!.planId)!.document;
log(`match status ${document.status}, lines ${document.lines.length}`);

for (const line of document.lines) {
  console.log(`\n第 ${line.lineIndex + 1} 句：${line.text}`);
  console.log(`  结论：${line.status}｜编号 ${line.code ?? '(无)'}｜取段 ${line.takeInUs === null ? '-' : `${(line.takeInUs / 1e6).toFixed(2)}–${((line.takeOutUs ?? 0) / 1e6).toFixed(2)}s`}｜来源 ${line.source}`);
  console.log(`  需要：主体 ${line.need.subject ?? '-'}｜细节 ${line.need.detail ?? '-'}｜动作 ${line.need.action ?? '-'}`);
  console.log(`  理由：${line.reason}`);
  if (line.missing) console.log(`  缺口：${line.missing}`);
  for (const candidate of line.candidates.slice(0, 6)) {
    console.log(`    · ${candidate.code} 分 ${candidate.score} ${candidate.eligible ? '合格' : `剔除（${candidate.rejectedReason}）`}`
      + ` 取段 ${candidate.takeInUs === null ? '-' : `${(candidate.takeInUs / 1e6).toFixed(2)}–${((candidate.takeOutUs ?? 0) / 1e6).toFixed(2)}s`}`);
  }
}

const evidenceDir = path.join('.cache', 'ps838-live-evidence');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, 'matching-acceptance.json'), JSON.stringify({
  batchId, requestId: request.id, planId: request.outputs[0]!.planId,
  model: model.model, document,
}, null, 2));
log('evidence .cache/ps838-live-evidence/matching-acceptance.json');
