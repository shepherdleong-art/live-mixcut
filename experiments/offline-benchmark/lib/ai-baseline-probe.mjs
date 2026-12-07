/**
 * 现行辅助 AI 边界基线探针（子进程）。
 *
 * **只读**复用生产代码 `lib/media-core/adapters/video-analysis.ts`：
 * 抽 4 fps 动作帧 → 视觉模型返回用途与首轮联合边界候选（`material-visual-boundary/1`）→
 * 需要时再对不明确的端点做局部密集复核。
 *
 * 生产代码里 provider 配置走 `@/lib/db`（SQLite）与无扩展名相对导入，
 * 裸 `node --import` 无法解析，因此由 `alias-hook.mjs` 补上解析。
 * 数据根由 `CREATIVE_STUDIO_DATA_ROOT` 指向隔离副本，**绝不写生产数据根**。
 *
 * 入参：<sampleId> <filePath> <cacheDir> <providerId> <model> <sourceName>
 */
import { applyProductionEnv } from './production-env.mjs';

// 生产应用启动时会注入 .env.local；独立进程必须自己注入一次，
// 否则「公司供应商受控媒体传输」（COS）会被判为未配置。只注入键名白名单，不打印任何值。
const injectedKeys = applyProductionEnv();
const { analyzeVideoWithVision, reviewVideoBoundaryWithVision } = await import('../../../lib/media-core/adapters/video-analysis.ts');

const [sampleId, filePath, cacheDir, providerId, model, sourceName] = process.argv.slice(2);
const timeboxMs = Number(process.env.OFFLINE_BENCHMARK_AI_TIMEBOX_MS ?? 240_000);

function emit(payload) {
  // 只记录「注入了哪些键名」，绝不含值。
  process.stdout.write(`${JSON.stringify({ ...payload, envKeysInjected: injectedKeys })}\n`);
}

if (!sampleId || !filePath || !cacheDir || !providerId) {
  emit({ ok: false, status: 'bad_arguments', reason: '需要 sampleId / filePath / cacheDir / providerId' });
  process.exit(2);
}

const controller = new AbortController();
const timer = setTimeout(() => controller.abort(new Error(`AI 边界基线超出时间盒 ${timeboxMs}ms`)), timeboxMs);
timer.unref?.();

const startedAt = Date.now();
try {
  const analysis = await analyzeVideoWithVision({
    filePath,
    videoJobId: `offline-benchmark-${sampleId}`,
    providerId,
    ...(model ? { model } : {}),
    cacheDir,
    sourceName,
    logicalCode: sampleId,
    combinedBoundary: true,
    signal: controller.signal,
  });
  const firstRoundMs = Date.now() - startedAt;

  // 首轮给出「不明确」的端点才做局部密集复核；明确的一端直接采用首轮结果（ADR-0009 2026-11-30）。
  const combined = analysis.combinedBoundary ?? null;
  let reviewed = null;
  let reviewError = null;
  const needsReview = combined && (combined.start?.certainty !== 'clear' || combined.end?.certainty !== 'clear');
  if (needsReview) {
    try {
      const { completeJson } = await import('../../../lib/script-providers/index.ts');
      reviewed = await reviewVideoBoundaryWithVision({
        filePath,
        cacheDir,
        durationUs: analysis.durationUs,
        boundary: combined.boundary ?? analysis.boundary,
        speech: null,
        frameStepUs: analysis.frameStepUs,
        startUs: analysis.videoStartUs,
        sourceName,
        logicalCode: sampleId,
        provider: { id: providerId, model: model ?? '' },
        complete: call => completeJson({
          providerId,
          ...(model ? { model } : {}),
          systemPrompt: call.systemPrompt,
          userPrompt: call.userPrompt,
          images: call.images,
          temperature: 0.2,
          signal: controller.signal,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      reviewError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
  }

  emit({
    ok: true,
    status: 'complete',
    sampleId,
    providerId,
    model: model ?? null,
    method: analysis.method,
    durationUs: analysis.durationUs,
    frameStepUs: analysis.frameStepUs,
    firstRoundMs,
    totalMs: Date.now() - startedAt,
    combinedBoundary: combined,
    firstRoundBoundary: analysis.boundary,
    reviewedBoundary: reviewed,
    reviewError,
    frameCount: analysis.frameCoverage?.frameCount ?? null,
    summary: analysis.summary ?? null,
    action: analysis.action?.description ?? null,
    qualityIssues: analysis.qualityIssues ?? [],
  });
} catch (error) {
  emit({
    ok: false,
    status: 'failed',
    sampleId,
    providerId,
    model: model ?? null,
    reason: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    wallMs: Date.now() - startedAt,
  });
} finally {
  clearTimeout(timer);
}
