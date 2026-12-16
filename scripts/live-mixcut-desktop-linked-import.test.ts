import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register, syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';

register('./typescript-extension-loader.mjs', import.meta.url);

/**
 * 票 04：桌面大文件原路径登记。
 *
 * 使用真实临时数据根、真实 SQLite、真实 FFmpeg 视频和真实回环路由；
 * 外部服务与收费模型都不参与。
 *
 * 大文件只生成一次，先断言登记前后原片完全不变，再修改夹具检查旧版本失效。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-linked-import-'));
const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-linked-media-'));
const secret = 'test-desktop-secret-4f2c';
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
const previousLiveRoot = process.env.LIVE_MIXCUT_DATA_ROOT;
const previousDesktop = process.env.CREATIVE_STUDIO_DESKTOP;
const previousSecret = process.env.CREATIVE_STUDIO_DESKTOP_SECRET;
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DESKTOP = '1';
process.env.CREATIVE_STUDIO_DESKTOP_SECRET = secret;

assert.equal((await import('../lib/data-root.ts')).dataRoot(), path.resolve(root));
const { NextRequest } = await import('next/server.js');
const projectRoutes = await import('../app/api/live-mixcut/projects/route.ts');
const linkedRoutes = await import('../app/api/desktop/import-linked/route.ts');
const desktopActivityRoutes = await import('../app/api/desktop/activity/route.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { closeDb, getDb } = await import('../lib/db.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { groupFormulaVideoUploads, FORMULA_VIDEO_UPLOAD_LIMITS } = await import('../lib/live-mixcut/formula/video-upload.ts');
const { listAssetSources, registerLinkedSource, relocateLinkedSource, resolveSourceFilePath } = await import('../lib/live-mixcut/media-catalog.ts');
const { resolveVerifiedProjectAssetMedia } = await import('../lib/live-mixcut/project-asset-media.ts');
const { verifyFormulaCandidate } = await import('../lib/live-mixcut/formula/candidate-media.ts');
const contract = await import('../desktop/import-contract.ts');

type Json = Record<string, unknown>;
interface Project { id: string; batchId: string }

let project: Project;
const originalFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
  fetchCalls += 1;
  return originalFetch(...args);
}) as typeof fetch;

async function readJson(response: Response): Promise<Json> {
  return await response.json() as Json;
}

async function callRoute(body: unknown, options: {
  secret?: string | null;
  desktop?: string | null;
  rawBody?: string;
  headers?: Record<string, string>;
} = {}): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(options.headers ?? {}),
  };
  if (options.secret !== null) headers['x-creative-studio-desktop-secret'] = options.secret ?? secret;
  const savedDesktop = process.env.CREATIVE_STUDIO_DESKTOP;
  if (options.desktop !== undefined) {
    if (options.desktop === null) delete process.env.CREATIVE_STUDIO_DESKTOP;
    else process.env.CREATIVE_STUDIO_DESKTOP = options.desktop;
  }
  try {
    return await linkedRoutes.POST(new NextRequest('http://localhost/api/desktop/import-linked', {
      method: 'POST',
      headers,
      body: options.rawBody ?? JSON.stringify(body),
    }));
  } finally {
    if (savedDesktop === undefined) delete process.env.CREATIVE_STUDIO_DESKTOP;
    else process.env.CREATIVE_STUDIO_DESKTOP = savedDesktop;
  }
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk as Buffer));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function snapshotDirectory(directory: string): Array<{ relative: string; size: number }> {
  const rows: Array<{ relative: string; size: number }> = [];
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(current, entry.name);
      const relative = path.relative(directory, absolute);
      if (entry.isDirectory()) walk(absolute);
      else rows.push({ relative, size: fs.lstatSync(absolute).size });
    }
  };
  walk(directory);
  return rows;
}

async function video(filePath: string, color: string): Promise<string> {
  await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=0.6`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', filePath]);
  return filePath;
}

async function importLinked(filePath: string, batchId = project.batchId): Promise<Response> {
  return await callRoute({ projectId: project.id, batchId, filePaths: [filePath] });
}

function linkedSources(assetId: string) {
  return listAssetSources(getDb(), assetId).filter(source => source.sourceKind === 'linked');
}

function bindings(assetId: string) {
  return getFormulaMaterialIndex(getDb(), project.id, project.batchId).bindings.filter(item => item.assetId === assetId);
}

function linkedSourceCount(): number {
  return (getDb().prepare(`SELECT count(*) AS count FROM live_mixcut_asset_sources WHERE sourceKind='linked'`)
    .get() as { count: number }).count;
}

try {
  // 通过真实项目路由完成就绪检查与建表，再建立公式批次。
  project = (await readJson(await projectRoutes.POST(new NextRequest('http://localhost/api/live-mixcut/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeCode: 'K店', productCode: 'LINKED04', editorName: '技术验收' }),
  })))).project as unknown as Project;
  project.batchId = createBatchProduction(getDb(), project.id, '原路径登记', undefined, { planningMode: 'formula' });

  // ---------------------------------------------------------------------------
  // 1. 桌面鉴权：无密钥 / 伪造密钥 / 非桌面模式一律 403。
  // ---------------------------------------------------------------------------
  const smallA = await video(path.join(mediaRoot, 'raw-one.mp4'), 'red');
  const missingSecret = await callRoute({ projectId: project.id, batchId: project.batchId, filePaths: [smallA] }, { secret: null });
  assert.equal(missingSecret.status, 403, '没有桌面密钥必须拒绝');
  const forgedSecret = await callRoute({ projectId: project.id, batchId: project.batchId, filePaths: [smallA] }, { secret: 'x'.repeat(secret.length) });
  assert.equal(forgedSecret.status, 403, '伪造桌面密钥必须拒绝');
  const notDesktop = await callRoute({ projectId: project.id, batchId: project.batchId, filePaths: [smallA] }, { desktop: null });
  assert.equal(notDesktop.status, 403, '非桌面模式不能调用原路径登记');
  const activityDenied = await desktopActivityRoutes.GET(new NextRequest('http://localhost/api/desktop/activity', {
    headers: { 'x-creative-studio-desktop-secret': secret },
  }));
  assert.equal(activityDenied.status, 200, 'activity 路由复用同一桌面鉴权 helper');
  assert.equal(linkedSourceCount(), 0, '被拒绝的请求不能落库');

  // ---------------------------------------------------------------------------
  // 2. 请求体有界且只含单条路径；空路径、NUL、非字符串、越界数组被拒绝。
  // ---------------------------------------------------------------------------
  const invalidBodies: Array<{ body: unknown; rawBody?: string; label: string; status?: number }> = [
    { body: { projectId: project.id, batchId: project.batchId, filePaths: [] }, label: '空数组' },
    { body: { projectId: project.id, batchId: project.batchId, filePaths: [smallA, smallA] }, label: '超过单条' },
    { body: { projectId: project.id, batchId: project.batchId, filePaths: [123] }, label: '非字符串' },
    { body: { projectId: project.id, batchId: project.batchId, filePaths: [''] }, label: '空路径' },
    { body: { projectId: project.id, batchId: project.batchId, filePaths: [`${mediaRoot}\u0000x.mp4`] }, label: 'NUL' },
    { body: { projectId: project.id, filePaths: [smallA] }, label: '缺批次' },
    { body: { projectId: project.id, batchId: project.batchId, filePaths: [smallA] }, rawBody: JSON.stringify({ filler: 'x'.repeat(70 * 1024) }), label: '超过 64 KiB', status: 413 },
  ];
  for (const item of invalidBodies) {
    const response = item.rawBody
      ? await callRoute(null, {
        rawBody: JSON.stringify({
          projectId: project.id, batchId: project.batchId, filePaths: [smallA],
          filler: 'x'.repeat(70 * 1024),
        }),
      })
      : await callRoute(item.body);
    assert.equal(response.status, item.status ?? 400, `${item.label} 必须被拒绝`);
    assert.equal(linkedSourceCount(), 0, `${item.label} 不能落库`);
  }

  // ---------------------------------------------------------------------------
  // 3. 合法登记：稳定 assetId、默认 M 编号、来源身份、批次绑定和重启回读。
  // ---------------------------------------------------------------------------
  const importedResponse = await importLinked(smallA);
  assert.equal(importedResponse.status, 200);
  const imported = await readJson(importedResponse);
  assert.equal((imported.receipts as Json[])[0].status, 'imported');
  assert.equal((imported.receipts as Json[])[0].name, 'raw-one.mp4');
  assert.deepEqual(imported.errors, []);
  assert.equal((imported.assetIds as string[]).length, 1);
  const importedAssetId = (imported.assetIds as string[])[0];
  assert.equal(JSON.stringify(imported).includes(mediaRoot), false, '回执不能泄露绝对路径');
  let index = getFormulaMaterialIndex(getDb(), project.id, project.batchId);
  const importedBinding = index.bindings.find(item => item.assetId === importedAssetId)!;
  assert.equal(importedBinding.logicalCode, 'M1');
  assert.equal(importedBinding.sourcePath, 'raw-one.mp4', 'sourcePath 只能是规范化 basename');
  assert.equal(/[:\\/]|\.\./.test(importedBinding.sourcePath), false, 'sourcePath 不能含盘符、目录或越级');
  assert.equal(importedBinding.available, true, '健康 linked 来源必须可进入正式资料');
  const importedSource = linkedSources(importedAssetId)[0];
  assert.equal(importedSource.locationJson.kind, 'linked');
  assert.equal(resolveSourceFilePath(importedSource.locationJson), path.resolve(smallA));
  assert.equal(importedSource.health, 'healthy');
  assert.ok(importedSource.lastVerifiedIdentityJson, '登记时要持久化文件身份');
  const identity = JSON.parse(importedSource.lastVerifiedIdentityJson!) as { dev: number; ino: number; size: number; mtimeMs: number };
  const liveStat = fs.lstatSync(smallA);
  assert.deepEqual(identity, { dev: liveStat.dev, ino: liveStat.ino, size: liveStat.size, mtimeMs: liveStat.mtimeMs, ctimeMs: liveStat.ctimeMs });
  const readMedia = () => JSON.parse((getDb().prepare('SELECT mediaJson FROM live_mixcut_assets WHERE id = ?').get(importedAssetId) as { mediaJson: string }).mediaJson);
  assert.equal(readMedia().durationSec, undefined, '登记不探测媒体信息');

  // 重试：不重复绑定，回执明确为 skipped。
  const retried = await readJson(await importLinked(smallA));
  assert.equal((retried.receipts as Json[])[0].status, 'skipped');
  assert.equal(linkedSources(importedAssetId).length, 1, '同一路径重试不能新增来源');
  assert.equal(bindings(importedAssetId).length, 1, '同一路径重试不能重复绑定');

  // 重启（重新打开 DB）后身份、编号和绑定仍在。
  closeDb();
  index = getFormulaMaterialIndex(getDb(), project.id, project.batchId);
  const afterRestart = index.bindings.find(item => item.assetId === importedAssetId)!;
  assert.equal(afterRestart.logicalCode, 'M1');
  assert.equal(afterRestart.available, true);
  assert.equal(linkedSources(importedAssetId).length, 1);

  // ---------------------------------------------------------------------------
  // 4. 同内容不同路径复用素材身份并追加可追溯来源；原路径重试复用。
  //
  // 素材身份是内容（ADR-0005）：备份目录里的同内容副本不是新素材，只追加
  // 一个可追溯来源；同名但内容不同仍是两份素材。内容核验只对同样大小的
  // 已登记来源做整文件哈希，不影响「登记不探测媒体信息」。
  // ---------------------------------------------------------------------------
  const alternateDirectory = path.join(mediaRoot, 'backup');
  fs.mkdirSync(alternateDirectory, { recursive: true });
  const alternate = path.join(alternateDirectory, 'raw-one-alias.mp4');
  fs.copyFileSync(smallA, alternate);
  const alternateReceipt = await readJson(await importLinked(alternate));
  assert.equal((alternateReceipt.receipts as Json[])[0].status, 'imported');
  const alternateAssetId = (alternateReceipt.assetIds as string[])[0];
  assert.equal(alternateAssetId, importedAssetId, '同内容不同路径复用素材身份');
  assert.deepEqual(linkedSources(importedAssetId).map(source => path.resolve(resolveSourceFilePath(source.locationJson))).sort(),
    [path.resolve(smallA), path.resolve(alternate)].sort(), '新增路径登记为可追溯来源');
  assert.equal(bindings(alternateAssetId).find(item => item.sourcePath === 'raw-one-alias.mp4')?.logicalCode, 'M1',
    '同内容副本共享既有软件编号');
  const moved = path.join(alternateDirectory, 'moved.mp4');
  const alternateSourceId = linkedSources(alternateAssetId)
    .find(source => path.resolve(resolveSourceFilePath(source.locationJson)) === path.resolve(alternate))!.id;
  fs.renameSync(alternate, moved);
  await relocateLinkedSource(getDb(), project.id, alternateAssetId, { sourceId: alternateSourceId, newFilePath: moved });
  assert.equal(path.resolve(resolveSourceFilePath(
    linkedSources(alternateAssetId).find(source => source.id === alternateSourceId)!.locationJson)), moved);

  const legacyPath = await video(path.join(mediaRoot, 'legacy.mp4'), 'yellow');
  const legacyAssetId = await registerLinkedSource(getDb(), project.id, { filePath: legacyPath });
  const legacyReceipt = await readJson(await importLinked(legacyPath));
  assert.equal((legacyReceipt.assetIds as string[])[0], legacyAssetId, '同一旧原片沿用已登记的素材身份');

  const sameNameA = await video(path.join(mediaRoot, 'same-name.mp4'), 'blue');
  const secondDirectory = path.join(mediaRoot, 'second');
  fs.mkdirSync(secondDirectory, { recursive: true });
  const sameNameB = await video(path.join(secondDirectory, 'same-name.mp4'), 'green');
  const sameNameReceiptA = await readJson(await importLinked(sameNameA));
  const sameNameReceiptB = await readJson(await importLinked(sameNameB));
  const sameNameAssetA = (sameNameReceiptA.assetIds as string[])[0];
  const sameNameAssetB = (sameNameReceiptB.assetIds as string[])[0];
  assert.notEqual(sameNameAssetA, sameNameAssetB, '同名但内容不同必须是两份素材');
  assert.equal(linkedSources(sameNameAssetA).length, 1);
  assert.equal(linkedSources(sameNameAssetB).length, 1);
  index = getFormulaMaterialIndex(getDb(), project.id, project.batchId);
  const codes = new Set(index.bindings.filter(item => [sameNameAssetA, sameNameAssetB].includes(item.assetId))
    .map(item => item.logicalCode));
  assert.equal(codes.size, 2, '两份同名异内容素材各自取得编号');

  // 相机常把不同镜头写成相同大小。用同一段视频加等长填充，分别改变中部和末尾。
  {
    const base = Buffer.concat([fs.readFileSync(smallA), Buffer.alloc(512 * 1024)]);
    const save = (name: string, offset?: number) => {
      const file = path.join(mediaRoot, name);
      const bytes = Buffer.from(base);
      if (offset !== undefined) bytes[offset] ^= 1;
      fs.writeFileSync(file, bytes);
      return file;
    };
    const original = save('camera-a.mp4');
    const different = save('camera-b.mp4', Math.floor(base.length / 2));
    const collision = save('camera-c.mp4', base.length - 1);
    const copy = save('camera-copy.mp4');
    const registerFile = async (file: string) => {
      const receipt = await readJson(await importLinked(file));
      assert.deepEqual(receipt.errors, []);
      return (receipt.assetIds as string[])[0];
    };
    const first = await registerFile(original);
    const streams = mock.method(fs, 'createReadStream');
    syncBuiltinESMExports();
    try {
      assert.notEqual(await registerFile(different), first);
      assert.equal(streams.mock.callCount(), 0, '同大小但中部不同的原片不应启动整文件哈希');
      assert.notEqual(await registerFile(collision), first, '抽样相同也要核验其余内容');
      assert.equal(await registerFile(copy), first, '真正的副本仍复用素材身份');
      assert.ok(streams.mock.callCount() >= 2, '相同抽样必须经过完整内容核验');
    } finally {
      streams.mock.restore();
      syncBuiltinESMExports();
    }
  }

  // 健康 linked 来源可以进入正式资料视图（而不是只有托管副本）。
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const view = readFormulaMaterialView(getDb(), project.id, project.batchId);
  const linkedItem = view.items.find(item => item.assetId === importedAssetId)!;
  assert.equal(linkedItem.available, true);
  assert.equal(linkedItem.sources.some(source => source.available), true);

  // 打开预览后，原路径素材可以用已读到的时长保存人工区间。
  const hashFile = async () => assert.fail('读取原路径素材不需要整文件哈希');
  await resolveVerifiedProjectAssetMedia(getDb(), project.id, importedAssetId, { hashFile });
  const candidate = await verifyFormulaCandidate(getDb(), project.id, importedAssetId,
    afterRestart.contentFingerprint, [{ id: importedSource.id, location: importedSource.locationJson }],
    new AbortController().signal, { hashFile });
  assert.ok(candidate, '轻量登记的原片能作为正式候选');
  const { readFormulaAssetRanges, saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const rangesBefore = readFormulaAssetRanges(getDb(), project.id, project.batchId);
  const rangeItem = rangesBefore.items.find(item => item.assetId === importedAssetId)!;
  assert.ok(rangeItem, '原路径素材必须进入人工区间列表');
  const rangesAfterSave = await saveFormulaAssetRanges(getDb(), project.id, project.batchId, {
    assetId: importedAssetId,
    contentFingerprint: rangeItem.contentFingerprint,
    expectedInputRevision: rangesBefore.inputRevision,
    expectedRangeRevision: 0,
    confirmed: true,
    ranges: [{ inUs: 0, outUs: 600_000, label: '原路径片段' }],
  });
  assert.equal(rangesAfterSave.items.find(item => item.assetId === importedAssetId)?.saved?.ranges[0]?.outUs, 600_000,
    'linked 原片必须可用于人工有效区间');
  assert.ok(readMedia().durationSec > 0, '实际读取媒体后保存时长');

  // ---------------------------------------------------------------------------
  // 5. 路径问题在登记时返回，容器问题在读取媒体时返回。
  // ---------------------------------------------------------------------------
  const empty = path.join(mediaRoot, 'empty.mp4');
  fs.writeFileSync(empty, '');
  const emptyReceipt = await readJson(await importLinked(empty));
  assert.equal((emptyReceipt.receipts as Json[])[0].status, 'failed');
  assert.match(String((emptyReceipt.errors as Json[])[0].message), /空/);

  const corrupt = path.join(mediaRoot, 'corrupt.mp4');
  fs.writeFileSync(corrupt, Buffer.from('this is not a video container'));
  const corruptReceipt = await readJson(await importLinked(corrupt));
  assert.equal((corruptReceipt.receipts as Json[])[0].status, 'imported');
  await assert.rejects(resolveVerifiedProjectAssetMedia(getDb(), project.id, (corruptReceipt.assetIds as string[])[0]), /媒体信息/);

  const disguised = path.join(mediaRoot, 'disguised.webm');
  fs.copyFileSync(smallA, disguised);
  const disguisedReceipt = await readJson(await importLinked(disguised));
  assert.equal((disguisedReceipt.receipts as Json[])[0].status, 'imported');
  await assert.rejects(resolveVerifiedProjectAssetMedia(getDb(), project.id, (disguisedReceipt.assetIds as string[])[0]), /媒体信息/);

  const directoryWithVideoExtension = path.join(mediaRoot, 'folder.mp4');
  fs.mkdirSync(directoryWithVideoExtension, { recursive: true });
  const directoryReceipt = await readJson(await importLinked(directoryWithVideoExtension));
  assert.equal((directoryReceipt.receipts as Json[])[0].status, 'failed');
  assert.match(String((directoryReceipt.errors as Json[])[0].message), /普通文件|不存在/);

  // Windows 没有创建文件符号链接的权限时，用 junction（同样是符号链接路径）
  // 验证 lstat 拒绝；两者都不允许进入登记。
  const junction = path.join(mediaRoot, 'linked-directory');
  let symlinkChecked = false;
  try {
    fs.symlinkSync(mediaRoot, junction, 'junction');
    const junctionReceipt = await readJson(await importLinked(junction));
    assert.equal((junctionReceipt.receipts as Json[])[0].status, 'failed', '符号链接/junction 必须被拒绝');
    symlinkChecked = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
  } finally {
    fs.rmSync(junction, { force: true, recursive: true });
  }
  if (!symlinkChecked) console.log('desktop-linked-import: 当前系统不允许创建符号链接，符号链接路径未实测');

  // 相对路径 / 越级路径不能借回环接口登记：共享的绝对路径校验在请求层直接拒绝。
  const relativeResponse = await importLinked('raw-one.mp4');
  assert.equal(relativeResponse.status, 400, '相对路径必须在请求层拒绝');
  const relativeBody = await readJson(relativeResponse);
  assert.match(String(relativeBody.message), /绝对路径|原生选择/);
  assert.equal(JSON.stringify(relativeBody).includes('raw-one.mp4'), false, '拒绝原因不能回显路径');

  // ---------------------------------------------------------------------------
  // 6. 真实超过 256 MiB 的原片：成功登记、不复制、不改名、不在旁边写任何文件。
  // ---------------------------------------------------------------------------
  const largeDirectory = path.join(mediaRoot, 'large-source');
  fs.mkdirSync(largeDirectory, { recursive: true });
  const largePath = path.join(largeDirectory, 'camera-original.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
    '-vf', 'noise=alls=100:allf=t+u', '-t', '8',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-pix_fmt', 'yuv420p', '-y', largePath]);
  const largeSize = fs.statSync(largePath).size;
  assert.ok(largeSize > 256 * 1024 * 1024, `大文件夹具必须超过 256 MiB，实际 ${largeSize}`);
  const largeHashBefore = await sha256File(largePath);
  const largeStatBefore = fs.statSync(largePath);
  const largeNameBefore = path.basename(largePath);
  const largeListingBefore = snapshotDirectory(largeDirectory);

  const largeReceipt = await readJson(await importLinked(largePath));
  assert.equal((largeReceipt.receipts as Json[])[0].status, 'imported');
  const largeAssetId = (largeReceipt.assetIds as string[])[0];
  assert.ok(largeAssetId);
  assert.equal(await sha256File(largePath), largeHashBefore, '登记不能修改原片内容');
  const largeStatAfter = fs.statSync(largePath);
  assert.equal(largeStatAfter.size, largeStatBefore.size);
  assert.equal(largeStatAfter.mtimeMs, largeStatBefore.mtimeMs);
  assert.equal(path.basename(largePath), largeNameBefore);
  assert.deepEqual(snapshotDirectory(largeDirectory), largeListingBefore, '原片目录不能出现代理、转码或任何衍生物');
  assert.deepEqual(linkedSources(largeAssetId).map(source => source.sourceKind), ['linked'], '原路径登记只能留下 linked 来源');
  const largeRelative = path.relative(path.join(root, 'storage'), largePath);
  assert.equal(fs.existsSync(path.join(root, 'storage', 'live-mixcut', 'media', project.id, largeRelative)), false);
  const largeBinding = getFormulaMaterialIndex(getDb(), project.id, project.batchId).bindings
    .find(item => item.assetId === largeAssetId)!;
  assert.equal(largeBinding.sourcePath, 'camera-original.mp4');
  assert.equal(largeBinding.available, true);

  // ---------------------------------------------------------------------------
  // 7. 文件变化后保留旧绑定，但只能将新版本登记为新素材。
  // ---------------------------------------------------------------------------
  const beforeRaceSourceCount = linkedSources(largeAssetId).length;
  const beforeRaceBindingCount = bindings(largeAssetId).length;
  const beforeRaceTotalSources = linkedSourceCount();
  const beforeRaceIdentity = linkedSources(largeAssetId)[0].lastVerifiedIdentityJson;
  fs.appendFileSync(largePath, Buffer.alloc(4096));
  const changed = await readJson(await importLinked(largePath));
  assert.equal((changed.receipts as Json[])[0].status, 'imported');
  assert.notEqual((changed.assetIds as string[])[0], largeAssetId);
  assert.equal(linkedSourceCount(), beforeRaceTotalSources + 1);
  assert.equal(linkedSources(largeAssetId).length, beforeRaceSourceCount);
  assert.equal(bindings(largeAssetId).length, beforeRaceBindingCount);
  assert.equal(linkedSources(largeAssetId)[0].health, 'changed');
  assert.equal(linkedSources(largeAssetId)[0].lastVerifiedIdentityJson, beforeRaceIdentity, '旧素材的文件身份不能被覆盖');

  // ---------------------------------------------------------------------------
  // 8. 浏览器上传限额保持 256 MiB；桌面原路径登记不受此限制。
  // ---------------------------------------------------------------------------
  assert.equal(FORMULA_VIDEO_UPLOAD_LIMITS.fileBytes, 256 * 1024 * 1024);
  const atLimit = groupFormulaVideoUploads([{ name: 'at-limit.mp4', size: 256 * 1024 * 1024 }]);
  assert.equal(atLimit.rejected.length, 0);
  const overLimit = groupFormulaVideoUploads([{ name: 'too-large.mp4', size: 256 * 1024 * 1024 + 1 }]);
  assert.equal(overLimit.rejected.length, 1);
  assert.match(overLimit.rejected[0].message, /256 MiB/);

  // ---------------------------------------------------------------------------
  // 9. 桌面桥接纯函数：请求体、上下文、回执解析和进度都不携带绝对路径。
  // ---------------------------------------------------------------------------
  assert.deepEqual(contract.buildLinkedImportRequestBody({
    projectId: 'p', batchId: 'b', filePath: 'C:\\相机\\原片.mp4',
  }), { projectId: 'p', batchId: 'b', filePaths: ['C:\\相机\\原片.mp4'] });
  assert.deepEqual(contract.buildLinkedImportRequestBody({
    projectId: 'p', filePath: 'C:\\相机\\原片.mp4',
  }), { projectId: 'p', filePaths: ['C:\\相机\\原片.mp4'] });
  assert.deepEqual(contract.normalizeLinkedImportContext(undefined), undefined);
  assert.deepEqual(contract.normalizeLinkedImportContext({ batchId: 'b' }), { batchId: 'b' });
  assert.deepEqual(contract.normalizeLinkedImportContext({ batchId: 'b', planId: 'p' }), { batchId: 'b', planId: 'p' });
  assert.throws(() => contract.normalizeLinkedImportContext({ planId: 'p' }), /batchId/);
  assert.throws(() => contract.normalizeLinkedImportContext({ batchId: 5 }), /batchId/);
  assert.throws(() => contract.normalizeLinkedImportContext({ filePath: 'C:\\秘密\\原片.mp4' }), /filePath/);
  assert.throws(() => contract.normalizeLinkedImportContext('batch'), /上下文/);

  const parsed = contract.parseLinkedImportResponse({
    receipts: [
      { index: 0, name: 'C:\\秘密\\原片.mp4', status: 'imported' },
      { index: 1, name: '../逃逸.mp4', status: 'skipped' },
      { index: 2, name: '坏.mp4', status: 'failed', message: '文件在核验期间发生变化' },
    ],
    assetIds: ['asset-1'],
    errors: [{ index: 2, message: '文件在核验期间发生变化' }],
  });
  assert.equal(parsed.imported, 1);
  assert.equal(parsed.skipped, 1);
  assert.equal(parsed.failed.length, 1);
  assert.equal(parsed.failed[0].index, 2);
  assert.equal(parsed.failed[0].name, '坏.mp4');
  assert.equal(JSON.stringify(parsed).includes('秘密'), false, '回执解析必须剥掉绝对路径');
  assert.equal(JSON.stringify(parsed).includes('..'), false, '回执解析不能保留越级路径');

  const progress = contract.linkedImportProgress({
    requestId: 'request-1', completed: 1, total: 2, filePath: 'C:\\秘密\\原片.mp4', status: 'imported',
  });
  assert.deepEqual(progress, { requestId: 'request-1', completed: 1, total: 2, name: '原片.mp4', status: 'imported' });
  assert.equal(JSON.stringify(progress).includes('秘密'), false, '进度事件不能携带绝对路径');

  // 单条执行/超时/取消：主进程与渲染进程共用的纯契约。
  {
    const timeoutProgress: string[] = [];
    const timeoutPosted: number[] = [];
    const timedOut = await contract.runLinkedImportBatch({
      requestId: 'timeout-batch',
      filePaths: ['C:\\秘密\\first.mp4', 'C:\\秘密\\second.mp4'],
      timeoutMs: 20,
      onProgress: value => timeoutProgress.push(`${value.completed}/${value.total}:${value.status}:${value.name}`),
      post: async (_filePath, index, signal) => {
        timeoutPosted.push(index);
        if (index === 0) return { imported: 1, skipped: 0, failed: [] };
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 1_000);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(signal.reason ?? new Error('aborted'));
          }, { once: true });
        });
        return { imported: 1, skipped: 0, failed: [] };
      },
    });
    assert.equal(timedOut.imported, 1, '单条超时不能抹掉已成功条目');
    assert.deepEqual(timedOut.failed.map(item => item.index), [1], '超时只记当前条');
    assert.match(timedOut.failed[0].message, /超时|超过 1 秒/, '超时要映射成可读失败回执');
    assert.deepEqual(timeoutPosted, [0, 1], '超时后其他条照常发起');
    assert.equal(JSON.stringify(timedOut).includes('秘密'), false, '超时回执不能含绝对路径');
    assert.ok(timeoutProgress.includes('1/2:imported:first.mp4'));
  }

  {
    const controller = new AbortController();
    const cancelPosted: number[] = [];
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>(resolve => { releaseSecond = resolve; });
    const running = contract.runLinkedImportBatch({
      requestId: 'cancel-batch',
      filePaths: ['C:\\秘密\\one.mp4', 'C:\\秘密\\two.mp4', 'C:\\秘密\\three.mp4'],
      signal: controller.signal,
      post: async (_filePath, index, signal) => {
        cancelPosted.push(index);
        if (index === 0) return { imported: 1, skipped: 0, failed: [] };
        if (index === 1) {
          await new Promise<void>((resolve, reject) => {
            secondGate.then(resolve);
            signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true });
          });
          return { imported: 1, skipped: 0, failed: [] };
        }
        return { imported: 1, skipped: 0, failed: [] };
      },
    });
    while (cancelPosted.length < 2) await new Promise(resolve => setTimeout(resolve, 5));
    controller.abort(new Error('用户停止'));
    releaseSecond();
    const cancelled = await running;
    assert.equal(cancelled.imported, 1, '取消后已成功条目保留');
    assert.deepEqual(cancelPosted, [0, 1], '取消当前条后，剩余条不再发起');
    assert.deepEqual(cancelled.failed.map(item => item.index), [1, 2], '当前条和剩余条都标为失败');
    assert.ok(cancelled.failed.every(item => item.message === contract.LINKED_IMPORT_CANCELLED_MESSAGE),
      '取消原因必须是安全的「已停止」');
    assert.equal(JSON.stringify(cancelled).includes('秘密'), false, '取消回执不能含绝对路径');
  }

  {
    const preAborted = new AbortController();
    preAborted.abort();
    let preAbortedPosts = 0;
    const preCancelled = await contract.runLinkedImportBatch({
      requestId: 'pre-cancelled',
      filePaths: ['C:\\秘密\\a.mp4', 'C:\\秘密\\b.mp4'],
      signal: preAborted.signal,
      post: async () => { preAbortedPosts += 1; return { imported: 1, skipped: 0, failed: [] }; },
    });
    assert.equal(preAbortedPosts, 0, '开始前已取消时不能发起请求');
    assert.equal(preCancelled.failed.length, 2);
    assert.ok(preCancelled.failed.every(item => item.message === contract.LINKED_IMPORT_CANCELLED_MESSAGE));
  }

  assert.equal(fetchCalls, 0, '登记与分析不得调用任何外部模型服务');

  console.log('desktop-linked-import: 鉴权、请求边界、大文件原路径登记、去重、失败回执、重启回读、浏览器限额与桥接契约通过');
} finally {
  globalThis.fetch = originalFetch;
  closeDb();
  if (previousLiveRoot === undefined) delete process.env.LIVE_MIXCUT_DATA_ROOT;
  else process.env.LIVE_MIXCUT_DATA_ROOT = previousLiveRoot;
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  if (previousDesktop === undefined) delete process.env.CREATIVE_STUDIO_DESKTOP;
  else process.env.CREATIVE_STUDIO_DESKTOP = previousDesktop;
  if (previousSecret === undefined) delete process.env.CREATIVE_STUDIO_DESKTOP_SECRET;
  else process.env.CREATIVE_STUDIO_DESKTOP_SECRET = previousSecret;
  fs.rmSync(mediaRoot, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
}
