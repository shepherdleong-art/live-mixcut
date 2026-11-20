import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

/**
 * 工单 08：给新增或换了卖点的句子配镜。
 *
 * 真实临时 SQLite 和真实 ffmpeg；文本模型用可控替身，排序按卖点关键词回答。
 * 验证：新句取本批实际素材、其余镜头不动；无候选/失败时保留待配镜；
 * 重试不叠加重复镜头；旧修订的迟到结果不会覆盖新稿。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-line-shots-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
const db = new Database(path.join(root, 'test.db'));

function modelAnswering(map: Record<string, string[]>, fail = false, suffix = '') {
  return {
    id: 'fixture-line-shots', name: '可控排序', model: `fixture-line-shots/1${suffix}`,
    async complete(input: { userPrompt: string }) {
      if (fail) throw new Error('排序服务暂时不可用');
      const payload = JSON.parse(input.userPrompt) as {
        kind: string; lines: Array<{ lineIndex: number; text: string }>;
      };
      assert.equal(payload.kind, 'viral_ranking');
      return { lines: payload.lines.map(line => ({
        lineIndex: line.lineIndex,
        candidates: Object.entries(map).flatMap(([keyword, codes]) => line.text.includes(keyword)
          ? codes.map((code, index) => ({ code, score: 9 - index })) : []),
        voiceOverIndex: null,
      })) };
    },
  };
}

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','新句配镜');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { createFormulaImportSession, confirmFormulaImportSession, readFormulaInputs } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { rewriteFormulaScriptFullText, readFormulaScriptLineMap } = await import('../lib/live-mixcut/formula/script-rewrite.ts');
  const { assignFormulaLineShots, formulaPendingShotLines } = await import('../lib/live-mixcut/formula/script-line-shots.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '新句配镜批次', undefined, { planningMode: 'formula' });

  let sequence = 0;
  async function video(): Promise<string> {
    sequence += 1;
    const file = path.join(root, `fixture-${sequence}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${(0x141414 * sequence).toString(16).padStart(6, '0').slice(-6)}:s=96x128:r=25:d=4`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }
  const assets: Record<string, { assetId: string; contentFingerprint: string }> = {};
  for (const [code, description] of Object.entries({
    M74: '坐感特写', M67: '靠背支撑', M97: '半青皮纹理', M35: '扶手宽度', M25: '产品全景', M81: '皮面按压回弹',
  })) {
    const assetId = await video();
    const binding = registerFormulaAssetBinding(db, 'p', batch,
      { assetId, sourcePath: `素材/${code}_展示_整体外观_抖音_无人出镜.mp4` });
    assets[code] = binding;
    saveFormulaMaterialAnalysis(db, 'p', { contentFingerprint: binding.contentFingerprint,
      provider: { id: 'fixture-vision', name: '可控画面', model: 'fixture/1' },
      analysis: { method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs: 4_000_000, summary: description,
        sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
        usableRanges: [{ startUs: 0, endUs: 4_000_000, qualityScore: 1 }],
        scenes: [{ startUs: 0, endUs: 4_000_000, description, labels: [], qualityScore: 1 }] } });
  }
  // 全部素材给人工有效片段，保证都在配镜清单里。
  let ranges = (await import('../lib/live-mixcut/formula/asset-ranges.ts')).readFormulaAssetRanges(db, 'p', batch);
  for (const [code, binding] of Object.entries(assets)) {
    await saveFormulaAssetRanges(db, 'p', batch, {
      assetId: binding.assetId, contentFingerprint: binding.contentFingerprint,
      expectedInputRevision: ranges.inputRevision,
      expectedRangeRevision: ranges.items.find(item => item.assetId === binding.assetId)?.saved?.revision ?? 0,
      confirmed: true, ranges: [{ inUs: 0, outUs: 3_000_000 }],
    });
    ranges = (await import('../lib/live-mixcut/formula/asset-ranges.ts')).readFormulaAssetRanges(db, 'p', batch);
    assert(code);
  }

  const originalText = '这张沙发坐下去就不想起来。\n靠背支撑很到位。\n半青皮摸起来很细腻。\n扶手宽度刚刚好。\n点下方链接看看。';
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('脚本');
  sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  sheet.addRow(['4', '抖音', 5, 5, '【M74】【M67】【M97】【M35】【M25】', originalText]);
  const index = getFormulaMaterialIndex(db, 'p', batch);
  const session = await createFormulaImportSession(db, 'p', batch, {
    kind: 'scripts', filename: '脚本.xlsx', bytes: Buffer.from(await wb.xlsx.writeBuffer()),
    expectedRevision: index.revision,
  });
  assert.deepEqual(session.preview.issues, [], JSON.stringify(session.preview.issues));
  confirmFormulaImportSession(db, 'p', batch, session.id, { expectedRevision: index.revision, excludedKeys: [] });
  const confirmed = readFormulaInputs(db, 'p', batch);
  const scriptKey = (confirmed.scripts!.rows[0] as { key: string }).key;

  // 组合改稿：修错字、删 M67、M35 句移到开头、新增按压皮面。
  const nextText = '扶手宽度刚刚好。\n这张沙发坐下去就不想起来了。\n半青皮摸起来很细腻。\n用手按一下皮面，回弹很慢。\n点下方链接看看。';
  const rewrite = await rewriteFormulaScriptFullText(db, 'p', batch, {
    scriptsSessionId: confirmed.scripts!.sessionId, scriptKey, text: nextText,
    expectedRevision: confirmed.revision, expectedDraftRevision: 0,
  });
  assert.equal(rewrite.pendingLines.length, 1);

  // 排序服务正常：新句按「皮面」取 M81；其余行沿用原镜头，不重复取用。
  const assigned = await assignFormulaLineShots(db, 'p', batch, {
    scriptsSessionId: rewrite.session.id, scriptKey, platform: '抖音',
    model: modelAnswering({ 皮面: ['M81', 'M97'] }),
  });
  assert.deepEqual(assigned.assigned.map(item => [item.text, item.code]), [['用手按一下皮面，回弹很慢。', 'M81']]);
  assert.equal(assigned.unresolved.length, 0);
  assert.deepEqual(assigned.map.lines.map(line => line.codes.join(',')), ['M35', 'M74', 'M97', 'M81', 'M25'],
    '新句取实际素材，其余镜头顺序不变');
  assert.deepEqual(formulaPendingShotLines(db, 'p', batch, scriptKey), []);
  assert.deepEqual((readFormulaInputs(db, 'p', batch).drafts[0]!.preview.rows[0] as { codes: string[] }).codes,
    ['M35', 'M74', 'M97', 'M81', 'M25'], '确认入口读到更新后的整条公式');
  // 重试不会叠加重复镜头。
  const retry = await assignFormulaLineShots(db, 'p', batch, {
    scriptsSessionId: rewrite.session.id, scriptKey, platform: '抖音',
    model: modelAnswering({ 皮面: ['M81'] }),
  });
  assert.equal(retry.assigned.length, 0);
  assert.deepEqual(retry.map.lines.map(line => line.codes.join(',')), ['M35', 'M74', 'M97', 'M81', 'M25']);

  // 无候选：稿子保留，继续标出待配镜。
  const second = await rewriteFormulaScriptFullText(db, 'p', batch, {
    scriptsSessionId: rewrite.session.id, scriptKey,
    text: `${nextText}\n再补一句没有对应素材的话。`,
    expectedRevision: rewrite.session.baseRevision,
    expectedDraftRevision: readFormulaInputs(db, 'p', batch).drafts[0]!.draftRevision,
  });
  assert.equal(second.pendingLines.length, 1);
  const none = await assignFormulaLineShots(db, 'p', batch, {
    scriptsSessionId: second.session.id, scriptKey, platform: '抖音',
    model: modelAnswering({}),
  });
  assert.equal(none.assigned.length, 0);
  assert.equal(none.unresolved.length, 1);
  assert.equal(formulaPendingShotLines(db, 'p', batch, scriptKey).length, 1, '无候选时保留待配镜');
  assert.equal((readFormulaInputs(db, 'p', batch).drafts[0]!.preview.rows[0] as { bodyText: string }).bodyText
    .includes('再补一句没有对应素材的话。'), true, '全文仍然保存');

  // 排序失败：同样保留稿子与待配镜。
  const failed = await assignFormulaLineShots(db, 'p', batch, {
    scriptsSessionId: second.session.id, scriptKey, platform: '抖音',
    // 换一个模型身份，避免命中上一次成功排序的缓存。
    model: modelAnswering({}, true, '-fail'),
  });
  assert.equal(failed.unresolved.length, 1);
  assert.match(failed.unresolved[0]!.reason, /不可用|失败/);
  assert.equal(formulaPendingShotLines(db, 'p', batch, scriptKey).length, 1);

  // 重试成功：同一修订只补这一行。
  const success = await assignFormulaLineShots(db, 'p', batch, {
    scriptsSessionId: second.session.id, scriptKey, platform: '抖音',
    // 再次换模型身份，确保真的重新排序；M81 已被前面的皮面句用掉，这里取还没用过的 M67。
    model: modelAnswering({ 没有对应: ['M67', 'M81'] }, false, '-retry'),
  });
  assert.deepEqual(success.assigned.map(item => item.code), ['M67']);
  assert.equal(formulaPendingShotLines(db, 'p', batch, scriptKey).length, 0);

  // 旧修订的迟到结果：草稿确认后，旧草稿已不是当前修订，迟到请求不能覆盖新稿。
  const { confirmFormulaDraftSession } = await import('../lib/live-mixcut/formula/script-rewrite.ts');
  const latest = readFormulaInputs(db, 'p', batch);
  const currentDraft = latest.drafts.find(item => item.id === success.map.scriptsSessionId)!;
  confirmFormulaDraftSession(db, 'p', batch, currentDraft.id,
    { expectedRevision: latest.revision, expectedDraftRevision: currentDraft.draftRevision });
  // 草稿确认后，最初那份已确认脚本不再是当前修订；迟到的旧请求必须被拒绝。
  await assert.rejects(() => assignFormulaLineShots(db, 'p', batch, {
    scriptsSessionId: confirmed.scripts!.sessionId, scriptKey, platform: '抖音',
    model: modelAnswering({ 皮面: ['M81'] }),
  }), /已更新|重新读取/);
  const current = readFormulaScriptLineMap(db, 'p', batch, success.map.scriptsSessionId, scriptKey);
  assert.equal(current!.lines.filter(line => !line.codes.length).length, 0, '新稿没有被旧结果覆盖');
  console.log('script line shots: assign new line, keep others, retry idempotent, no-candidate/failure keep draft, stale rejected');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
