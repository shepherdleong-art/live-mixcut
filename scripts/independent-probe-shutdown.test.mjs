// Public import/analysis -> actual metadata/duration children -> supported shutdown.
// 跨平台：POSIX 用 `#!/bin/sh` 包装器 + /bin/ps + 可捕获 SIGTERM；Windows 不能 spawn
// shebang 脚本，改用 NODE_OPTIONS 预载的 windows-media-wrapper-hook.mjs（仍 spawn
// 真 FFprobe/FFmpeg 子进程）+ 进程树观察 + 应用实际的 /api/shutdown 契约。
// 两种分支都断言：真实子进程 PID 在服务退出前消失、关闭期间不追加兜底进程。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ffmpeg from 'ffmpeg-static';
import ffprobe from 'ffprobe-static';
import { createProductionFixture, mediaCommand, poll } from './live-mixcut-production-fixture.mjs';
import { listProcessTree, processAlive } from './process-tree-observation.mjs';

const isWindows = process.platform === 'win32';
const hookUrl = pathToFileURL(path.resolve('scripts/windows-media-wrapper-hook.mjs')).href;
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-probe-shutdown-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_PROBE_EVIDENCE || 'outputs/verification/pre-review-probes');
fs.mkdirSync(evidence, { recursive: true });
const source = path.join(directory, 'slow-source.mp4');
mediaCommand(['-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=24:d=20', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source]);
const quote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;
// Windows 上配置的仍是真实二进制，由预载模块在 spawn 边界注入参数；POSIX 用 shell 包装器。
function windowsWrapperEnv({ marker, ownedPids, ffprobeMode, ffmpegMode, sourcePath }) {
  const env = {
    CREATIVE_STUDIO_FFPROBE: ffprobe.path,
    CREATIVE_STUDIO_FFMPEG: ffmpeg,
    NODE_OPTIONS: `--import ${hookUrl}`,
    LIVE_MIXCUT_WRAPPER_FFPROBE: ffprobe.path,
    LIVE_MIXCUT_WRAPPER_FFMPEG: ffmpeg,
    LIVE_MIXCUT_WRAPPER_MARKER: marker,
    LIVE_MIXCUT_WRAPPER_PIDS: ownedPids,
    LIVE_MIXCUT_WRAPPER_FFPROBE_MODE: ffprobeMode,
    LIVE_MIXCUT_WRAPPER_FFMPEG_MODE: ffmpegMode,
  };
  if (sourcePath) env.LIVE_MIXCUT_WRAPPER_SOURCE = sourcePath;
  return env;
}
const runtimeBuildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
async function stableFile(file, timeoutMs = 5_000) {
  const read = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  let previous = read();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 300));
    const current = read();
    if (current && current === previous) return current;
    previous = current;
  }
  return fs.readFileSync(file, 'utf8');
}
const report = { platform: process.platform, runtimeBuildRoot, buildId: fs.readFileSync(path.join(runtimeBuildRoot, '.next/standalone/.next/BUILD_ID'), 'utf8').trim(), cases: [] };
try {
  for (const kind of ['metadata-ffprobe', 'metadata-fallback', 'duration-ffprobe', 'duration-fallback']) {
    const marker = path.join(directory, `${kind}-active`);
    const ownedPids = path.join(directory, `${kind}-pids`);
    const probeWrapper = path.join(directory, `${kind}-ffprobe`);
    const ffmpegWrapper = path.join(directory, `${kind}-ffmpeg`);
    const fail = kind.endsWith('fallback');
    // 真实 FFprobe 扫描真实媒体帧；显式失败两例由真实 FFmpeg 回退；不伪造元数据。
    const env = isWindows
      ? windowsWrapperEnv({ marker, ownedPids, ffprobeMode: fail ? 'fail' : 'realtime',
        ffmpegMode: kind.startsWith('metadata') ? 'realtime-null' : 'realtime' })
      : (fs.writeFileSync(probeWrapper, `#!/bin/sh\nif [ ! -f ${quote(marker)} ] || [ "$1" = "-version" ]; then exec ${quote(ffprobe.path)} "$@"; fi\necho "ffprobe $$" >> ${quote(ownedPids)}\n${fail ? 'exit 1' : `for file do :; done; exec ${quote(ffprobe.path)} -v error -count_frames -f lavfi -i "movie=$file,realtime" -show_entries stream=width,height,nb_read_frames -of json`}\n`, { mode: 0o755 }),
        fs.writeFileSync(ffmpegWrapper, `#!/bin/sh\nif [ ! -f ${quote(marker)} ] || [ "$1" = "-version" ]; then exec ${quote(ffmpeg)} "$@"; fi\necho "ffmpeg $$" >> ${quote(ownedPids)}\n${kind.startsWith('metadata') ? `exec ${quote(ffmpeg)} -re "$@" -f null -` : `exec ${quote(ffmpeg)} -re "$@"`}\n`, { mode: 0o755 }),
        { CREATIVE_STUDIO_FFPROBE: probeWrapper, CREATIVE_STUDIO_FFMPEG: ffmpegWrapper });
    const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence: path.join(evidence, kind), env });
    let child;
    let pending;
    try {
      await fixture.start();
      let c;
      if (kind.startsWith('duration')) {
        c = await fixture.prepareMixed({ productCode: `PROBE-${kind}`, analyzeMaterials: false });
      } else {
        const { project } = await fixture.request('/api/live-mixcut/projects', { storeCode: 'K店', productCode: `PROBE-${kind}`, editorName: '技术验收' });
        c = { project };
      }
      fs.writeFileSync(marker, 'active');
      if (kind.startsWith('metadata')) {
        const form = new FormData();
        form.append('files', new Blob([fs.readFileSync(source)], { type: 'video/mp4' }), 'G1_探测.mp4');
        pending = fetch(`${fixture.origin}/api/live-mixcut/assets/import?projectId=${c.project.id}&formulaBatchId=${c.project.batchId}`, { method: 'POST', body: form }).catch(error => ({ error: String(error) }));
      } else {
        const notes = await fixture.request(`${c.base}/formula/material-notes${c.q}`);
        pending = fetch(`${fixture.origin}${c.base}/formula/material-notes${c.q}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedRevision: notes.revision, visionProviderId: c.provider.id }) }).catch(error => ({ error: String(error) }));
      }
      const server = fixture.serverProcess;
      child = await poll(() => listProcessTree()
        .find(entry => entry.ppid === server.pid && (kind.endsWith('ffprobe')
          ? entry.command.includes('ffprobe') && entry.command.includes('realtime')
          : entry.command.includes('ffmpeg') && entry.command.includes('-re'))), `actual ${kind} media child`, 20_000);
      assert.equal(processAlive(child.pid), true, `the actual ${kind} child is running before shutdown`);
      // Windows 的进程树观察比 /bin/ps 慢，并发探测可能还在陆续起子进程；先等 PID
      // 记录稳定，再验证「关闭期间不追加兜底子进程」，否则会把正常并发误判成关闭新起进程。
      const beforeShutdownPids = await stableFile(ownedPids);
      const shutdown = await fetch(`${fixture.origin}/api/shutdown`, { method: 'POST' });
      const result = await shutdown.json();
      await poll(() => server.exitCode !== null, 'service normal exit', 20_000);
      const afterShutdownPids = fs.readFileSync(ownedPids, 'utf8');
      const recordedPids = afterShutdownPids.trim().split('\n').map(line => Number(line.split(' ')[1]));
      const item = { kind, child, result, recordedPids, serverExitCode: server.exitCode, childReapedAtExit: !processAlive(child.pid) };
      report.cases.push(item);
      assert.equal(afterShutdownPids, beforeShutdownPids, 'shutdown never starts an additional fallback child');
      assert(recordedPids.every(pid => !processAlive(pid)), 'all actual recorded probe PIDs have exited');
      assert.equal(server.exitCode, 0);
      assert.equal(item.childReapedAtExit, true, `the actual ${kind} child must close before service exit`);
      assert.equal(result.pendingTasks, 0);
      assert.equal(result.stopped, true);
      await pending;
      console.log(`PASS ${kind} (${process.platform}): real child reaped before service exit`);
    } finally {
      if (child && processAlive(child.pid)) process.kill(child.pid, 'SIGKILL');
      fs.rmSync(marker, { force: true });
      await fixture.close({ keep: true });
      await pending;
    }
  }
  // Complete a verbose real duration fallback through the compiled HTTP analysis path.
  const verboseMarker = path.join(directory, 'verbose-duration-active');
  const verboseProbe = path.join(directory, 'verbose-duration-ffprobe');
  const verboseFfmpeg = path.join(directory, 'verbose-duration-ffmpeg');
  const verboseEnv = isWindows
    ? windowsWrapperEnv({ marker: verboseMarker, ownedPids: path.join(directory, 'verbose-duration-pids'),
      ffprobeMode: 'fail', ffmpegMode: 'verbose' })
    : (fs.writeFileSync(verboseProbe, `#!/bin/sh\nif [ ! -f ${quote(verboseMarker)} ]; then exec ${quote(ffprobe.path)} "$@"; fi\nexit 1\n`, { mode: 0o755 }),
      fs.writeFileSync(verboseFfmpeg, `#!/bin/sh\nif [ ! -f ${quote(verboseMarker)} ]; then exec ${quote(ffmpeg)} "$@"; fi\nexec ${quote(ffmpeg)} -loglevel debug -debug_ts "$@"\n`, { mode: 0o755 }),
      { CREATIVE_STUDIO_FFPROBE: verboseProbe, CREATIVE_STUDIO_FFMPEG: verboseFfmpeg });
  const successful = await createProductionFixture({ launcher: 'runtime-entry', evidence: path.join(evidence, 'successful-verbose-duration'),
    env: verboseEnv });
  try {
    await successful.start();
    const c = await successful.prepareMixed({ productCode: 'SUCCESSFUL-FALLBACK', analyzeMaterials: false });
    fs.writeFileSync(verboseMarker, 'active');
    const before = await successful.request(`${c.base}/formula/material-notes${c.q}`);
    const notes = await successful.request(`${c.base}/formula/material-notes${c.q}`, {
      expectedRevision: before.revision, visionProviderId: c.provider.id, mode: 'video',
    });
    assert.equal(notes.run.state, 'completed');
    const analysis = notes.items.find(item => item.logicalCode === 'G1').analysis;
    assert.equal(analysis.durationUs, 6000000, 'compiled duration fallback keeps the real six-second source duration');
    assert.deepEqual(successful.errors, []);
    report.successfulVerboseDuration = { analysis, calls: successful.calls, compiledBuildId: report.buildId };
    console.log(`PASS compiled HTTP analysis completes real verbose FFmpeg duration fallback (${process.platform})`);
  } finally { await successful.close({ keep: true }); }
  // The public filter capability probe is owned by the same process boundary.
  const filterWrapper = path.join(directory, 'slow-filter-probe');
  if (!isWindows) fs.writeFileSync(filterWrapper, `#!/bin/sh\nexec ${quote(ffmpeg)} -re -i ${quote(source)} -f null -\n`, { mode: 0o755 });
  const originalFfmpeg = process.env.CREATIVE_STUDIO_FFMPEG;
  if (isWindows) {
    // 测试进程内的公开能力调用同样通过预载模块改写 spawn；进程树仍是真 FFmpeg。
    process.env.CREATIVE_STUDIO_FFMPEG = ffmpeg;
    process.env.LIVE_MIXCUT_WRAPPER_FFMPEG = ffmpeg;
    process.env.LIVE_MIXCUT_WRAPPER_FFMPEG_MODE = 'filter';
    process.env.LIVE_MIXCUT_WRAPPER_SOURCE = source;
    await import(hookUrl);
  } else {
    process.env.CREATIVE_STUDIO_FFMPEG = filterWrapper;
  }
  const { supportsFilter, abortRunningFfmpegProcesses, waitForFfmpegIdle } = await import('../lib/ffmpeg.ts');
  let filterChild;
  try {
    const pending = supportsFilter('scale');
    // WMIC 可能用本地代码页输出目录名；随机临时目录名和文件名都是 ASCII。
    const sourceSuffix = path.join(path.basename(directory), path.basename(source));
    filterChild = await poll(() => listProcessTree()
      .find(entry => entry.ppid === process.pid && entry.command.includes('-re') && entry.command.includes(sourceSuffix)),
    'actual filter probe child');
    abortRunningFfmpegProcesses();
    await waitForFfmpegIdle(5000);
    assert.equal(processAlive(filterChild.pid), false, 'filter probe is reaped before media drain completes');
    assert.equal(await pending, false);
    report.cases.push({ kind: 'filter-capability', child: filterChild, childReapedAtExit: true,
      faultInjection: 'capability-call executable performs a slow real FFmpeg decode; it returns no successful capability metadata' });
    console.log(`PASS filter-capability (${process.platform}): actual child reaped before drain completes`);
  } finally {
    if (filterChild && processAlive(filterChild.pid)) process.kill(filterChild.pid, 'SIGKILL');
    if (originalFfmpeg === undefined) delete process.env.CREATIVE_STUDIO_FFMPEG;
    else process.env.CREATIVE_STUDIO_FFMPEG = originalFfmpeg;
    if (isWindows) {
      for (const key of ['LIVE_MIXCUT_WRAPPER_FFMPEG', 'LIVE_MIXCUT_WRAPPER_FFMPEG_MODE', 'LIVE_MIXCUT_WRAPPER_SOURCE']) delete process.env[key];
    }
  }
} finally {
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  fs.rmSync(directory, { recursive: true, force: true });
}
