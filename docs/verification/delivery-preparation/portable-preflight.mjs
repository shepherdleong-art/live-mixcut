// Candidate/final portable payload verification. No project files are changed.
// Required: LIVE_MIXCUT_PREFLIGHT_BUILD_ROOT=/path/to/new-app checkout with a built .next/standalone
// Optional: LIVE_MIXCUT_PREFLIGHT_DRIVER_ROOT=/path/to/checkout containing ticket09 public-flow fixture
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const buildRootInput = process.env.LIVE_MIXCUT_PREFLIGHT_BUILD_ROOT;
assert(buildRootInput, 'Set LIVE_MIXCUT_PREFLIGHT_BUILD_ROOT to the independent app build checkout');
const sourceBuildRoot = fs.realpathSync(path.resolve(buildRootInput));
const driverRoot = fs.realpathSync(path.resolve(process.env.LIVE_MIXCUT_PREFLIGHT_DRIVER_ROOT || sourceBuildRoot));
const runLabel = process.env.LIVE_MIXCUT_PREFLIGHT_LABEL || 'candidate-preflight';
const sourcePayload = path.join(sourceBuildRoot, '.next', 'standalone');
assert(fs.statSync(path.join(sourcePayload, 'runtime/server-entry.js')).isFile());
const relocation = fs.mkdtempSync(path.join('/private/tmp', 'live-mixcut-portable-'));
const payload = path.join(relocation, '.next', 'standalone');
const evidence = path.join(relocation, 'evidence');
const dataRoot = path.join(relocation, 'independent-data');
fs.mkdirSync(path.dirname(payload), { recursive: true });
fs.mkdirSync(evidence, { recursive: true });
const copy = spawnSync('/bin/cp', ['-cR', sourcePayload, payload], { encoding: 'utf8', timeout: 120_000 });
assert.equal(copy.status, 0, copy.stderr || String(copy.error));
console.log(`RELOCATED_PAYLOAD=${payload}\nEVIDENCE=${evidence}\nDATA_ROOT=${dataRoot}`);

const links = [], externalLinks = [], files = [], credentialPaths = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name), relative = path.relative(payload, file);
    if (entry.isSymbolicLink()) {
      const target = fs.realpathSync(file);
      links.push({ relative, target });
      if (target !== payload && !target.startsWith(payload + path.sep)) externalLinks.push({ relative, target });
    } else if (entry.isDirectory()) walk(file);
    else {
      files.push(relative);
      if (/^\.env(?:\..*)?$/.test(entry.name) || /^(?:litellm-)?config\.yaml(?:\..*)?$/.test(entry.name)) credentialPaths.push(relative);
    }
  }
}
walk(payload);
assert.deepEqual(credentialPaths, [], 'No environment/connection credential files in shipped payload');
const forbidden = ['data', 'storage', 'outputs', '.git', '.cache', '.scratch', 'docs', 'scripts', 'desktop', 'dist-desktop', '.venv-litellm', 'python-runtime'];
for (const name of forbidden) assert(!fs.existsSync(path.join(payload, name)), `Forbidden payload root: ${name}`);
for (const name of ['app', 'components', 'lib', 'packaging', 'node_modules']) {
  assert(!fs.existsSync(path.join(relocation, name)), `No source/package sibling fallback may be added: ${name}`);
}
// 工单 04 之后：废弃包装管线（package-video.mjs / HyperFrames）已删除，
// 便携负载改由「puppeteer-core + 四套现行模板 + 常驻浏览器」组成。
const required = ['server.js', 'runtime/server-entry.js', '.next/BUILD_ID',
  'packaging/film-runtime.json', 'packaging/fonts/FZLTKHJW.TTF',
  'packaging/templates/overlay-minimal/index.html',
  'packaging/runtime/chrome-headless-shell/chrome-headless-shell',
  'packaging/node_modules/puppeteer-core/package.json'];
for (const relative of required) assert(fs.statSync(path.join(payload, relative)).isFile(), relative);
const sha = relative => createHash('sha256').update(fs.readFileSync(path.join(payload, relative))).digest('hex');
const head = spawnSync('git', ['-C', sourceBuildRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
const audit = {
  label: runLabel, preflightOnly: runLabel !== 'final-clean-build', date: new Date().toISOString(),
  sourceBuildRoot, driverRoot, sourceRevision: head.status === 0 ? head.stdout.trim() : null,
  relocation, payload, evidence, dataRoot, copied: 'only the prebuilt .next/standalone directory',
  fileCount: files.length, links, externalLinks, credentialPaths, forbiddenRootsAbsent: forbidden,
  buildId: fs.readFileSync(path.join(payload, '.next/BUILD_ID'), 'utf8').trim(),
  buildStamp: JSON.parse(fs.readFileSync(path.join(payload, '.build-stamp'), 'utf8')),
  fingerprints: Object.fromEntries(['server.js', 'runtime/server-entry.js', 'packaging/film-runtime.json'].map(relative => [relative, sha(relative)])),
  tracedSourceDirectories: ['app', 'components', 'lib'].filter(name => fs.existsSync(path.join(payload, name))),
  tracedSourceNote: 'These directories were already present in the built Next payload; no checkout source folders were added.',
  machine: { platform: os.platform(), arch: os.arch(), node: process.version },
};
if (externalLinks.length) {
  audit.result = 'failed-payload-boundary';
  fs.writeFileSync(path.join(evidence, 'payload-audit.json'), JSON.stringify(audit, null, 2));
  assert.deepEqual(externalLinks, [], 'Payload has filesystem links outside relocation; fix build before independence proof');
}
fs.writeFileSync(path.join(evidence, 'payload-audit.json'), JSON.stringify(audit, null, 2));

// Remove inherited provider, filesystem, runtime and launch overrides before the
// test fixture supplies ONLY its isolated data paths and controlled HTTPS service.
const cleared = [];
for (const key of Object.keys(process.env)) {
  if (/^(?:CREATIVE_STUDIO_|LIVE_MIXCUT_|FINAL_EDIT_|HYPERFRAMES_|VAPI_|COS_|OPENAI_|GEMINI_|ANTHROPIC_)/.test(key)
      || ['NODE_PATH', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'ELECTRON_RUN_AS_NODE'].includes(key)
      || /^(?:HTTP|HTTPS|ALL|NO)_PROXY$/i.test(key)) {
    delete process.env[key]; cleared.push(key);
  }
}
process.env.NO_PROXY = '127.0.0.1,localhost,::1';
process.env.LIVE_MIXCUT_KEEP_ACCEPTANCE_DATA = '1';
audit.clearedInheritedEnvironmentKeys = cleared;
const runtimeEnv = {
  CREATIVE_STUDIO_PACKAGING_DIR: '', CREATIVE_STUDIO_PACKAGING_NODE: '',
  CREATIVE_STUDIO_FFMPEG: '', CREATIVE_STUDIO_FFPROBE: '',
  CREATIVE_STUDIO_APPLICATION_ROOT: '', CREATIVE_STUDIO_STANDALONE_ROOT: '',
  CREATIVE_STUDIO_SERVER_ROOT: payload, CREATIVE_STUDIO_STANDALONE_SERVER: path.join(payload, 'server.js'),
  CREATIVE_STUDIO_INSTANCE_ID: randomUUID(), NODE_PATH: '', NODE_OPTIONS: '',
};
audit.fixtureRuntimeOverrides = runtimeEnv;
fs.writeFileSync(path.join(evidence, 'payload-audit.json'), JSON.stringify(audit, null, 2));

// Reuse the full agreed 09 flow externally: production APIs/UI, current V2,
// real local render, paired publications, archive/versioning and actual restart.
// Only the test harness modules come from driverRoot. Media verification and the
// headless browser executable are deliberately loaded from the relocated payload.
const testFile = path.join(driverRoot, 'scripts/independent-export-versioning.playwright.test.mjs');
let flow = fs.readFileSync(testFile, 'utf8');
const replacements = [
  ["import sharp from 'sharp';", "const sharp = payloadRequire('sharp');"],
  ["import ffmpeg from 'ffmpeg-static';", "const ffmpeg = payloadRequire('ffmpeg-static');"],
  ["import ffprobe from '@ffprobe-installer/ffprobe';", "const ffprobe = { path: payloadRequire('ffprobe-static').path };"],
  ["import { chromium, expect } from '@playwright/test';", "const { chromium, expect } = driverRequire('@playwright/test');"],
  ["from './live-mixcut-production-fixture.mjs'", `from ${JSON.stringify(pathToFileURL(path.join(driverRoot, 'scripts/live-mixcut-production-fixture.mjs')).href)}`],
  ["const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence: 'outputs/verification/09-export' });",
    `const fixture = await createProductionFixture({ buildRoot: ${JSON.stringify(relocation)}, root: ${JSON.stringify(dataRoot)}, launcher: 'runtime-entry', evidence: ${JSON.stringify(evidence)}, env: ${JSON.stringify(runtimeEnv)} });`],
  ["path.resolve('packaging/runtime/chrome-headless-shell/chrome-headless-shell')", `path.join(PAYLOAD_ROOT, 'packaging/runtime/chrome-headless-shell/chrome-headless-shell')`],
  ["const report = { dataRoot: fixture.root, checks: [], publications: [], uiExportResponses: [] };", "const report = { portable: PORTABLE_AUDIT, dataRoot: fixture.root, checks: [], publications: [], uiExportResponses: [] };"],
];
for (const [before, after] of replacements) {
  assert(flow.includes(before), `Driver interface changed; review this adaptation: ${before}`);
  flow = flow.replace(before, after);
}
const preamble = `import { createRequire } from 'node:module';\nconst PAYLOAD_ROOT = ${JSON.stringify(payload)};\nconst PORTABLE_AUDIT = ${JSON.stringify(audit)};\nconst payloadRequire = createRequire(${JSON.stringify(path.join(payload, 'package.json'))});\nconst driverRequire = createRequire(${JSON.stringify(path.join(driverRoot, 'package.json'))});\n`;
const externalFlow = path.join(relocation, 'public-export-flow.mjs');
fs.writeFileSync(externalFlow, preamble + flow);
try {
  await import(pathToFileURL(externalFlow).href);
  const report = JSON.parse(fs.readFileSync(path.join(evidence, 'report.json'), 'utf8'));
  assert.equal(report.publications.length, 3);
  assert.deepEqual(report.fixtureErrors, []);
  assert.deepEqual(report.pageErrors, []);
  audit.result = 'passed'; audit.publications = report.publications.map(publication => ({ name: publication.name,
    video: publication.formal.video.relativePath, cover: publication.formal.cover.relativePath,
    fullRenderContractHash: publication.fullRenderContractHash }));
  console.log(`PASS ${runLabel}: relocated payload-only real production/render/export/restart\nPREFLIGHT_REPORT=${path.join(evidence, 'payload-audit.json')}`);
} catch (error) {
  audit.result = 'failed'; audit.error = error.stack || String(error);
  console.error(`FAIL ${runLabel}: ${audit.error}`); process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(evidence, 'payload-audit.json'), JSON.stringify(audit, null, 2));
}
