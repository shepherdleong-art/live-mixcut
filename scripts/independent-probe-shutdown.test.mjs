// Public import/analysis -> actual metadata/duration children -> supported shutdown.
// POSIX-only: /bin/ps 观察真实子进程树、#!/bin/sh 包装器、可捕获 SIGTERM。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';
import ffprobe from 'ffprobe-static';
import { createProductionFixture, mediaCommand, poll } from './live-mixcut-production-fixture.mjs';

// Windows 的 SIGTERM 等价于 TerminateProcess，应用没有机会在退出前回收探测子进程；
// 该平台对应的「服务退出前先落账」契约由 independent-inflight-shutdown 用 /api/shutdown 覆盖。
if (process.platform === 'win32') {
  console.log('SKIP independent-probe-shutdown.test.mjs: 该用例验证 POSIX 信号语义（/bin/ps + #!/bin/sh + SIGTERM），Windows 走 /api/shutdown（见 independent-inflight-shutdown）');
  process.exit(0);
}

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-probe-shutdown-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_PROBE_EVIDENCE || 'outputs/verification/pre-review-probes');
fs.mkdirSync(evidence, { recursive: true });
const source = path.join(directory, 'slow-source.mp4');
mediaCommand(['-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=24:d=20', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source]);
const quote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; } };
const runtimeBuildRoot = path.resolve(process.env.CREATIVE_STUDIO_TEST_BUILD_ROOT || '.');
const report = { runtimeBuildRoot, buildId: fs.readFileSync(path.join(runtimeBuildRoot, '.next/standalone/.next/BUILD_ID'), 'utf8').trim(), cases: [] };
try {
  for (const kind of ['metadata-ffprobe', 'metadata-fallback', 'duration-ffprobe', 'duration-fallback']) {
    const marker = path.join(directory, `${kind}-active`);
    const ownedPids = path.join(directory, `${kind}-pids`);
    const probeWrapper = path.join(directory, `${kind}-ffprobe`);
    const ffmpegWrapper = path.join(directory, `${kind}-ffmpeg`);
    const fail = kind.endsWith('fallback');
    // A real FFprobe scans actual media frames through its realtime filter.
    // The explicit failure cases exercise real FFmpeg fallbacks; no metadata is fabricated.
    fs.writeFileSync(probeWrapper, `#!/bin/sh\nif [ ! -f ${quote(marker)} ] || [ "$1" = "-version" ]; then exec ${quote(ffprobe.path)} "$@"; fi\necho "ffprobe $$" >> ${quote(ownedPids)}\n${fail ? 'exit 1' : `for file do :; done; exec ${quote(ffprobe.path)} -v error -count_frames -f lavfi -i "movie=$file,realtime" -show_entries stream=width,height,nb_read_frames -of json`}\n`, { mode: 0o755 });
    fs.writeFileSync(ffmpegWrapper, `#!/bin/sh\nif [ ! -f ${quote(marker)} ] || [ "$1" = "-version" ]; then exec ${quote(ffmpeg)} "$@"; fi\necho "ffmpeg $$" >> ${quote(ownedPids)}\n${kind.startsWith('metadata') ? `exec ${quote(ffmpeg)} -re "$@" -f null -` : `exec ${quote(ffmpeg)} -re "$@"`}\n`, { mode: 0o755 });
    const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence: path.join(evidence, kind),
      env: { CREATIVE_STUDIO_FFPROBE: probeWrapper, CREATIVE_STUDIO_FFMPEG: ffmpegWrapper } });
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
      child = await poll(() => {
        const list = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' });
        assert.equal(list.status, 0);
        return list.stdout.split('\n').map(line => line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean)
          .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }))
          .find(entry => entry.ppid === server.pid && (kind.endsWith('ffprobe')
            ? entry.command.includes('ffprobe') && entry.command.includes('realtime')
            : entry.command.includes('ffmpeg') && entry.command.includes('-re')));
      }, `actual ${kind} media child`, 20_000);
      const beforeShutdownPids = fs.readFileSync(ownedPids, 'utf8');
      const shutdown = await fetch(`${fixture.origin}/api/shutdown`, { method: 'POST' });
      const result = await shutdown.json();
      await poll(() => server.exitCode !== null, 'service normal exit', 20_000);
      const afterShutdownPids = fs.readFileSync(ownedPids, 'utf8');
      const recordedPids = afterShutdownPids.trim().split('\n').map(line => Number(line.split(' ')[1]));
      const item = { kind, child, result, recordedPids, serverExitCode: server.exitCode, childReapedAtExit: !alive(child.pid) };
      report.cases.push(item);
      assert.equal(afterShutdownPids, beforeShutdownPids, 'shutdown never starts an additional fallback child');
      assert(recordedPids.every(pid => !alive(pid)), 'all actual recorded probe PIDs have exited');
      assert.equal(server.exitCode, 0);
      assert.equal(item.childReapedAtExit, true, `the actual ${kind} child must close before service exit`);
      assert.equal(result.pendingTasks, 0);
      assert.equal(result.stopped, true);
      await pending;
      console.log(`PASS ${kind}: real child reaped before service exit`);
    } finally {
      if (child && alive(child.pid)) process.kill(child.pid, 'SIGKILL');
      fs.rmSync(marker, { force: true });
      await fixture.close({ keep: true });
      await pending;
    }
  }
  // Complete a verbose real duration fallback through the compiled HTTP analysis path.
  const verboseMarker = path.join(directory, 'verbose-duration-active');
  const verboseProbe = path.join(directory, 'verbose-duration-ffprobe');
  const verboseFfmpeg = path.join(directory, 'verbose-duration-ffmpeg');
  fs.writeFileSync(verboseProbe, `#!/bin/sh\nif [ ! -f ${quote(verboseMarker)} ]; then exec ${quote(ffprobe.path)} "$@"; fi\nexit 1\n`, { mode: 0o755 });
  fs.writeFileSync(verboseFfmpeg, `#!/bin/sh\nif [ ! -f ${quote(verboseMarker)} ]; then exec ${quote(ffmpeg)} "$@"; fi\nexec ${quote(ffmpeg)} -loglevel debug -debug_ts "$@"\n`, { mode: 0o755 });
  const successful = await createProductionFixture({ launcher: 'runtime-entry', evidence: path.join(evidence, 'successful-verbose-duration'),
    env: { CREATIVE_STUDIO_FFPROBE: verboseProbe, CREATIVE_STUDIO_FFMPEG: verboseFfmpeg } });
  try {
    await successful.start();
    const c = await successful.prepareMixed({ productCode: 'SUCCESSFUL-FALLBACK', analyzeMaterials: false });
    fs.writeFileSync(verboseMarker, 'active');
    const before = await successful.request(`${c.base}/formula/material-notes${c.q}`);
    const notes = await successful.request(`${c.base}/formula/material-notes${c.q}`, {
      expectedRevision: before.revision, providerId: c.provider.id, mode: 'video',
    });
    assert.equal(notes.run.state, 'completed');
    const analysis = notes.items.find(item => item.logicalCode === 'G1').analysis;
    assert.equal(analysis.durationUs, 6000000, 'compiled duration fallback keeps the real six-second source duration');
    assert.deepEqual(successful.errors, []);
    report.successfulVerboseDuration = { analysis, calls: successful.calls, compiledBuildId: report.buildId };
    console.log('PASS compiled HTTP analysis completes real verbose FFmpeg duration fallback');
  } finally { await successful.close({ keep: true }); }
  // The public filter capability probe is owned by the same process boundary.
  const filterWrapper = path.join(directory, 'slow-filter-probe');
  fs.writeFileSync(filterWrapper, `#!/bin/sh\nexec ${quote(ffmpeg)} -re -i ${quote(source)} -f null -\n`, { mode: 0o755 });
  const originalFfmpeg = process.env.CREATIVE_STUDIO_FFMPEG;
  process.env.CREATIVE_STUDIO_FFMPEG = filterWrapper;
  const { supportsFilter, abortRunningFfmpegProcesses, waitForFfmpegIdle } = await import('../lib/ffmpeg.ts');
  let filterChild;
  try {
    const pending = supportsFilter('scale');
    filterChild = await poll(() => {
      const list = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' });
      return list.stdout.split('\n').map(line => line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean)
        .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }))
        .find(entry => entry.ppid === process.pid && entry.command.includes('-re') && entry.command.includes(source));
    }, 'actual filter probe child');
    abortRunningFfmpegProcesses();
    await waitForFfmpegIdle(5000);
    assert.equal(alive(filterChild.pid), false, 'filter probe is reaped before media drain completes');
    assert.equal(await pending, false);
    report.cases.push({ kind: 'filter-capability', child: filterChild, childReapedAtExit: true,
      faultInjection: 'capability-call executable performs a slow real FFmpeg decode; it returns no successful capability metadata' });
    console.log('PASS filter-capability: actual child reaped before drain completes');
  } finally {
    if (filterChild && alive(filterChild.pid)) process.kill(filterChild.pid, 'SIGKILL');
    if (originalFfmpeg === undefined) delete process.env.CREATIVE_STUDIO_FFMPEG;
    else process.env.CREATIVE_STUDIO_FFMPEG = originalFfmpeg;
  }
} finally {
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
  fs.rmSync(directory, { recursive: true, force: true });
}
