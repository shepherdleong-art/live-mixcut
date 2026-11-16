import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const replay = JSON.parse(fs.readFileSync(path.join(root, 'replay/results.json'), 'utf8')) as {
  generatedAt: string;
  samples: Array<{
    sampleId: string;
    route: string;
    reviewedRangeUs: { startUs: number; endUs: number } | null;
    finalRangeUs: { startUs: number; endUs: number };
    renderRangeUs: { startUs: number; endUs: number };
    fullOutputFrames: number;
    warnings: string[];
  }>;
  rows: Array<{
    sampleId: string;
    humanReference: { inUs: number; outUs: number } | null;
    metrics: Record<string, {
      inSignedErrorSec: number;
      outSignedErrorSec: number;
      inAbsoluteErrorSec: number;
      outAbsoluteErrorSec: number;
      endpointMeanAbsoluteErrorSec: number;
      headResidueSec: number;
      tailResidueSec: number;
      falseHeadTrimSec: number;
      falseTailTrimSec: number;
    }> | null;
  }>;
};
const freeze = JSON.parse(fs.readFileSync(path.join(root, 'frozen/freeze-summary.json'), 'utf8')) as {
  originalMedia: { count: number; bytesHashed: number; allStatsMatched: boolean; allUnchangedDuringHash: boolean };
  asr: { samplesWithMatchingCache: number; totalMatchingCaches: number };
  prompts: { artifactsHashed: number; stageArtifactsHashed: number };
  frames: Record<string, { checked: number; matched: number; mismatched: number; missing: number }>;
  humanReferences: { count: number; entries: Array<{ sampleId: string; inSec: number; outSec: number; recordId: string }> };
};
const media = JSON.parse(fs.readFileSync(path.join(root, 'media-verification.json'), 'utf8')) as {
  sources: Array<{ sampleId: string; fullDecodePassed: boolean; sha256Unchanged: boolean; statUnchanged: boolean }>;
  previews: Array<{
    sampleId: string;
    name: string;
    evidencePath: string;
    rangeSec: [number, number] | null;
    fullDecodePassed: boolean;
    copiedSha256: string;
  }>;
  summary: { allSourcesValid: boolean; allPreviewsCopied: boolean; previewCount: number };
};
const annotation = JSON.parse(fs.readFileSync(path.join(root, 'annotation/missing-labels.json'), 'utf8')) as {
  humanLabelCount: number;
  items: Array<{ sampleId: string; label: string; requirement: string; candidatePointers: Array<{ path: string | null }> }>;
};
const blocked = fs.readFileSync(path.join(root, 'real-run/blocked.txt'), 'utf8');

const sec = (us: number) => (us / 1_000_000).toFixed(2);
const signed = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(3)}`;
const escapeHtml = (value: unknown) => String(value)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');

const rowBySample = new Map(replay.rows.map(row => [row.sampleId, row]));
const mediaBySample = new Map<string, typeof media.previews>();
for (const item of media.previews) {
  const list = mediaBySample.get(item.sampleId) ?? [];
  list.push(item);
  mediaBySample.set(item.sampleId, list);
}

const previewLabels: Record<string, string> = {
  'preview-coarse': 'Luna 粗定位',
  'preview-refined': 'Luna 密集复核',
  'preview-trim': '复核后一秒内缩（实验精确范围）',
  'preview-speech': '既有 ASR 清洗范围',
  'preview-manual': '人工参考（只评分，不参与推理）',
};

const cards = replay.samples.map(sample => {
  const row = rowBySample.get(sample.sampleId);
  const human = row?.humanReference;
  const finalMetric = row?.metrics?.final;
  const renderMetric = row?.metrics?.render;
  const previews = (mediaBySample.get(sample.sampleId) ?? []).map(preview => `
    <figure>
      <figcaption>${escapeHtml(previewLabels[preview.name] ?? preview.name)}
        ${preview.rangeSec ? ` · ${preview.rangeSec[0].toFixed(2)}–${preview.rangeSec[1].toFixed(2)}s` : ''}
      </figcaption>
      <video controls preload="metadata" src="${escapeHtml(preview.evidencePath)}"></video>
    </figure>`).join('');
  const humanBlock = human ? `
    <div class="split">
      <div><b>人工参考</b><br>${sec(human.inUs)}–${sec(human.outUs)}s</div>
      <div><b>精确范围误差</b><br>入 ${signed(finalMetric!.inSignedErrorSec)}s · 出 ${signed(finalMetric!.outSignedErrorSec)}s</div>
      <div><b>废片残留</b><br>头 ${finalMetric!.headResidueSec.toFixed(3)}s · 尾 ${finalMetric!.tailResidueSec.toFixed(3)}s</div>
      <div><b>正式内容误裁</b><br>头 ${finalMetric!.falseHeadTrimSec.toFixed(3)}s · 尾 ${finalMetric!.falseTailTrimSec.toFixed(3)}s</div>
    </div>` : `
    <p class="missing">没有人工参考。不能判定残留、误裁、容差或真实效果。</p>`;
  return `
  <section class="card">
    <div class="card-head">
      <h2>${sample.sampleId}</h2>
      <span class="route">${escapeHtml(sample.route)}</span>
    </div>
    <div class="numbers">
      <div><small>精确决策</small><b>${sec(sample.finalRangeUs.startUs)}–${sec(sample.finalRangeUs.endUs)}s</b></div>
      <div><small>25 fps 渲染对齐</small><b>${sec(sample.renderRangeUs.startUs)}–${sec(sample.renderRangeUs.endUs)}s</b></div>
      <div><small>完整输出帧</small><b>${sample.fullOutputFrames}</b></div>
      <div><small>人工评测</small><b>${human ? '仅两条旧参考之一' : 'UNRESOLVED'}</b></div>
    </div>
    ${humanBlock}
    ${renderMetric ? `<p class="fine">渲染范围相对人工：入 ${signed(renderMetric.inSignedErrorSec)}s，出 ${signed(renderMetric.outSignedErrorSec)}s，端点 MAE ${renderMetric.endpointMeanAbsoluteErrorSec.toFixed(4)}s。</p>` : ''}
    <div class="previews">${previews}</div>
  </section>`;
}).join('');

const tableRows = replay.samples.map(sample => `
  <tr>
    <td>${sample.sampleId}</td><td>${escapeHtml(sample.route)}</td>
    <td>${sec(sample.finalRangeUs.startUs)}–${sec(sample.finalRangeUs.endUs)}</td>
    <td>${sec(sample.renderRangeUs.startUs)}–${sec(sample.renderRangeUs.endUs)}</td>
    <td>${sample.fullOutputFrames}</td>
    <td>${rowBySample.get(sample.sampleId)?.humanReference ? '有（旧）' : '缺'}</td>
  </tr>`).join('');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Luna 08 · 素材边界真实验收</title>
<style>
:root{color-scheme:light;--ink:#17201d;--muted:#65716c;--line:#d8dfdb;--paper:#f5f7f4;--card:#fff;--ok:#0b6b48;--warn:#9a5b00;--bad:#a02a2a}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 ui-sans-serif,"Microsoft YaHei",sans-serif}
header{padding:42px clamp(18px,5vw,72px) 28px;background:linear-gradient(135deg,#102f27,#183f34 55%,#69542e);color:#f6fbf8}
header h1{font-size:clamp(30px,5vw,55px);line-height:1.04;margin:0 0 12px;letter-spacing:-.035em}header p{max-width:900px;color:#d7e6df}
.badges{display:flex;gap:10px;flex-wrap:wrap;margin-top:20px}.badge{padding:7px 11px;border-radius:999px;border:1px solid #ffffff50;font-weight:700;font-size:12px}
.badge.ok{background:#d6f3e6;color:#084b35}.badge.bad{background:#ffe0dc;color:#8a1f1f}.badge.warn{background:#fff0c9;color:#714300}
main{max-width:1380px;margin:auto;padding:28px clamp(18px,4vw,48px) 70px}.notice{background:#fff4d5;border:1px solid #e7c775;border-left:7px solid #b37400;padding:16px 18px;border-radius:8px;margin:0 0 22px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:18px}.panel,.card{background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:0 9px 30px #173c2c0a}
.panel{padding:20px}.panel h2{margin-top:0}.metric{font-size:30px;font-weight:800;letter-spacing:-.03em}.muted{color:var(--muted)}code{background:#eef2ef;padding:2px 5px;border-radius:4px;word-break:break-all}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid var(--line);border-radius:10px;overflow:hidden}th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}th{background:#e9efeb;font-size:12px;text-transform:uppercase;letter-spacing:.04em}tr:last-child td{border-bottom:0}
.card{overflow:hidden}.card-head{display:flex;align-items:center;justify-content:space-between;padding:18px 20px 8px}.card-head h2{margin:0;font-size:30px}.route{font:12px ui-monospace,monospace;color:var(--muted);background:#edf2ef;padding:5px 8px;border-radius:5px}
.numbers,.split{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--line);border-top:1px solid var(--line);border-bottom:1px solid var(--line)}.numbers div,.split div{background:#fff;padding:11px 13px;min-width:0}.numbers small{display:block;color:var(--muted)}.numbers b{font-size:17px}
.missing{color:var(--bad);font-weight:700;padding:14px 20px;background:#fff2f0}.fine{padding:0 20px;color:var(--muted);font-size:13px}.previews{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;padding:18px 20px 22px}figure{margin:0}figcaption{font-size:12px;color:var(--muted);margin-bottom:6px}video{width:100%;max-height:310px;background:#111;border-radius:8px}
.section{margin-top:34px}.section h2{font-size:26px;letter-spacing:-.02em}.links{display:flex;gap:10px;flex-wrap:wrap}.links a{color:#0b5a40;background:#e3f0e8;padding:8px 11px;border-radius:7px;text-decoration:none;border:1px solid #c8ded2}
pre{white-space:pre-wrap;background:#16221e;color:#e5f3ec;padding:17px;border-radius:9px;overflow:auto}
@media(max-width:720px){.numbers,.split{grid-template-columns:1fr 1fr}header{padding-top:28px}}
</style>
</head>
<body>
<header>
  <h1>Luna 08 · 素材边界真实验收</h1>
  <p>确定性回放、失败分支与人工参考缺口的独立证据。固定七条结果的工程回放通过，但真实 provider 运行被媒体外传策略阻止，新增人工参考仍为空。</p>
  <div class="badges">
    <span class="badge ok">工程回放 PASS</span>
    <span class="badge bad">真实 provider BLOCKED</span>
    <span class="badge warn">真实效果 UNRESOLVED</span>
    <span class="badge warn">N01–N10 无人工标签</span>
  </div>
</header>
<main>
  <div class="notice"><b>结论边界：</b>S01/S02 的 0.0725 秒只来自两条旧人工范围上的四个端点，不是留出集，也不是普遍精度。S03–S07 没有人工边界；ASR 结果不是人工听看真值。本页不把工程回放当作真实识别效果。</div>

  <div class="grid">
    <div class="panel"><h2>冻结原片</h2><div class="metric">${freeze.originalMedia.count} / ${(freeze.originalMedia.bytesHashed / 1024 / 1024).toFixed(1)} MiB</div><p class="muted">SHA-256 与 mtime 冻结；回放后再次核对，原片未变化。</p></div>
    <div class="panel"><h2>全解码</h2><div class="metric">${media.sources.filter(item => item.fullDecodePassed).length} / ${media.sources.length}</div><p class="muted">七条原片与 ${media.summary.previewCount} 个对照片段均完整解码。</p></div>
    <div class="panel"><h2>固定回放</h2><div class="metric">${replay.samples.length} / 7</div><p class="muted">精确范围、渲染内对齐、完整帧数和分流逐项相等；模型与转写新增调用均为 0。</p></div>
    <div class="panel"><h2>人工赋真值</h2><div class="metric">${freeze.humanReferences.count} / 7</div><p class="muted">只有 S01、S02 的既有保存范围；N01–N10 全缺。</p></div>
  </div>

  <section class="section">
    <h2>七条固定回放</h2>
    <table><thead><tr><th>样本</th><th>分流</th><th>精确决策 s</th><th>25 fps 渲染 s</th><th>完整帧</th><th>人工参考</th></tr></thead>
    <tbody>${tableRows}</tbody></table>
  </section>

  <section class="section"><h2>逐条对照</h2><div class="grid">${cards}</div></section>

  <section class="section">
    <h2>真实 provider 调用</h2>
    <div class="panel">
      <p><b>没有发出任何模型或 ASR 请求。</b>配置服务健康检查为 HTTP 200，但执行策略拒绝把原片抽帧和音频上传到外部 Luna/ASR 目的地。精确拒绝原因保存在 <code>real-run/blocked.txt</code>。</p>
      <p class="muted">这是“服务/授权不可用”，不是模型失败，也不是对准确率的负面结论。没有真实调用数、阶段耗时或真实切点结果可报告。</p>
    </div>
  </section>

  <section class="section">
    <h2>失败分支</h2>
    <div class="panel"><p>没有拿真实样本冒充 ASR 失败或口令组合已实测。ASR 失败、无音轨、未配置、单端/双端/冲突口令、超时和过短范围由 ticket 07 的可控故障注入测试覆盖；命令与结果见 <code>verification/tests.txt</code>。</p></div>
  </section>

  <section class="section">
    <h2>仍缺的人工证据</h2>
    <div class="panel">
      <p>N01–N10 的人类真值为 <b>${annotation.humanLabelCount}</b>。候选媒体指针只是找片线索，不是标签。</p>
      <p>${annotation.items.map(item => `<b>${item.sampleId}</b> ${escapeHtml(item.label)}`).join(' · ')}</p>
      <p>填写字段、冻结点和禁止项见 <code>annotation/README.md</code> 与 <code>annotation/missing-labels.csv</code>。</p>
    </div>
  </section>

  <section class="section">
    <h2>证据入口</h2>
    <div class="links">
      <a href="report.md">验收报告</a>
      <a href="replay/results.json">回放原始结果</a>
      <a href="replay/metrics.csv">指标表</a>
      <a href="frozen/source-media.frozen.json">原片冻结</a>
      <a href="frozen/asr-caches.frozen.json">ASR 缓存冻结</a>
      <a href="frozen/version-manifest.json">版本清单</a>
      <a href="frozen/references.frozen.json">人工参考冻结</a>
      <a href="media-verification.json">媒体解码核验</a>
      <a href="annotation/missing-labels.csv">N01–N10 标注包</a>
    </div>
  </section>

  <section class="section">
    <h2>真实调用阻断原文</h2>
    <pre>${escapeHtml(blocked)}</pre>
  </section>
</main>
</body>
</html>
`;
fs.writeFileSync(path.join(root, 'index.html'), html, 'utf8');

const rows = replay.samples.map(sample => {
  const row = rowBySample.get(sample.sampleId);
  return `| ${sample.sampleId} | ${sample.route} | ${sec(sample.finalRangeUs.startUs)}–${sec(sample.finalRangeUs.endUs)} | ${sec(sample.renderRangeUs.startUs)}–${sec(sample.renderRangeUs.endUs)} | ${sample.fullOutputFrames} | ${row?.humanReference ? `${sec(row.humanReference.inUs)}–${sec(row.humanReference.outUs)}` : '缺'} |`;
}).join('\n');
const humanRows = replay.rows.filter(row => row.humanReference && row.metrics?.final).map(row => {
  const final = row.metrics!.final;
  const render = row.metrics!.render;
  const coarse = row.metrics!.coarse;
  const reviewed = row.metrics!.reviewed;
  return `| ${row.sampleId} | ${coarse.endpointMeanAbsoluteErrorSec.toFixed(4)} | ${reviewed.endpointMeanAbsoluteErrorSec.toFixed(4)} | ${final.endpointMeanAbsoluteErrorSec.toFixed(4)} | ${render.endpointMeanAbsoluteErrorSec.toFixed(4)} | ${signed(final.inSignedErrorSec)} / ${signed(final.outSignedErrorSec)} | ${final.headResidueSec.toFixed(3)} / ${final.tailResidueSec.toFixed(3)} | ${final.falseHeadTrimSec.toFixed(3)} / ${final.falseTailTrimSec.toFixed(3)} | 0 |`;
}).join('\n');
fs.writeFileSync(path.join(root, 'metrics.md'), `# Luna 08 metrics

## Decision and render ranges

| 样本 | 分流 | 精确决策 s | 25 fps 渲染 s | 完整输出帧 | 人工参考 s |
| --- | --- | ---: | ---: | ---: | ---: |
${rows}

## Human-reference error (S01/S02 only)

| 样本 | 粗定位端点 MAE s | 密集复核端点 MAE s | 精确决策端点 MAE s | 渲染端点 MAE s | 入/出有符号误差 s | 头/尾残留 s | 头/尾误裁 s | 本次人工调整数 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${humanRows}

“人工调整数 0”只表示本次回放没有改人工范围，不等于落选样本无需人工复核。没有逐条可接受容差，因此无法诚实地把端点差直接判成“可接受”。

## Calls and time

| 项目 | 结果 |
| --- | ---: |
| 固定回放模型调用 | 0 |
| 固定回放转写调用 | 0 |
| 固定回放实际耗时 | 由本地命令决定，未计为模型耗时 |
| 真实 provider 模型调用 | 0（策略在外传前阻断） |
| 真实 provider ASR 调用 | 0（未启动） |
| 真实 provider 阶段耗时 | 无 |

## Fixed 0.0725 s statement

S01/S02 四个端点的精确决策 MAE 合计平均为 0.0725 s。该数字来自规则提出后回看的两个旧样本，不是独立留出评估，不能外推为全体素材精度。
`, 'utf8');

const metricLines = replay.rows.filter(row => row.humanReference && row.metrics?.final).map(row => {
  const final = row.metrics!.final;
  return `- ${row.sampleId}：精确决策相对人工入 ${signed(final.inSignedErrorSec)}s、出 ${signed(final.outSignedErrorSec)}s；尾部误裁 ${final.falseTailTrimSec.toFixed(3)}s。`;
}).join('\n');

const report = `# Luna 08 · 固定回放、真实调用与人工证据

日期：2026-11-17  
分支：\`spec/luna-08\`  
基线：\`b87a8de\`（07 已合并）  
证据目录：\`docs/verification/luna-08-real-material-validation/\`

## 结论

**工程回放通过**：S01–S07 经生产 \`decideLunaMaterialBoundary\` 入口得到精确决策范围 S01 \`1.00–6.80\`、S02 \`1.00–6.55\`、S03 \`1.00–7.80\`、S04 \`1.00–5.50\`、S05 \`2.51–6.31\`、S06 \`2.08–5.12\`、S07 \`1.64–5.40\` 秒，渲染内对齐分别另报，完整帧为 145/138/170/112/94/76/94。回放新增模型调用 0、转写调用 0。

**真实 provider 运行未执行**：配置的 LiteLLM 健康检查返回 HTTP 200，但执行策略在发出任何请求前阻断，因为该路径会把本地抽帧和音频上传到外部 Luna/ASR 目的地。没有模型或 ASR 结果、阶段耗时、真实切点效果可报告。

**真实效果仍未解决**：仍只有两条旧人工范围（S01/S02）；S03–S07 没有人工边界。N01–N10 没有人类标签，标注包只给候选媒体和必填字段。不能声称长开头、收机、口令组合、正常运镜或无口令口播已真实验收。

## 冻结输入

- 原片 ${freeze.originalMedia.count} 条，共 ${(freeze.originalMedia.bytesHashed / 1024 / 1024).toFixed(1)} MiB，完整 SHA-256、size、mtime 冻结；回放前后 stat 和 SHA-256 不变。
- 匹配到 ${freeze.asr.samplesWithMatchingCache} 条既有 ASR 缓存记录，原文与词时间逐条保存并哈希。
- ${freeze.prompts.artifactsHashed} 个 prompt/request 类历史文件、${freeze.prompts.stageArtifactsHashed} 个阶段请求/结果/范围文件哈希。
- 原片抽帧哈希复核：粗定位 ${freeze.frames.coarse.matched}/${freeze.frames.coarse.checked}，密集复核 ${freeze.frames.dense.matched}/${freeze.frames.dense.checked}，0 缺失/0 不匹配。
- 人工参考只有 ${freeze.humanReferences.count} 条：${freeze.humanReferences.entries.map(item => `${item.sampleId} \`${item.inSec}–${item.outSec}\`（${item.recordId}）`).join('；')}。

## 固定回放与渲染

| 样本 | 分流 | 精确决策 s | 25 fps 向内对齐 s | 完整帧 | 人工参考 |
| --- | --- | ---: | ---: | ---: | --- |
${rows}

S02 的 \`6.55\` 和 S04 的 \`5.50\` 是实验精确决策值，不应改写成渲染坐标。成片实际取用 \`6.52\`、\`5.48\`。

## 有参考的误差与残留

| 样本 | 粗定位端点 MAE | 密集复核端点 MAE | 精确决策端点 MAE | 渲染端点 MAE | 入/出有符号误差 | 头/尾残留 | 头/尾误裁 | 本次人工调整 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${humanRows}

${metricLines}

S01/S02 的平均精确端点差为 \`0.0725\` 秒，但这只是两条旧样本的固定事实；一秒规则是在看过该结果后提出，故不是独立留出测试，不宣称普遍 0.07 秒精度。没有逐条可接受区间，不能把端点差单独解释为“通过”。

端点复核观察粒度是 10 fps（约 0.1 秒），不是逐帧精度。新增且有人工参考的独立样本数量为 **0**；N01–N10 全部只有候选指针，不能计入验收样本。

## 真实调用结果

\`\`\`text
precheck: http://127.0.0.1:4001/health/liveliness -> HTTP 200
provider: gpt / GPT-5-6-Luna-Standard / company / vision
ASR: volc-flash-asr / volc.seedasr.auc / bigmodel
result: BLOCKED BEFORE REQUEST by execution policy
\`\`\`

完整原文在 [real-run/blocked.txt](real-run/blocked.txt)。阻断原因是“will send base64-encoded frames and audio from original local media to the configured Luna/ASR providers, but the user's authorization does not clearly approve exporting that sensitive payload to those specific destinations”。没有尝试绕过，也没有把未执行改写成失败或成功。

## 失败分支与口令

真实样本没有证明 ASR 失败、无音轨、未配置或单端口令组合。使用 ticket 07 的故障注入，而不是把本批“无口令/成功 ASR”冒充这些分支：

- \`live-mixcut-luna-workflow-regression.test.ts\` 覆盖 T05 双端/仅开拍/仅停拍/冲突口令、T06 无音轨/未配置/失败/非法词时，以及 T07 过短、T10 取消/超时/原片变化。
- \`live-mixcut-effective-boundary-decision.test.ts\` 覆盖 ASR 失败与视觉成功并存、普通“OK/开始”不误口令、混端口令非法不扩片。
- 本次本地复跑结果：\`5/5 通过\`，其中整链回归 32 秒。

命令与结果见 [verification/tests.txt](verification/tests.txt)。

## 媒体核验与可播放对照

- 七条原片全部完整解码，源 SHA-256 / size / mtime 与冻结值一致。
- ${media.summary.previewCount} 个历史对照片段复制到本目录，复制后 SHA-256 相同并全部通过完整解码。
- [index.html](index.html) 可播放粗定位、密集复核、内缩/ASR 范围；S01/S02 另附人工范围片段，仅供评分。

## 人工证据缺口

- N01–N10 的人类标签数：${annotation.humanLabelCount}。
- 候选指针不代表状态、有效范围或可用性；候选之间也不能用同一素材重复推理冒充独立样本。
- 人必须先填写并冻结 [missing-labels.csv](annotation/missing-labels.csv)：口播身份、计划台词、完整口令文本/词时间、正式状态描述、可接受/首选入出点、必须排除区间、容差解释、审阅人/时间。详见 [annotation/README.md](annotation/README.md)。

## 执行记录

\`\`\`powershell
node scripts/luna-08-freeze.ts
node scripts/luna-08-run-replay.ts
node scripts/luna-08-inventory.ts
node scripts/luna-08-verify-media.ts
\`\`\`

\`\`\`powershell
node scripts/live-mixcut-port/run-tests.mjs \`
  scripts/luna-08-replay.test.ts \`
  scripts/luna-08-annotation.test.ts \`
  scripts/luna-08-report.test.ts \`
  scripts/live-mixcut-luna-workflow-regression.test.ts \`
  scripts/live-mixcut-effective-boundary-decision.test.ts
\`\`\`

结果：\`5/5 通过\`。

\`\`\`powershell
$env:LUNA08_RUN_ID='luna08-20261117-03'
node scripts/luna-08-real-run.ts
\`\`\`

结果：在任何外传请求前被策略阻断；详见 \`real-run/blocked.txt\`。

## 未解决项

- 没有真实 Luna/ASR 新运行，不能比较真实切点效果。
- S03–S07 没有人工参考，S05–S07 没有人工听看签认。
- 长开头调机、尾部收机、正常推拉摇移、自然起落幅/静止展示、双端/单端口令、无口令口播、极短镜头的新样本均未由人赋真值。
- 没有严重反例可修正或复验，因为需要真实调用和人工标注后才能产生；ticket 08 保持未完成。

## 文件

- \`frozen/\`：样本清单、原片哈希、ASR 缓存、参考、版本与历史产物哈希。
- \`replay/\`：确定性回放原始结果与指标。
- \`media/\`：可播放历史对照片段。
- \`media-verification.json\`：源片和片段的哈希、解码、时长核验。
- \`annotation/\`：N01–N10 缺标签包。
- \`real-run/blocked.txt\`：真实调用阻断原文与前置环境。
`;
fs.writeFileSync(path.join(root, 'report.md'), report, 'utf8');

console.log(JSON.stringify({
  html: path.join(root, 'index.html'),
  report: path.join(root, 'report.md'),
  metrics: path.join(root, 'metrics.md'),
  videoCount: (html.match(/<video\b/g) ?? []).length,
}, null, 2));
