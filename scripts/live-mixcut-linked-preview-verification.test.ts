import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register('./typescript-extension-loader.mjs', import.meta.url);

/**
 * 票 05：核验缓存、受控预览代理与原片重新定位。
 *
 * 全部使用真实临时数据根、真实 SQLite、真实 FFmpeg 媒体和真实回环路由；
 * 不调用任何外部模型服务。哈希次数通过注入 hashFile 观察，不以 HTTP 200
 * 代替性能证据。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linked-preview-verification-'));
const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'linked-preview-media-'));
const secret = '{{SECRET_9f21kq7m}}';
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
const previousDesktop = process.env.CREATIVE_STUDIO_DESKTOP;
const previousSecret = process.env.CREATIVE_STUDIO_DESKTOP_SECRET;
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DESKTOP = '1';
process.env.CREATIVE_STUDIO_DESKTOP_SECRET = secret;

const { NextRequest } = await import('next/server.js');
const projectRoutes = await import('../app/api/live-mixcut/projects/route.ts');
const previewRoutes = await import('../app/api/live-mixcut/assets/[assetId]/preview/route.ts');
const relocateRoutes = await import('../app/api/desktop/relocate-linked/route.ts');
const materialViewRoutes = await import('../app/api/live-mixcut/batches/[id]/formula/material-view/route.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { closeDb, getDb } = await import('../lib/db.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const {
  computeFileSha256,
  listAssetSources,
  registerLinkedSource,
  verifyAssetSources,
} = await import('../lib/live-mixcut/media-catalog.ts');
const {
  materializeProjectAssetThumbnail,
  resolveVerifiedProjectAssetMedia,
} = await import('../lib/live-mixcut/project-asset-media.ts');
const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');

type Json = Record<string, unknown>;
interface Project { id: string; batchId: string }

let project: Project;

async function readJson(response: Response): Promise<Json> {
  return await response.json() as Json;
}

async function video(filePath: string, color: string, seconds = 0.6): Promise<string> {
  await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', filePath]);
  return filePath;
}

/** 真实大文件：可解码、明显大于常见小夹具，用于 Range 和哈希次数证据。 */
async function largeVideo(filePath: string): Promise<string> {
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
    '-vf', 'noise=alls=100:allf=t+u', '-t', '3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-pix_fmt', 'yuv420p', '-y', filePath]);
  return filePath;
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

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`等待超时：${label}`);
}

function sourceOf(assetId: string, sourceKind: 'linked' | 'managed' = 'linked') {
  return listAssetSources(getDb(), assetId).find(source => source.sourceKind === sourceKind);
}

function bindAsset(assetId: string, sourcePath: string) {
  return registerFormulaAssetBinding(getDb(), project.id, project.batchId, {
    assetId,
    sourcePath,
    assignDefaultCode: true,
  });
}

function previewRequest(assetId: string, headers: Record<string, string> = {}) {
  return new NextRequest(
    `http://localhost/api/live-mixcut/assets/${assetId}/preview?projectId=${encodeURIComponent(project.id)}`,
    { headers },
  );
}

async function callRelocate(body: unknown, options: {
  secret?: string | null;
  desktop?: string | null;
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
    return await relocateRoutes.POST(new NextRequest('http://localhost/api/desktop/relocate-linked', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }));
  } finally {
    if (savedDesktop === undefined) delete process.env.CREATIVE_STUDIO_DESKTOP;
    else process.env.CREATIVE_STUDIO_DESKTOP = savedDesktop;
  }
}

try {
  project = (await readJson(await projectRoutes.POST(new NextRequest('http://localhost/api/live-mixcut/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeCode: 'K店', productCode: 'LINKED05', editorName: '技术验收' }),
  })))).project as unknown as Project;
  project.batchId = createBatchProduction(getDb(), project.id, '核验缓存', undefined, { planningMode: 'formula' });

  // ---------------------------------------------------------------------------
  // 1. 首次完整核验后，连续预览/Range/缩略图只 stat，不再整文件哈希。
  // ---------------------------------------------------------------------------
  const directPath = await largeVideo(path.join(mediaRoot, 'direct-large.mp4'));
  const directSize = fs.statSync(directPath).size;
  assert.ok(directSize > 16 * 1024 * 1024, `Range 夹具应足够大，实际 ${directSize}`);
  const directHash = await computeFileSha256(directPath);
  const directAssetId = await registerLinkedSource(getDb(), project.id, { filePath: directPath, displayName: 'direct-large.mp4' });
  bindAsset(directAssetId, 'direct-large.mp4');
  const directSource = sourceOf(directAssetId)!;
  assert.equal(directSource.health, 'healthy');
  assert.ok(directSource.lastVerifiedIdentityJson, '登记时必须记录完整核验身份');

  // 抹掉身份模拟“只有内容身份、还没有可复用核验结论”的旧来源，观察首次完整核验。
  getDb().prepare('UPDATE live_mixcut_asset_sources SET lastVerifiedIdentityJson = NULL WHERE id = ?').run(directSource.id);
  let hashCalls = 0;
  const countedHash = async (filePath: string): Promise<string> => {
    hashCalls += 1;
    return computeFileSha256(filePath);
  };
  const firstResolved = await resolveVerifiedProjectAssetMedia(getDb(), project.id, directAssetId, {
    fast: true,
    hashFile: countedHash,
  });
  assert.equal(firstResolved.fingerprint, directHash, '完整核验必须返回真实内容指纹');
  assert.ok(hashCalls >= 2, `首次完整核验应读取整文件至少两遍，实际 ${hashCalls}`);
  const persistedIdentity = sourceOf(directAssetId)!.lastVerifiedIdentityJson;
  assert.ok(persistedIdentity, '完整核验成功后必须持久化文件身份');

  hashCalls = 0;
  for (let index = 0; index < 3; index += 1) {
    await resolveVerifiedProjectAssetMedia(getDb(), project.id, directAssetId, {
      fast: true,
      hashFile: countedHash,
    });
  }
  assert.equal(hashCalls, 0, '身份一致的连续来源解析不能重复整文件哈希');

  // 来源健康异常时即使身份一致也不能走快速路径，必须重新完整核验并恢复健康。
  getDb().prepare(`UPDATE live_mixcut_asset_sources SET health = 'offline' WHERE id = ?`).run(directSource.id);
  hashCalls = 0;
  await resolveVerifiedProjectAssetMedia(getDb(), project.id, directAssetId, { fast: true, hashFile: countedHash });
  assert.ok(hashCalls >= 2, `来源非 healthy 时必须重新完整核验，实际 ${hashCalls}`);
  assert.equal(sourceOf(directAssetId)!.health, 'healthy');
  hashCalls = 0;
  await resolveVerifiedProjectAssetMedia(getDb(), project.id, directAssetId, { fast: true, hashFile: countedHash });
  assert.equal(hashCalls, 0, '恢复健康后的下一次解析回到 stat 快速路径');

  hashCalls = 0;
  const firstThumbnail = await materializeProjectAssetThumbnail(getDb(), project.id, directAssetId, 'cover', {
    hashFile: countedHash,
  });
  assert.ok(fs.existsSync(firstThumbnail.absolutePath), '缩略图必须发布到受控缓存');
  assert.ok(firstThumbnail.absolutePath.startsWith(path.join(root, 'storage', 'live-mixcut', 'media', 'thumbnails')),
    `缩略图不能写进原片目录：${firstThumbnail.absolutePath}`);
  hashCalls = 0;
  await materializeProjectAssetThumbnail(getDb(), project.id, directAssetId, 'cover', { hashFile: countedHash });
  assert.equal(hashCalls, 0, '缩略图缓存命中后不能再整文件哈希');

  // 真实 Range：只返回请求的区间，原片按 Range 流式读取。
  const rangeResponse = await previewRoutes.GET(previewRequest(directAssetId, { range: 'bytes=0-99' }), {
    params: Promise.resolve({ assetId: directAssetId }),
  });
  assert.equal(rangeResponse.status, 206, 'Range 预览必须返回 206');
  assert.equal(rangeResponse.headers.get('content-range'), `bytes 0-99/${directSize}`);
  assert.equal(rangeResponse.headers.get('content-length'), '100');
  assert.equal(rangeResponse.headers.get('x-preview-source'), 'original', '可直放原片必须走 original');
  assert.equal(rangeResponse.headers.get('x-preview-proxy-status'), 'not_needed');
  assert.equal((await rangeResponse.arrayBuffer()).byteLength, 100, 'Range 响应不能夹带完整文件');

  const tailStart = directSize - 100;
  const tailResponse = await previewRoutes.GET(previewRequest(directAssetId, { range: `bytes=${tailStart}-${directSize - 1}` }), {
    params: Promise.resolve({ assetId: directAssetId }),
  });
  assert.equal(tailResponse.status, 206);
  assert.equal(tailResponse.headers.get('content-range'), `bytes ${tailStart}-${directSize - 1}/${directSize}`);
  assert.equal((await tailResponse.arrayBuffer()).byteLength, 100);

  // Chromium abandons an open-ended read when it locates the next audio packet.
  const { projectAssetMediaResponse } = await import('../lib/live-mixcut/project-asset-media-response.ts');
  const largeFile = path.join(root, 'seek-range.bin');
  fs.writeFileSync(largeFile, Buffer.alloc(512 * 1024));
  const released = Promise.withResolvers<void>();
  const rangeReader = projectAssetMediaResponse(new Request('http://localhost/media', { headers: { range: 'bytes=0-' } }),
    largeFile, 'application/octet-stream', {}, undefined, { onClose: released.resolve }).body!.getReader();
  assert.equal((await rangeReader.read()).done, false);
  await rangeReader.cancel();
  await released.promise;
  assert.equal((await rangeReader.read()).done, true);

  // ---------------------------------------------------------------------------
  // 2. 身份变化：mtime 变化会重新完整核验并刷新身份；内容变化明确失败。
  // ---------------------------------------------------------------------------
  const identityPath = await video(path.join(mediaRoot, 'identity.mp4'), 'yellow');
  const identityAssetId = await registerLinkedSource(getDb(), project.id, { filePath: identityPath, displayName: 'identity.mp4' });
  bindAsset(identityAssetId, 'identity.mp4');
  hashCalls = 0;
  fs.utimesSync(identityPath, new Date(), new Date(Date.now() + 5_000));
  const touched = await resolveVerifiedProjectAssetMedia(getDb(), project.id, identityAssetId, {
    fast: true,
    hashFile: countedHash,
  });
  assert.equal(touched.fingerprint, await computeFileSha256(identityPath), 'mtime 变化后必须重新完整核验');
  assert.ok(hashCalls >= 2, `身份不一致时必须重新完整读取，实际 ${hashCalls}`);
  const refreshedIdentity = JSON.parse(sourceOf(identityAssetId)!.lastVerifiedIdentityJson!) as { mtimeMs: number };
  assert.equal(refreshedIdentity.mtimeMs, fs.lstatSync(identityPath).mtimeMs, '核验后必须刷新持久化身份');
  hashCalls = 0;
  await resolveVerifiedProjectAssetMedia(getDb(), project.id, identityAssetId, { fast: true, hashFile: countedHash });
  assert.equal(hashCalls, 0, '刷新身份后的下一次解析必须回到 stat 快速路径');

  const changedContent = await video(path.join(mediaRoot, 'identity-replacement.mp4'), 'magenta', 0.8);
  fs.copyFileSync(changedContent, identityPath);
  hashCalls = 0;
  await assert.rejects(
    resolveVerifiedProjectAssetMedia(getDb(), project.id, identityAssetId, { fast: true, hashFile: countedHash }),
    /内容已变化/,
    '同路径不同内容必须明确失败，不能继续使用旧结论',
  );
  assert.ok(hashCalls >= 1, '内容变化时必须重新读取整文件确认');
  assert.equal(sourceOf(identityAssetId)!.health, 'changed', '内容变化来源必须标记 changed');

  // ---------------------------------------------------------------------------
  // 3. 开启单条代理后可按 Range 播放，生成前浏览不会启动旧版受控转码。
  // ---------------------------------------------------------------------------
  const {
    ensureAssetPreviewProxy,
    getPreviewProxyStatus,
    isBrowserPlayableMedia,
    previewProxyAbsolutePath,
    cleanupAssetPreviewProxyCache,
    acquirePreviewProxyLease,
    previewProxyLeasePath,
    PREVIEW_PROXY_PROFILE_VERSION,
  } = await import('../lib/live-mixcut/asset-preview-proxy.ts');
  const { probeVideoMedia } = await import('../lib/ffmpeg.ts');
  const proxyPath = path.join(mediaRoot, 'needs-proxy.mov');
  // .mov 即使内部是 H.264 也不按浏览器可直放处理（与旧预览衍生物规则一致）。
  await video(proxyPath, 'cyan');
  const proxyAssetId = await registerLinkedSource(getDb(), project.id, { filePath: proxyPath, displayName: 'needs-proxy.mov' });
  bindAsset(proxyAssetId, 'needs-proxy.mov');
  const proxySource = sourceOf(proxyAssetId)!;
  const proxyHashBefore = await computeFileSha256(proxyPath);
  const mediaRootBefore = snapshotDirectory(mediaRoot);

  // 需要代理、尚未生成、没有失败/租约/在飞任务时必须是 pending，不能伪装成 generating。
  assert.equal(
    getPreviewProxyStatus(proxyAssetId, `sha256:${proxyHashBefore}`, true),
    'pending',
    '未生成且无失败、无活动租约时必须报告 pending',
  );

  const waiting = await previewRoutes.GET(previewRequest(proxyAssetId), { params: Promise.resolve({ assetId: proxyAssetId }) });
  assert.equal(waiting.status, 503);
  assert.equal(waiting.headers.get('x-preview-proxy-status'), 'pending');
  const { upsertPreviewProxyRow } = await import('../lib/live-mixcut/preview-proxy/store.ts');
  const { prepareAssetPreviewProxy } = await import('../lib/live-mixcut/preview-proxy/generate.ts');
  const sidecar = upsertPreviewProxyRow(getDb(), { projectId: project.id, assetId: proxyAssetId,
    source: proxySource, contentFingerprint: `sha256:${proxyHashBefore}`, fingerprint: proxyHashBefore });
  const prepared = await prepareAssetPreviewProxy(getDb(), project.id, proxyAssetId);
  assert.ok(prepared.ok, prepared.reason);
  const proxyResponse = await previewRoutes.GET(previewRequest(proxyAssetId), {
    params: Promise.resolve({ assetId: proxyAssetId }),
  });
  assert.equal(proxyResponse.status, 200, `代理预览失败：${proxyResponse.status}`);
  assert.equal(proxyResponse.headers.get('x-preview-source'), 'proxy');
  assert.equal(proxyResponse.headers.get('x-preview-proxy-status'), 'ready');
  assert.equal(proxyResponse.headers.get('content-type'), 'video/mp4');
  const proxyBytes = Buffer.from(await proxyResponse.arrayBuffer());
  assert.ok(proxyBytes.length > 0);

  const originalRequest = previewRequest(proxyAssetId, { range: 'bytes=0-99' });
  originalRequest.nextUrl.searchParams.set('original', '1');
  const originalResponse = await previewRoutes.GET(originalRequest, { params: Promise.resolve({ assetId: proxyAssetId }) });
  assert.equal(originalResponse.headers.get('x-preview-source'), 'original');
  assert.deepEqual(Buffer.from(await originalResponse.arrayBuffer()), fs.readFileSync(proxyPath).subarray(0, 100));

  const previewCacheRoot = path.join(root, 'storage', 'live-mixcut', 'cache', 'previews');
  assert.equal(fs.existsSync(previewProxyAbsolutePath(proxyAssetId, proxyHashBefore)), false);
  const cachedProxyAbsolute = sidecar.proxyPath;
  assert.equal(path.dirname(cachedProxyAbsolute), path.join(mediaRoot, 'proxy'));
  assert.equal(await computeFileSha256(proxyPath), proxyHashBefore);
  assert.deepEqual(snapshotDirectory(mediaRoot).filter(row => !row.relative.startsWith(`proxy${path.sep}`)), mediaRootBefore);

  const proxyStat = fs.statSync(cachedProxyAbsolute);
  const proxyRange = await previewRoutes.GET(previewRequest(proxyAssetId, { range: 'bytes=0-99' }), {
    params: Promise.resolve({ assetId: proxyAssetId }),
  });
  assert.equal(proxyRange.status, 206, '代理预览也必须支持 Range');
  assert.equal(proxyRange.headers.get('x-preview-source'), 'proxy');
  assert.equal(proxyRange.headers.get('content-range'), `bytes 0-99/${proxyStat.size}`);
  assert.equal((await proxyRange.arrayBuffer()).byteLength, 100);

  // 单路去重：删除代理后并发两次，只允许一次编码。
  fs.rmSync(cachedProxyAbsolute, { force: true });
  const proxyProbe = await probeVideoMedia(proxyPath);
  assert.equal(isBrowserPlayableMedia(proxyProbe, proxyPath), false, '.mov 容器必须触发受控代理');
  const proxyRequest = {
    assetId: proxyAssetId,
    fingerprint: `sha256:${await computeFileSha256(proxyPath)}`,
    sourceFilePath: proxyPath,
    fileIdentity: (await resolveVerifiedProjectAssetMedia(getDb(), project.id, proxyAssetId, { fast: true })).fileIdentity,
    probe: proxyProbe,
  };
  let encodeCalls = 0;
  const countedEncode = async (args: string[], opts: { signal?: AbortSignal; timeoutMs: number }) => {
    encodeCalls += 1;
    await runFfmpeg(args, opts);
  };
  const [proxyA, proxyB] = await Promise.all([
    ensureAssetPreviewProxy(proxyRequest, { encode: countedEncode }),
    ensureAssetPreviewProxy(proxyRequest, { encode: countedEncode }),
  ]);
  assert.equal(encodeCalls, 1, '同一代理 key 的并发请求只能编码一次');
  assert.equal(proxyA.status, 'ready');
  assert.equal(proxyB.status, 'ready');
  assert.equal(getPreviewProxyStatus(proxyAssetId, proxyRequest.fingerprint, true), 'ready');
  const legacyRange = await previewRoutes.GET(previewRequest(proxyAssetId, { range: 'bytes=0-99' }), {
    params: Promise.resolve({ assetId: proxyAssetId }),
  });
  assert.equal(legacyRange.status, 206, 'an existing legacy preview remains playable when the sidecar is missing');
  assert.equal(legacyRange.headers.get('x-preview-source'), 'proxy');
  assert.deepEqual(Buffer.from(await legacyRange.arrayBuffer()),
    fs.readFileSync(previewProxyAbsolutePath(proxyAssetId, proxyRequest.fingerprint)).subarray(0, 100));

  // 代理失败可区分：空间不足时不产生文件、不把健康原片标成离线。
  fs.rmSync(previewProxyAbsolutePath(proxyAssetId, proxyRequest.fingerprint), { force: true });
  const failedProxy = await ensureAssetPreviewProxy(proxyRequest, {
    freeBytes: async () => 0,
    encode: countedEncode,
  });
  assert.equal(failedProxy.status, 'failed');
  assert.match(failedProxy.message ?? '', /空间不足/);
  assert.equal(getPreviewProxyStatus(proxyAssetId, proxyRequest.fingerprint, true), 'failed');
  assert.equal(fs.existsSync(previewProxyAbsolutePath(proxyAssetId, proxyRequest.fingerprint)), false);
  assert.equal(sourceOf(proxyAssetId)!.health, 'healthy', '代理失败不能把健康原片标成离线');
  assert.equal(await computeFileSha256(proxyPath), proxyHashBefore);

  for (const [code, reason] of [['ENOSPC', /目标磁盘空间不足/], ['EACCES', /目标目录只读或没有写入权限/]] as const) {
    const result = await ensureAssetPreviewProxy(proxyRequest, {
      freeBytes: async () => { throw Object.assign(new Error(`${code}: cache volume unavailable`), { code }); },
      encode: async () => assert.fail('cache preflight failure must stop encoding'),
    });
    assert.equal(result.status, 'failed');
    assert.match(result.message ?? '', reason);
  }
  const offline = await ensureAssetPreviewProxy({ ...proxyRequest, sourceFilePath: path.join(mediaRoot, 'missing.mov') }, {
    encode: async () => assert.fail('an offline source must stop encoding'),
  });
  assert.equal(offline.status, 'failed');
  assert.match(offline.message ?? '', /原片不可读或已离线/);

  // The bytes probed must belong to the same file that will be published.
  let inspectedPart = '';
  const replaced = await ensureAssetPreviewProxy(proxyRequest, {
    freeBytes: async () => Number.MAX_SAFE_INTEGER,
    encode: async (args) => { fs.writeFileSync(args.at(-1)!, 'original part'); },
    probe: async (filePath) => {
      inspectedPart = filePath;
      fs.appendFileSync(filePath, ' changed during probe');
      return proxyProbe;
    },
  });
  assert.equal(replaced.status, 'failed');
  assert.match(replaced.message ?? '', /预览代理产物在校验期间发生变化/);
  assert.ok(inspectedPart.endsWith('.part.mp4'));
  assert.equal(fs.existsSync(inspectedPart), false);
  assert.equal(fs.existsSync(previewProxyAbsolutePath(proxyAssetId, proxyRequest.fingerprint)), false);

  // 取消可区分：已中止的请求不启动编码、不留下代理文件。
  fs.rmSync(previewProxyAbsolutePath(proxyAssetId, proxyRequest.fingerprint), { force: true });
  const abortController = new AbortController();
  abortController.abort();
  let cancelledEncodeCalls = 0;
  const cancelledProxy = await ensureAssetPreviewProxy(proxyRequest, {
    signal: abortController.signal,
    encode: async () => { cancelledEncodeCalls += 1; },
  });
  assert.equal(cancelledProxy.status, 'failed');
  assert.match(cancelledProxy.message ?? '', /取消/);
  assert.equal(cancelledEncodeCalls, 0, '已取消的请求不能启动编码');
  assert.equal(fs.existsSync(previewProxyAbsolutePath(proxyAssetId, proxyRequest.fingerprint)), false);

  // ---------------------------------------------------------------------------
  // 4. 正式来源仍只读原片：代理不在来源表，候选核验仍返回 linked 原片。
  // ---------------------------------------------------------------------------
  const { verifyFormulaCandidate } = await import('../lib/live-mixcut/formula/candidate-media.ts');
  const { getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const allSources = listAssetSources(getDb(), proxyAssetId);
  assert.equal(allSources.every(source => source.locationJson.kind === 'linked'), true, '代理不能进入来源表');
  assert.equal(allSources.some(source => JSON.stringify(source.locationJson).includes('cache/previews')), false);
  const frozenSources = allSources.map(source => ({ id: source.id, location: source.locationJson }));
  const candidate = await verifyFormulaCandidate(
    getDb(),
    project.id,
    proxyAssetId,
    `sha256:${await computeFileSha256(proxyPath)}`,
    frozenSources,
    new AbortController().signal,
  );
  assert.ok(candidate, '正式候选必须能从健康 linked 原片完成核验');
  assert.equal(candidate!.location.kind, 'linked');
  assert.equal(candidate!.sourceId, proxySource.id);
  const proxyBinding = getFormulaMaterialIndex(getDb(), project.id, project.batchId).bindings
    .find(binding => binding.assetId === proxyAssetId);
  assert.equal(proxyBinding?.available, true);
  assert.equal(allSources.length, 1, '生成代理不能新增素材来源');

  // ---------------------------------------------------------------------------
  // 4b. 分析/原声核验快速路径：身份一致时不整文件哈希；缺失/变化/非健康回退严格核验。
  // ---------------------------------------------------------------------------
  const analysisPath = await video(path.join(mediaRoot, 'analysis-fast.mp4'), 'olive');
  const analysisAssetId = await registerLinkedSource(getDb(), project.id, {
    filePath: analysisPath, displayName: 'analysis-fast.mp4',
  });
  bindAsset(analysisAssetId, 'analysis-fast.mp4');
  const analysisSource = sourceOf(analysisAssetId)!;
  const analysisFingerprint = `sha256:${await computeFileSha256(analysisPath)}`;
  const analysisSources = listAssetSources(getDb(), analysisAssetId)
    .map(source => ({ id: source.id, location: source.locationJson }));
  let analysisHashCalls = 0;
  const countedAnalysisHash = async (filePath: string): Promise<string> => {
    analysisHashCalls += 1;
    return computeFileSha256(filePath);
  };

  analysisHashCalls = 0;
  const fastCandidate = await verifyFormulaCandidate(getDb(), project.id, analysisAssetId,
    analysisFingerprint, analysisSources, new AbortController().signal,
    { fast: true, hashFile: countedAnalysisHash });
  assert.ok(fastCandidate, '身份一致时分析核验仍必须成功');
  assert.equal(analysisHashCalls, 0, '身份一致的分析/原声核验不能整文件哈希');
  assert.ok(fastCandidate!.media.durationUs > 0, '快速路径仍必须做媒体探测');

  analysisHashCalls = 0;
  const strictCandidate = await verifyFormulaCandidate(getDb(), project.id, analysisAssetId,
    analysisFingerprint, analysisSources, new AbortController().signal,
    { hashFile: countedAnalysisHash });
  assert.ok(strictCandidate, '严格核验必须成功');
  assert.ok(analysisHashCalls >= 2, `strict 路径必须保留完整 Hash，实际 ${analysisHashCalls}`);

  // 身份缺失：退回严格核验，并重新持久化身份供下一次快速路径使用。
  getDb().prepare('UPDATE live_mixcut_asset_sources SET lastVerifiedIdentityJson = NULL WHERE id = ?').run(analysisSource.id);
  analysisHashCalls = 0;
  const refilled = await verifyFormulaCandidate(getDb(), project.id, analysisAssetId,
    analysisFingerprint, analysisSources, new AbortController().signal,
    { fast: true, hashFile: countedAnalysisHash });
  assert.ok(refilled, '身份缺失时必须回退严格核验并成功');
  assert.ok(analysisHashCalls >= 2, `身份缺失时必须重新完整读取，实际 ${analysisHashCalls}`);
  assert.ok(sourceOf(analysisAssetId)!.lastVerifiedIdentityJson, '严格核验后必须刷新可复用身份');
  analysisHashCalls = 0;
  await verifyFormulaCandidate(getDb(), project.id, analysisAssetId,
    analysisFingerprint, analysisSources, new AbortController().signal,
    { fast: true, hashFile: countedAnalysisHash });
  assert.equal(analysisHashCalls, 0, '身份刷新后的下一次分析核验回到快速路径');

  // 身份变化：退回严格核验。
  fs.utimesSync(analysisPath, new Date(), new Date(Date.now() + 5_000));
  analysisHashCalls = 0;
  const touchedCandidate = await verifyFormulaCandidate(getDb(), project.id, analysisAssetId,
    analysisFingerprint, analysisSources, new AbortController().signal,
    { fast: true, hashFile: countedAnalysisHash });
  assert.ok(touchedCandidate, '身份变化但内容未变时必须完成严格核验');
  assert.ok(analysisHashCalls >= 2, `身份不一致时必须重新完整读取，实际 ${analysisHashCalls}`);

  // 来源非 healthy：即使身份一致也不能走快速路径。
  getDb().prepare(`UPDATE live_mixcut_asset_sources SET health = 'offline' WHERE id = ?`).run(analysisSource.id);
  analysisHashCalls = 0;
  const unhealthyCandidate = await verifyFormulaCandidate(getDb(), project.id, analysisAssetId,
    analysisFingerprint, analysisSources, new AbortController().signal,
    { fast: true, hashFile: countedAnalysisHash });
  assert.ok(unhealthyCandidate, '来源非 healthy 时严格核验仍可确认文件内容');
  assert.ok(analysisHashCalls >= 2, `来源非 healthy 时必须重新完整读取，实际 ${analysisHashCalls}`);
  getDb().prepare(`UPDATE live_mixcut_asset_sources SET health = 'healthy' WHERE id = ?`).run(analysisSource.id);

  // 代理就绪但原片离线：正式候选必须失败，不能借代理冒充可生成来源。
  const recoveredProxy = await ensureAssetPreviewProxy(proxyRequest);
  assert.equal(recoveredProxy.status, 'ready', '失败后重新生成代理应可恢复');
  const proxiedAway = path.join(mediaRoot, 'needs-proxy-away.mov');
  fs.renameSync(proxyPath, proxiedAway);
  await verifyAssetSources(getDb(), proxyAssetId);
  assert.equal(sourceOf(proxyAssetId)!.health, 'offline');
  const offlineCandidate = await verifyFormulaCandidate(
    getDb(),
    project.id,
    proxyAssetId,
    `sha256:${proxyHashBefore}`,
    frozenSources,
    new AbortController().signal,
  );
  assert.equal(offlineCandidate, null, '原片离线时正式候选不能被代理替代');
  assert.ok(fs.existsSync(recoveredProxy.absolutePath!), '此时代理缓存仍在，但不能进入正式来源');
  const offlineProxyPreview = await previewRoutes.GET(previewRequest(proxyAssetId), {
    params: Promise.resolve({ assetId: proxyAssetId }),
  });
  assert.notEqual(offlineProxyPreview.status, 200, '只有旧缓存时不能冒充就绪的新代理');
  fs.renameSync(proxiedAway, proxyPath);
  await verifyAssetSources(getDb(), proxyAssetId);
  assert.equal(sourceOf(proxyAssetId)!.health, 'healthy', '原片回到同一路径后恢复健康');

  // ---------------------------------------------------------------------------
  // 5. 离线与重新定位：同内容恢复，不同内容拒绝，重启后仍可回读。
  // ---------------------------------------------------------------------------
  const relocatePath = await video(path.join(mediaRoot, 'relocate.mp4'), 'orange');
  const relocateAssetId = await registerLinkedSource(getDb(), project.id, { filePath: relocatePath, displayName: 'relocate.mp4' });
  bindAsset(relocateAssetId, 'relocate.mp4');
  const relocateSource = sourceOf(relocateAssetId)!;

  const deniedRelocate = await callRelocate({
    projectId: project.id, assetId: relocateAssetId, sourceId: relocateSource.id, filePath: relocatePath,
  }, { secret: null });
  assert.equal(deniedRelocate.status, 403, '没有桌面密钥不能重新定位');
  const forgedRelocate = await callRelocate({
    projectId: project.id, assetId: relocateAssetId, sourceId: relocateSource.id, filePath: relocatePath,
  }, { secret: 'x'.repeat(secret.length) });
  assert.equal(forgedRelocate.status, 403, '伪造桌面密钥不能重新定位');
  const browserRelocate = await callRelocate({
    projectId: project.id, assetId: relocateAssetId, sourceId: relocateSource.id, filePath: relocatePath,
  }, { desktop: null });
  assert.equal(browserRelocate.status, 403, '非桌面模式不能重新定位');

  const relocatedPath = path.join(mediaRoot, 'relocate-new-location.mp4');
  fs.renameSync(relocatePath, relocatedPath);
  await verifyAssetSources(getDb(), relocateAssetId);
  assert.equal(sourceOf(relocateAssetId)!.health, 'offline', '原片移动后必须明确离线');
  await assert.rejects(
    resolveVerifiedProjectAssetMedia(getDb(), project.id, relocateAssetId, { fast: true }),
    /离线|不可读/,
  );
  let relocateView = readFormulaMaterialView(getDb(), project.id, project.batchId);
  const offlineItemBefore = relocateView.items.find(item => item.assetId === relocateAssetId)!;
  assert.equal(offlineItemBefore.available, false);
  const offlineSourceView = offlineItemBefore.sources.find(source => source.sourceId === relocateSource.id);
  assert.ok(offlineSourceView, '资料视图必须能定位到具体来源');
  assert.equal(offlineSourceView.health, 'offline');
  assert.equal(offlineSourceView.sourceKind, 'linked');

  const relocated = await callRelocate({
    projectId: project.id, assetId: relocateAssetId, sourceId: relocateSource.id, filePath: relocatedPath,
  });
  assert.equal(relocated.status, 200, `同内容重新定位失败：${relocated.status}`);
  assert.deepEqual(await readJson(relocated), { relocated: true });
  const afterRelocate = sourceOf(relocateAssetId)!;
  assert.equal(afterRelocate.health, 'healthy');
  assert.equal(afterRelocate.locationJson.kind, 'linked');
  assert.equal(
    afterRelocate.locationJson.kind === 'linked' ? afterRelocate.locationJson.absolutePath : '',
    path.resolve(relocatedPath),
  );
  const relocatedIdentity = JSON.parse(afterRelocate.lastVerifiedIdentityJson!) as { dev: number; ino: number; size: number; mtimeMs: number };
  const relocatedStat = fs.lstatSync(relocatedPath);
  assert.deepEqual(relocatedIdentity, {
    dev: relocatedStat.dev, ino: relocatedStat.ino, size: relocatedStat.size, mtimeMs: relocatedStat.mtimeMs,
  }, '重新定位必须刷新 lastVerifiedIdentityJson');
  relocateView = readFormulaMaterialView(getDb(), project.id, project.batchId);
  assert.equal(relocateView.items.find(item => item.assetId === relocateAssetId)!.available, true);
  assert.equal(
    relocateView.items.find(item => item.assetId === relocateAssetId)!.sources[0].health,
    'healthy',
  );

  const differentContent = await video(path.join(mediaRoot, 'different-content.mp4'), 'lime');
  const rejected = await callRelocate({
    projectId: project.id, assetId: relocateAssetId, sourceId: relocateSource.id, filePath: differentContent,
  });
  assert.equal(rejected.status, 409, '不同内容必须拒绝重新定位');
  const rejectedBody = await readJson(rejected);
  assert.match(String(rejectedBody.message), /内容|不一致/);
  const rejectedSource = sourceOf(relocateAssetId)!;
  assert.equal(
    rejectedSource.locationJson.kind === 'linked' ? rejectedSource.locationJson.absolutePath : '',
    path.resolve(relocatedPath),
    '不同内容失败后不能替换已定位来源',
  );

  // 重启（重新打开 DB）后位置、健康和身份仍在。
  closeDb();
  const restartedSource = sourceOf(relocateAssetId)!;
  assert.equal(restartedSource.health, 'healthy');
  assert.equal(
    restartedSource.locationJson.kind === 'linked' ? restartedSource.locationJson.absolutePath : '',
    path.resolve(relocatedPath),
  );
  assert.ok(restartedSource.lastVerifiedIdentityJson);

  // 存在健康同内容来源时按既有规则继续可用：原路径丢失但备份仍在。
  const redundantOriginal = await video(path.join(mediaRoot, 'redundant.mp4'), 'purple');
  const redundantAssetId = await registerLinkedSource(getDb(), project.id, { filePath: redundantOriginal, displayName: 'redundant.mp4' });
  bindAsset(redundantAssetId, 'redundant.mp4');
  const redundantBackup = path.join(mediaRoot, 'redundant-backup.mp4');
  fs.copyFileSync(redundantOriginal, redundantBackup);
  await registerLinkedSource(getDb(), project.id, { filePath: redundantBackup, displayName: 'redundant-backup.mp4' });
  fs.renameSync(redundantOriginal, path.join(mediaRoot, 'redundant-gone.mp4'));
  await verifyAssetSources(getDb(), redundantAssetId);
  const redundantView = readFormulaMaterialView(getDb(), project.id, project.batchId);
  const redundantItem = redundantView.items.find(item => item.assetId === redundantAssetId)!;
  assert.equal(redundantItem.available, true, '存在健康同内容来源时素材必须继续可用');
  assert.equal(redundantItem.sources[0].health, 'healthy', '资料视图应选择健康同内容来源');
  assert.notEqual(redundantItem.sources[0].sourceId, null);

  // 单来源离线（且没有备份）时预览明确失败，不生成代理、不冒充可用。
  const orphanPath = await video(path.join(mediaRoot, 'orphan.mp4'), 'pink');
  const orphanAssetId = await registerLinkedSource(getDb(), project.id, { filePath: orphanPath, displayName: 'orphan.mp4' });
  bindAsset(orphanAssetId, 'orphan.mp4');
  fs.renameSync(orphanPath, path.join(mediaRoot, 'orphan-gone.mp4'));
  await verifyAssetSources(getDb(), orphanAssetId);
  const orphanView = readFormulaMaterialView(getDb(), project.id, project.batchId);
  assert.equal(orphanView.items.find(item => item.assetId === orphanAssetId)!.sources[0].health, 'offline');
  const orphanPreview = await previewRoutes.GET(previewRequest(orphanAssetId), {
    params: Promise.resolve({ assetId: orphanAssetId }),
  });
  assert.notEqual(orphanPreview.status, 200, '离线原片不能返回成功预览');
  assert.equal(sourceOf(orphanAssetId)!.health, 'offline');

  // 资料视图路由自己刷新来源健康：不先手动 verify，浏览时也能看到离线提示。
  const autoRefreshPath = await video(path.join(mediaRoot, 'auto-refresh.mp4'), 'teal');
  const autoRefreshAssetId = await registerLinkedSource(getDb(), project.id, {
    filePath: autoRefreshPath, displayName: 'auto-refresh.mp4',
  });
  bindAsset(autoRefreshAssetId, 'auto-refresh.mp4');
  fs.renameSync(autoRefreshPath, path.join(mediaRoot, 'auto-refresh-gone.mp4'));
  const viewResponse = await materialViewRoutes.GET(new NextRequest(
    `http://localhost/api/live-mixcut/batches/${project.batchId}/formula/material-view?projectId=${encodeURIComponent(project.id)}`,
  ), { params: Promise.resolve({ id: project.batchId }) });
  assert.equal(viewResponse.status, 200);
  const routeView = await readJson(viewResponse);
  const autoRefreshItem = (routeView.items as Json[]).find(item => item.assetId === autoRefreshAssetId)!;
  assert.ok(autoRefreshItem, '资料视图必须包含新素材');
  assert.equal((autoRefreshItem.sources as Json[])[0].health, 'offline', '浏览时必须自动刷新离线状态');
  assert.equal(autoRefreshItem.available, false);

  // ---------------------------------------------------------------------------
  // 6. 租约与清理：租约内保留，释放/过期/超限可清理，不影响原片和正式候选。
  // ---------------------------------------------------------------------------
  const readyProxyPath = previewProxyAbsolutePath(proxyAssetId, proxyRequest.fingerprint);
  assert.ok(fs.existsSync(readyProxyPath), '前置：正式候选测试后代理应仍就绪');

  const lease = acquirePreviewProxyLease(readyProxyPath, {
    assetId: proxyAssetId,
    fingerprint: proxyRequest.fingerprint,
  });
  assert.ok(fs.existsSync(previewProxyLeasePath(readyProxyPath)), '生成/使用期间必须留下可观察租约');
  const leasedCleanup = await cleanupAssetPreviewProxyCache({
    maxAgeMs: 0, maxBytes: 0, orphanPartAgeMs: 0,
  });
  assert.equal(fs.existsSync(readyProxyPath), true, '租约内的代理不能被清理');
  assert.ok(leasedCleanup.preservedLeased >= 1);
  lease.release();
  assert.equal(fs.existsSync(previewProxyLeasePath(readyProxyPath)), false, '释放后租约文件必须删除');
  const releasedCleanup = await cleanupAssetPreviewProxyCache({
    maxAgeMs: 0, maxBytes: Number.MAX_SAFE_INTEGER, orphanPartAgeMs: 0,
  });
  assert.equal(fs.existsSync(readyProxyPath), false, '释放租约后可清理');
  assert.ok(releasedCleanup.deletedProxies >= 1);

  // 过期租约与孤立 `.part`。
  fs.mkdirSync(previewCacheRoot, { recursive: true });
  const expiredProxy = path.join(previewCacheRoot, `expired-${PREVIEW_PROXY_PROFILE_VERSION}.mp4`);
  fs.writeFileSync(expiredProxy, Buffer.alloc(64, 1));
  const oldTime = new Date(Date.now() - 60_000).toISOString();
  fs.writeFileSync(previewProxyLeasePath(expiredProxy), JSON.stringify({
    assetId: 'expired',
    fingerprint: 'expired',
    profileVersion: PREVIEW_PROXY_PROFILE_VERSION,
    pid: 1,
    token: 'old-token',
    startedAt: oldTime,
    renewedAt: oldTime,
  }));
  const oldPart = path.join(previewCacheRoot, 'old.00000000-0000-4000-8000-000000000000.part.mp4');
  fs.writeFileSync(oldPart, Buffer.alloc(32, 2));
  const oldPartDate = new Date(Date.now() - 120_000);
  fs.utimesSync(oldPart, oldPartDate, oldPartDate);
  const freshPart = path.join(previewCacheRoot, 'fresh.00000000-0000-4000-8000-000000000001.part.mp4');
  fs.writeFileSync(freshPart, Buffer.alloc(32, 3));
  const expiryCleanup = await cleanupAssetPreviewProxyCache({
    maxAgeMs: 0, maxBytes: Number.MAX_SAFE_INTEGER, leaseTtlMs: 1_000, orphanPartAgeMs: 60_000,
  });
  assert.equal(fs.existsSync(previewProxyLeasePath(expiredProxy)), false, '过期租约必须清理');
  assert.equal(fs.existsSync(expiredProxy), false, '过期租约不再保护代理');
  assert.equal(fs.existsSync(oldPart), false, '超龄孤立 .part 必须清理');
  assert.equal(fs.existsSync(freshPart), true, '新 .part 不能被误删');
  assert.ok(expiryCleanup.deletedLeaseFiles >= 1);
  assert.ok(expiryCleanup.deletedPartFiles >= 1);
  fs.rmSync(freshPart, { force: true });

  // 超限清理：从最旧的无租约代理开始删。
  const limitFiles = [0, 1, 2].map(index => path.join(
    previewCacheRoot,
    `limit-${index}-${PREVIEW_PROXY_PROFILE_VERSION}.mp4`,
  ));
  for (const [index, file] of limitFiles.entries()) {
    fs.writeFileSync(file, Buffer.alloc(2_048, index + 1));
    const stamp = new Date(Date.now() - (3 - index) * 60_000);
    fs.utimesSync(file, stamp, stamp);
  }
  const overLimitCleanup = await cleanupAssetPreviewProxyCache({
    maxAgeMs: Number.MAX_SAFE_INTEGER, maxBytes: 4_096, orphanPartAgeMs: 0,
  });
  const remainingProxyBytes = snapshotDirectory(previewCacheRoot)
    .filter(row => row.relative.endsWith('.mp4') && !row.relative.endsWith('.part.mp4'))
    .reduce((total, row) => total + row.size, 0);
  assert.ok(remainingProxyBytes <= 4_096, `清理后缓存 ${remainingProxyBytes} 必须回到上限内`);
  assert.equal(fs.existsSync(limitFiles[0]), false, '最旧代理先被清理');
  assert.equal(fs.existsSync(limitFiles[2]), true, '较新的代理保留');
  assert.ok(overLimitCleanup.deletedProxies >= 1);

  // 正在生成：租约保护 `.part`，清理不打断；完成后租约释放。
  let releaseEncode!: () => void;
  const encodeGate = new Promise<void>(resolve => { releaseEncode = resolve; });
  let encodeStartedResolve!: () => void;
  const encodeStarted = new Promise<void>(resolve => { encodeStartedResolve = resolve; });
  const cancelledWaiter = new AbortController();
  const gatedGeneration = ensureAssetPreviewProxy(proxyRequest, {
    signal: cancelledWaiter.signal,
    encode: async (args, opts) => {
      // 模拟 FFmpeg 已创建临时文件但尚未完成编码，便于观察租约保护 `.part`。
      fs.writeFileSync(args[args.length - 1], Buffer.from('partial-preview'));
      encodeStartedResolve();
      await encodeGate;
      await runFfmpeg(args, opts);
    },
  });
  await encodeStarted;
  await waitFor(() => fs.existsSync(previewProxyLeasePath(readyProxyPath)), '生成租约未出现');
  const partsDuringGeneration = snapshotDirectory(previewCacheRoot)
    .filter(row => row.relative.endsWith('.part.mp4'));
  assert.ok(partsDuringGeneration.length > 0, '生成期间必须存在 .part 临时文件');
  const duringCleanup = await cleanupAssetPreviewProxyCache({
    maxAgeMs: 0, maxBytes: 0, orphanPartAgeMs: 0,
  });
  assert.equal(fs.existsSync(previewProxyLeasePath(readyProxyPath)), true, '生成中的租约不能被清理');
  assert.equal(
    snapshotDirectory(previewCacheRoot).filter(row => row.relative.endsWith('.part.mp4')).length,
    partsDuringGeneration.length,
    '租约内 .part 不能被清理',
  );
  assert.ok(duringCleanup.preservedLeased >= 1);
  const otherWaiter = ensureAssetPreviewProxy(proxyRequest);
  let cancelledResult: Awaited<typeof gatedGeneration> | undefined;
  void gatedGeneration.then(result => { cancelledResult = result; });
  cancelledWaiter.abort();
  try {
    await waitFor(() => cancelledResult !== undefined, '取消的请求不应等待其他请求的转码', 500);
    assert.match(cancelledResult?.message ?? '', /取消/);
    assert.equal(fs.existsSync(previewProxyLeasePath(readyProxyPath)), true, '其他请求仍持有生成租约');
  } finally {
    releaseEncode();
    await otherWaiter;
  }
  const generated = await otherWaiter;
  assert.equal(generated.status, 'ready', `受租约保护的生成失败：${generated.message ?? ''}`);
  assert.equal(fs.existsSync(previewProxyLeasePath(readyProxyPath)), false, '生成完成必须释放租约');

  // 清理没有碰原片、正式来源和正式候选。
  assert.equal(await computeFileSha256(proxyPath), proxyHashBefore, '清理不能修改原片');
  const sourcesAfterCleanup = listAssetSources(getDb(), proxyAssetId);
  assert.equal(sourcesAfterCleanup.length, 1);
  assert.equal(sourcesAfterCleanup[0].locationJson.kind, 'linked');
  const candidateAfterCleanup = await verifyFormulaCandidate(
    getDb(),
    project.id,
    proxyAssetId,
    `sha256:${proxyHashBefore}`,
    sourcesAfterCleanup.map(source => ({ id: source.id, location: source.locationJson })),
    new AbortController().signal,
  );
  assert.ok(candidateAfterCleanup, '清理后正式候选仍必须读取原片');
  assert.equal(candidateAfterCleanup!.location.kind, 'linked');

  // The legacy HTTP route and batch generator preserve their own portrait profiles and cache locations.
  const legacyPreview = await import('../app/api/live-mixcut/preview/[assetId]/route.ts');
  const portrait = path.join(mediaRoot, 'portrait.mov');
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=24:duration=0.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-y', portrait]);
  const portraitHash = await computeFileSha256(portrait);
  const portraitMtime = fs.statSync(portrait).mtimeMs;
  const portraitId = await registerLinkedSource(getDb(), project.id, { filePath: portrait, displayName: 'portrait.mov' });
  const legacyRequest = (signal?: AbortSignal) => new NextRequest(
    `http://localhost/api/live-mixcut/preview/${portraitId}?projectId=${project.id}`, { signal },
  );
  const legacyParams = { params: Promise.resolve({ assetId: portraitId }) };
  const beforeLegacy = new Set(snapshotDirectory(previewCacheRoot).map(row => row.relative));
  const diagnostics: unknown[] = [];
  const info = console.info;
  const previousEncoder = process.env.CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER;
  try {
    console.info = (message: unknown, ...args: unknown[]) => {
      if (message === '[preview-proxy]') diagnostics.push(args[0]);
      else info(message, ...args);
    };
    delete process.env.CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER;
    const cancelledLegacy = await legacyPreview.GET(legacyRequest(AbortSignal.abort()), legacyParams);
    await cancelledLegacy.body?.cancel();
    assert.equal(cancelledLegacy.headers.get('x-preview-transcoded'), null, '中止的旧预览请求不启动受控转码');
    assert.equal(diagnostics.length, 0);

    const legacy = await legacyPreview.GET(legacyRequest(), legacyParams);
    assert.equal(legacy.status, 200);
    assert.equal(legacy.headers.get('x-preview-transcoded'), 'h264');
    const legacyBytes = Buffer.from(await legacy.arrayBuffer());
    const newCacheFiles = snapshotDirectory(previewCacheRoot).filter(row => !beforeLegacy.has(row.relative));
    assert.equal(newCacheFiles.length, 1, '受控缓存只发布成品');
    assert.match(newCacheFiles[0].relative, /-asset-preview-h264-720p-v1\.mp4$/);
    const legacyFile = path.join(previewCacheRoot, newCacheFiles[0].relative);
    const legacyMedia = await probeVideoMedia(legacyFile);
    assert.deepEqual([legacyMedia.width, legacyMedia.height], [406, 720]);
    assert.ok(legacyBytes.includes('crf=19.0'), '旧预览保留 CRF 19');
    assert.equal(diagnostics.length, 1, '旧预览使用共享执行器的诊断日志');
    assert.match(JSON.stringify(diagnostics[0]), /"encoder":"libx264"/);

    process.env.CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER = 'cpu';
    const batchProxy = upsertPreviewProxyRow(getDb(), { projectId: project.id, assetId: portraitId,
      source: sourceOf(portraitId)!, contentFingerprint: `sha256:${portraitHash}`, fingerprint: portraitHash });
    const batchReady = await prepareAssetPreviewProxy(getDb(), project.id, portraitId);
    assert.ok(batchReady.ok, batchReady.reason);
    assert.equal(path.dirname(batchProxy.proxyPath), path.join(mediaRoot, 'proxy'));
    const batchMedia = await probeVideoMedia(batchProxy.proxyPath);
    assert.deepEqual([batchMedia.width, batchMedia.height], [720, 1280]);
    assert.ok(fs.readFileSync(batchProxy.proxyPath).includes('crf=23.0'), '批次预览保留 CRF 23');

    const legacyMtime = fs.statSync(legacyFile).mtimeMs;
    const batchMtime = fs.statSync(batchProxy.proxyPath).mtimeMs;
    diagnostics.length = 0;
    const legacyRepeat = await legacyPreview.GET(legacyRequest(), legacyParams);
    assert.deepEqual(Buffer.from(await legacyRepeat.arrayBuffer()), legacyBytes);
    assert.ok((await prepareAssetPreviewProxy(getDb(), project.id, portraitId)).ok);
    assert.equal(diagnostics.length, 0, '两个入口各自复用已就绪的 CPU 代理');
    assert.equal(fs.statSync(legacyFile).mtimeMs, legacyMtime);
    assert.equal(fs.statSync(batchProxy.proxyPath).mtimeMs, batchMtime);
    assert.equal(await computeFileSha256(portrait), portraitHash);
    assert.equal(fs.statSync(portrait).mtimeMs, portraitMtime);
  } finally {
    console.info = info;
    if (previousEncoder === undefined) delete process.env.CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER;
    else process.env.CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER = previousEncoder;
  }

  // Pace real FFmpeg so each interruption occurs after a temporary output is opened.
  const interruptedRequest = { ...proxyRequest, assetId: 'controlled-cache-interruption' };
  const interruptedFile = previewProxyAbsolutePath(interruptedRequest.assetId, interruptedRequest.fingerprint);
  const encodeSlowly: NonNullable<import('../lib/live-mixcut/asset-preview-proxy.ts').PreviewProxyOptions['encode']> = (args, options) => {
    const input = args.indexOf('-i');
    return runFfmpeg([...args.slice(0, input), '-stream_loop', '-1', '-re', ...args.slice(input)], options);
  };
  const interruptedArtifacts = () => fs.existsSync(path.dirname(interruptedFile))
    ? fs.readdirSync(path.dirname(interruptedFile))
    : [];
  const waitForPartialOutput = () => waitFor(() =>
    fs.existsSync(previewProxyLeasePath(interruptedFile)) && interruptedArtifacts().some(name => name.endsWith('.part.mp4')),
  '真实 FFmpeg 转码没有打开半成品');
  const { gracefulShutdown } = await import('../lib/shutdown.ts');
  const { waitForFfmpegIdle } = await import('../lib/ffmpeg.ts');
  diagnostics.length = 0;
  try {
    console.info = (message: unknown, ...args: unknown[]) => {
      if (message === '[preview-proxy]') diagnostics.push(args[0]);
      else info(message, ...args);
    };
    process.env.CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER = 'cpu';
    const controller = new AbortController();
    const aborting = ensureAssetPreviewProxy(interruptedRequest, { encode: encodeSlowly, signal: controller.signal });
    await waitForPartialOutput();
    controller.abort();
    assert.match((await aborting).message ?? '', /取消/);
    assert.deepEqual(interruptedArtifacts(), [], '最后一个请求中止后释放租约和半成品');
    assert.equal(await waitForFfmpegIdle(0), 0);

    const timingOut = ensureAssetPreviewProxy(interruptedRequest, { encode: encodeSlowly, timeoutMs: 2_000 });
    await waitForPartialOutput();
    assert.match((await timingOut).message ?? '', /转码超时/);
    assert.deepEqual(interruptedArtifacts(), [], '超时后释放租约和半成品');
    assert.equal(await waitForFfmpegIdle(0), 0);

    const shuttingDown = ensureAssetPreviewProxy(interruptedRequest, { encode: encodeSlowly });
    await waitForPartialOutput();
    assert.deepEqual(await gracefulShutdown({ timeoutMs: 5_000 }), { stopped: true, pendingTasks: 0 });
    assert.deepEqual(interruptedArtifacts(), [], '服务停止前已清理租约和半成品');
    assert.match((await shuttingDown).message ?? '', /取消/);
    assert.equal(await waitForFfmpegIdle(0), 0);

    assert.equal(diagnostics.length, 3);
    for (const diagnostic of diagnostics) {
      assert.match(JSON.stringify(diagnostic), /"requestedDecode":"CPU".*"encoder":"libx264","attempts":1/);
    }
  } finally {
    console.info = info;
    if (previousEncoder === undefined) delete process.env.CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER;
    else process.env.CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER = previousEncoder;
  }

  console.log('linked-preview-verification: 身份核验、双入口预览规格与复用、并发去重、取消/超时/关闭清理、正式来源排除、离线与重新定位通过');
} finally {
  closeDb();
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  if (previousDesktop === undefined) delete process.env.CREATIVE_STUDIO_DESKTOP;
  else process.env.CREATIVE_STUDIO_DESKTOP = previousDesktop;
  if (previousSecret === undefined) delete process.env.CREATIVE_STUDIO_DESKTOP_SECRET;
  else process.env.CREATIVE_STUDIO_DESKTOP_SECRET = previousSecret;
  fs.rmSync(mediaRoot, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
}
