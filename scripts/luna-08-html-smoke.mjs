import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const runId = process.env.LUNA08_ACCEPTED_RUN_ID ?? 'luna08-20261117-10';
const rerunRoot = process.env.LUNA08_RUN_EVIDENCE_ROOT
  ? path.resolve(process.env.LUNA08_RUN_EVIDENCE_ROOT)
  : path.join(evidenceRoot, 'real-run', `authorized-${runId}`);
const expectedVideoCount = Number(process.env.LUNA08_EXPECTED_HTML_VIDEOS ?? 46);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const pageErrors = [];
const consoleErrors = [];
page.on('pageerror', error => pageErrors.push(error.message));
page.on('console', message => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});

await page.goto(pathToFileURL(path.join(evidenceRoot, 'index.html')).href, {
  waitUntil: 'load',
});
await page.waitForTimeout(500);

const result = await page.evaluate(async () => {
  const videos = [...document.querySelectorAll('video')];
  await Promise.all(videos.map(video => new Promise(resolve => {
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      resolve();
      return;
    }
    const done = () => resolve();
    video.addEventListener('loadedmetadata', done, { once: true });
    video.addEventListener('error', done, { once: true });
    setTimeout(done, 8_000);
    video.load();
  })));
  return {
    videoCount: videos.length,
    metadataLoadedCount: videos.filter(video => video.readyState >= HTMLMediaElement.HAVE_METADATA).length,
    errorCount: videos.filter(video => video.error).length,
    errorCodes: videos.filter(video => video.error).map(video => video.error?.code ?? null),
    sources: videos.map(video => video.getAttribute('src')),
  };
});

await page.screenshot({
  path: path.join(rerunRoot, 'html-smoke.png'),
  fullPage: false,
});
await browser.close();

const passed = result.videoCount === expectedVideoCount
  && result.metadataLoadedCount === result.videoCount
  && result.errorCount === 0
  && pageErrors.length === 0
  && consoleErrors.length === 0;
const output = {
  version: 'luna08-html-smoke/1',
  passed,
  ...result,
  pageErrors,
  consoleErrors,
};
fs.writeFileSync(path.join(rerunRoot, 'html-smoke.json'),
  `${JSON.stringify(output, null, 2)}\n`, 'utf8');
if (!passed) throw new Error(`HTML smoke failed: ${JSON.stringify(output, null, 2)}`);
console.log(JSON.stringify({ passed, videoCount: result.videoCount }, null, 2));
