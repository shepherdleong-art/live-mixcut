// 工单 01：DeepSeek-V4-1-Flash-OpenAi 与 GPT-5-6-Luna-Standard 并存的公司视觉模型。
// 覆盖播种、可在「分析素材」里选中、动作分析图片容量、模型身份与用量账本计价，
// 以及 litellm 示例路由。真实网关验证不在本用例内。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';

register('./typescript-extension-loader.mjs', import.meta.url);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'script-provider-deepseek-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';

const { NextRequest } = await import('next/server.js');
const providerItem = await import('../app/api/providers/script/[id]/route.ts');
const { closeDb, getDb } = await import('../lib/db.ts');
const { companyGatewayBaseUrl, defaultScriptProviderConfigs } = await import('../lib/script-providers/config.ts');
const { listScriptProviderMeta } = await import('../lib/script-providers/store.ts');
const { listVideoContentModels, resolveVideoContentModel, VIDEO_ACTION_MAX_FRAMES } = await import('../lib/media-core/adapters/video-analysis.ts');
const { resolveLunaBoundaryStages } = await import('../lib/media-core/luna-boundary/service.ts');
const { createCoreUsageSnapshot, resolveCoreUsagePlan } = await import('../lib/usage-pricing.ts');
const { parseUsageSnapshot } = await import('../lib/usage-snapshot.ts');

const DEEPSEEK_MODEL = 'DeepSeek-V4-1-Flash-OpenAi';
const LUNA_MODEL = 'GPT-5-6-Luna-Standard';
const json = (body: unknown) => new NextRequest('http://localhost/api/providers/script/fixture', {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const put = (id: string, body: unknown) => providerItem.PUT(json(body), { params: Promise.resolve({ id }) });

try {
  // 1. 内置目录：新条目与 Luna 并存，字段按工单要求。
  const preset = defaultScriptProviderConfigs.find((config) => config.id === 'deepseek');
  assert.ok(preset, '内置目录必须包含 DeepSeek 条目');
  assert.equal(preset.defaultModel, DEEPSEEK_MODEL);
  assert.equal(preset.apiStyle, 'openai-compatible');
  assert.equal(preset.maxTokens, 16384);
  assert.ok(defaultScriptProviderConfigs.some((config) => config.id === 'gpt'), 'Luna 条目保持原样');

  // 1b. 本机网关端口必须与启动器实际监听的端口一致，否则两个公司视觉模型都指向空端口：
  //     Windows 启动器默认 4001（macOS 默认 4000），显式环境变量优先。
  const savedPort = process.env.CREATIVE_STUDIO_LITELLM_PORT;
  delete process.env.CREATIVE_STUDIO_LITELLM_PORT;
  try {
    assert.equal(companyGatewayBaseUrl('win32'), 'http://127.0.0.1:4001', 'Windows 回退到启动器默认的 4001');
    assert.equal(companyGatewayBaseUrl('darwin'), 'http://127.0.0.1:4000', 'macOS 回退到启动器默认的 4000');
    process.env.CREATIVE_STUDIO_LITELLM_PORT = '4101';
    assert.equal(companyGatewayBaseUrl('win32'), 'http://127.0.0.1:4101', '显式端口优先于平台默认值');
  } finally {
    if (savedPort === undefined) delete process.env.CREATIVE_STUDIO_LITELLM_PORT;
    else process.env.CREATIVE_STUDIO_LITELLM_PORT = savedPort;
  }

  // 2. 播种：老库/新库都补行，且公司运行方式与视觉能力不再写死 gpt。
  const db = getDb();
  type Row = {
    id: string; model: string; executionScope: string; supportsVision: number; maxTokens: number; baseUrl: string;
  };
  const rows = db.prepare(
    'SELECT id, model, executionScope, supportsVision, maxTokens, baseUrl FROM script_providers WHERE id IN (?, ?)',
  ).all('gpt', 'deepseek') as Row[];
  const deepseekRow = rows.find((row) => row.id === 'deepseek');
  const lunaRow = rows.find((row) => row.id === 'gpt');
  assert.ok(deepseekRow && lunaRow, '两个公司视觉模型都必须被播种');
  assert.equal(deepseekRow.model, DEEPSEEK_MODEL);
  assert.equal(deepseekRow.executionScope, 'company');
  assert.equal(deepseekRow.supportsVision, 1);
  assert.equal(deepseekRow.maxTokens, 16384);
  assert.equal(deepseekRow.baseUrl, companyGatewayBaseUrl(), '新条目指向本机公司网关');
  assert.equal(lunaRow.model, LUNA_MODEL, 'Luna 预设的模型名不得变化');
  assert.equal(lunaRow.executionScope, 'company');
  assert.equal(lunaRow.supportsVision, 1);

  // 3. 未填密钥时不可选；填好密钥后「分析素材」的下拉同时出现两个模型。
  assert.equal(listScriptProviderMeta().find((meta) => meta.id === 'deepseek')?.configured, false);
  assert.deepEqual(
    (await listVideoContentModels()).filter((model) => model.id === 'deepseek'),
    [],
    '未配置密钥的公司模型不能出现在画面分析下拉里',
  );
  for (const id of ['gpt', 'deepseek']) {
    const response = await put(id, { apiKey: `${id}-fixture-key`, supportsVision: true });
    if (response.status !== 200) assert.fail(await response.text());
  }
  assert.deepEqual(
    (await listVideoContentModels()).map((model) => model.id).sort(),
    ['deepseek', 'gpt'],
    '两个公司视觉模型都必须可被选为画面分析模型',
  );

  // 4. 模型身份与容量：两个模型都声明动作分析的 50 张图片上限。
  for (const [id, model] of [['gpt', LUNA_MODEL], ['deepseek', DEEPSEEK_MODEL]] as const) {
    const stages = await resolveLunaBoundaryStages(id);
    assert.equal(stages.provider.model, model);
    assert.equal(stages.provider.executionScope, 'company');
    assert.equal(stages.provider.capacity.source, 'provider_declared');
    assert.equal(stages.provider.capacity.imageLimit, VIDEO_ACTION_MAX_FRAMES);

    // 宫格分析走同一个「分析素材」模型对象：容量必须一路带到调用点，
    // 不能只传 dynamicGrid 而永远回落到 4 张 / 8 MiB。
    const resolved = await resolveVideoContentModel(id);
    assert.deepEqual(resolved.imageCapacity, {
      maxImages: VIDEO_ACTION_MAX_FRAMES,
      maxEncodedBytes: 20 * 1024 * 1024,
    }, `${id} 的宫格容量必须来自同一份供应商容量表`);
  }

  // 5. 用量账本：新模型命中 llm_text / request 计价计划，不再静默丢失。
  const providerSnapshot = {
    providerTable: 'script_providers',
    providerId: 'deepseek',
    providerName: '公司 DeepSeek',
    providerType: 'openai-compatible',
    configuredModel: DEEPSEEK_MODEL,
    requestModel: DEEPSEEK_MODEL,
    executionScope: 'company',
    apiStyle: 'openai-compatible',
    baseUrl: companyGatewayBaseUrl(),
  } as const;
  const plan = resolveCoreUsagePlan(providerSnapshot);
  assert.ok(plan, '新模型必须有可用的用量计价计划');
  assert.equal(plan.category, 'llm_text');
  assert.equal(plan.unit, 'request');
  assert.equal(plan.displayModel, DEEPSEEK_MODEL);
  assert.equal(plan.unitPriceMicros, 20_000);
  const snapshot = createCoreUsageSnapshot(providerSnapshot, plan, {
    startedAt: '2026-12-08T00:00:00.000Z',
    refType: 'script',
    refId: 'deepseek-call',
  });
  const parsedSnapshot = parseUsageSnapshot(snapshot);
  assert.equal(parsedSnapshot.ok, true);
  assert.equal(parsedSnapshot.ok ? parsedSnapshot.parsed.category : null, 'llm_text');

  // 6. 受账单口径约束：公司网关两个模型的视觉单次成本都不允许 UI 覆盖。
  for (const id of ['gpt', 'deepseek']) {
    const locked = await put(id, { visionCostPerRequest: 5 });
    assert.equal(locked.status, 400, `${id} 的视觉成本必须由账单口径决定`);
    assert.match(String((await locked.json()).error), /No fields to update/);
  }
  // 外部直连条目仍可编辑。
  const editable = await put('qwen', { visionCostPerRequest: 5 });
  assert.equal(editable.status, 200);
  assert.equal((await editable.json()).visionCostPerRequest, 5);

  // 7. LiteLLM 示例包含新路由，且既有路由保持不变。
  const example = fs.readFileSync(
    fileURLToPath(new URL('../litellm-config.example.yaml', import.meta.url)),
    'utf8',
  );
  assert.match(example, /model_name: DeepSeek-V4-1-Flash-OpenAi/);
  assert.match(example, /model_name: GPT-5-6-Luna-Standard/);
  assert.match(example, /drop_params: true/);

  console.log('script-provider-deepseek-provider: 播种、可选视觉模型、容量、身份与用量计价通过');
} finally {
  closeDb();
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  fs.rmSync(root, { recursive: true, force: true });
}
