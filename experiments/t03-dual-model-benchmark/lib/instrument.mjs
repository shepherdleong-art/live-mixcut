/**
 * 运输层观测 + 按样本归属计时。
 *
 * 做法：patch `globalThis.fetch` 记录每一次真实请求（模型 / COS / 其他），
 * 并用 `AsyncLocalStorage` 把请求归到「当前正在分析的样本」上——
 * 生产代码的并发是 4–12 路，只有异步上下文才能精确归属，按时间窗猜会串样本。
 *
 * 只记录：阶段、HTTP 状态、耗时、响应里的 model/finish_reason、错误码。
 * 绝不记录请求体、图片、密钥或签名 URL 的查询串。
 */

import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage();

export function createTransportLog() {
  const requests = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const store = als.getStore();
    const startedAt = Date.now();
    const entry = {
      sampleId: store?.sampleId ?? null,
      stage: store?.stage ?? null,
      kind: classify(url),
      url: redactUrl(url),
      startedAt,
      ms: null,
      httpStatus: null,
      responseModel: null,
      finishReason: null,
      errorCode: null,
      error: null,
    };
    requests.push(entry);
    try {
      const response = await original(input, init);
      entry.httpStatus = response.status;
      entry.ms = Date.now() - startedAt;
      const contentType = response.headers.get('content-type') ?? '';
      if (entry.kind === 'model' && contentType.includes('json')) {
        try {
          const text = await response.clone().text();
          const parsed = JSON.parse(text);
          entry.responseModel = parsed?.model ?? null;
          entry.finishReason = parsed?.choices?.[0]?.finish_reason ?? null;
          entry.usage = parsed?.usage ?? null;
          entry.errorCode = parsed?.error?.code ?? null;
          if (!response.ok) entry.error = String(parsed?.error?.message ?? '').slice(0, 400);
        } catch { /* 非 JSON 回包不影响观测 */ }
      } else if (!response.ok) {
        entry.error = `HTTP ${response.status}`;
      }
      return response;
    } catch (error) {
      entry.ms = Date.now() - startedAt;
      entry.errorCode = 'network_error';
      entry.error = String(error?.message ?? error).slice(0, 400);
      throw error;
    }
  };
  return {
    requests,
    restore() { globalThis.fetch = original; },
    modelRequests: () => requests.filter(entry => entry.kind === 'model'),
    countsByKind: () => requests.reduce((acc, entry) => {
      acc[entry.kind] = (acc[entry.kind] ?? 0) + 1;
      return acc;
    }, {}),
    bySample(sampleId) {
      return requests.filter(entry => entry.sampleId === sampleId);
    },
  };
}

function classify(url) {
  if (/\/chat\/completions|\/responses|\/embeddings/u.test(url)) return 'model';
  if (/myqcloud\.com|cos\.ap-|\.cos\./u.test(url)) return 'cos';
  if (/volc|openspeech|bytedance/u.test(url)) return 'asr';
  if (/127\.0\.0\.1:4011|127\.0\.0\.1:4001/u.test(url)) return 'litellm_other';
  return 'other';
}

/** 去掉查询串（预签名 URL 的签名、密钥都在查询串里）。 */
function redactUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return String(url).split('?')[0];
  }
}

/** 在「某个样本 + 某个阶段」的异步上下文里执行，让 fetch 观测能归属到它。 */
export function runInSample(sampleId, stage, fn) {
  return als.run({ sampleId, stage }, fn);
}

/**
 * 包住生产模型的 analyze/classify：用**入参自带的编号/文件名**归属到样本，
 * 再在这个异步上下文里发请求，于是 transport log 的每条请求都能落到具体样本。
 *
 * 生产 analyze 的入参里带 logicalCode 与 sourceName，两处都能唯一定位样本；
 * 不依赖时间窗猜测，也不改生产代码。
 *
 * @param {object} model 生产解析出来的 VideoContentModel
 * @param {{logicalCodeToSample: Map<string, string>, fileNameToSample: Map<string, string>}} mapping
 */
export function createAttributionModel(model, mapping) {
  const timings = new Map();
  const sampleOf = input => {
    const byCode = input?.logicalCode ? mapping.logicalCodeToSample.get(String(input.logicalCode)) : null;
    if (byCode) return byCode;
    const byName = input?.sourceName ? mapping.fileNameToSample.get(String(input.sourceName)) : null;
    return byName ?? null;
  };
  const timingOf = sampleId => {
    if (!timings.has(sampleId)) {
      timings.set(sampleId, { analyzeStart: null, analyzeEnd: null, classifyStart: null, classifyEnd: null, classifyCalls: 0 });
    }
    return timings.get(sampleId);
  };
  const wrapped = {
    ...model,
    analyze: async input => {
      const sampleId = sampleOf(input);
      const timing = sampleId ? timingOf(sampleId) : null;
      if (timing) timing.analyzeStart = Date.now();
      try {
        return await als.run({ sampleId, stage: 'vision' }, () => model.analyze(input));
      } finally {
        if (timing) timing.analyzeEnd = Date.now();
      }
    },
  };
  if (model.classify) {
    wrapped.classify = async input => {
      const sampleId = sampleOf(input);
      const timing = sampleId ? timingOf(sampleId) : null;
      if (timing) {
        if (timing.classifyStart === null) timing.classifyStart = Date.now();
        timing.classifyCalls += 1;
      }
      try {
        return await als.run({ sampleId, stage: 'classify' }, () => model.classify(input));
      } finally {
        if (timing) timing.classifyEnd = Date.now();
      }
    };
  }
  return { model: wrapped, timings };
}
