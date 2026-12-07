// 验收测试用的 Windows 媒体包装器（只在测试进程/测试服务里预载，不进入生产构建）。
//
// POSIX 验收把 `#!/bin/sh` 包装器当作配置的 FFmpeg/FFprobe 可执行文件：包装器
// 仍然 exec 真正的二进制，只额外注入 `-re`、把探测换成实时帧扫描，或让探测失败。
// Windows 不能 spawn shebang 脚本；用 Node 做包装器进程也不可行——Node 会先把
// FFmpeg 形状的参数（`-y`、`-ss`、`-hide_banner`、`-version` 等）当成自己的
// 命令行选项并在预载模块运行前退出（`-v` 甚至会直接打印 Node 版本）。因此这里把
// 同样的故障注入放在 spawn 边界：仍然 spawn 真正的 FFmpeg/FFprobe 二进制（真实
// stderr、真实退出码、真实 PID、真实子进程树），只改写参数。
//
// 服务进程通过 `NODE_OPTIONS=--import <本文件>` 预载；滤镜探测用例在测试进程里
// 直接 import 本文件。行为由 LIVE_MIXCUT_WRAPPER_* 环境变量描述，未配置时完全不
// 干预任何 spawn。
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const GUARD = Symbol.for('live-mixcut.windows-media-wrapper.patched');

function sameBinary(command, target) {
  if (!command || !target) return false;
  return path.resolve(command).toLowerCase() === path.resolve(target).toLowerCase();
}

function rewrite(command, args) {
  const ffmpeg = process.env.LIVE_MIXCUT_WRAPPER_FFMPEG;
  const ffprobe = process.env.LIVE_MIXCUT_WRAPPER_FFPROBE;
  const marker = process.env.LIVE_MIXCUT_WRAPPER_MARKER;
  // 与 POSIX 包装器的 `[ ! -f "$marker" ]` 等价：标记文件出现前，包装器完全透明。
  const active = !marker || fs.existsSync(marker);
  // 二进制版本探测必须原样透传，否则应用无法解析可执行文件。
  if (!active || args.length === 0 || args.includes('-version')) return { command, args };
  if (sameBinary(command, ffprobe)) {
    if ((process.env.LIVE_MIXCUT_WRAPPER_FFPROBE_MODE || 'realtime') === 'fail') {
      // 真实的 FFprobe 进程 + 真实的非零退出码：输入路径故意不存在。
      return { kind: 'ffprobe', command: ffprobe,
        args: ['-v', 'error', '-i', path.join(path.dirname(marker), 'missing-probe-input.mp4')] };
    }
    // 真实 FFprobe 解码真实媒体帧，`realtime` 让扫描慢到可观察。Windows 盘符里的
    // `:` 必须按 filtergraph 规则转义，路径统一成正斜杠。
    const file = path.resolve(args.at(-1)).replaceAll('\\', '/').replaceAll(':', '\\:');
    return { kind: 'ffprobe', command: ffprobe,
      args: ['-v', 'error', '-count_frames', '-f', 'lavfi', '-i', `movie='${file}',realtime`,
        '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'json'] };
  }
  if (sameBinary(command, ffmpeg)) {
    const mode = process.env.LIVE_MIXCUT_WRAPPER_FFMPEG_MODE || 'realtime';
    if (mode === 'filter') {
      // 公开滤镜能力探测的慢速真实解码：只证明进程所有权，不当作能力检测成功。
      return { kind: 'ffmpeg', command: ffmpeg,
        args: ['-re', '-i', process.env.LIVE_MIXCUT_WRAPPER_SOURCE, '-f', 'null', '-'] };
    }
    if (mode === 'realtime-null') {
      return { kind: 'ffmpeg', command: ffmpeg, args: ['-re', ...args, '-f', 'null', '-'] };
    }
    if (mode === 'verbose') {
      // 成功回退用例：真实 FFmpeg 输出详细诊断（Duration 只在早期日志里出现）。
      return { kind: 'ffmpeg', command: ffmpeg, args: ['-loglevel', 'debug', '-debug_ts', ...args] };
    }
    return { kind: 'ffmpeg', command: ffmpeg, args: ['-re', ...args] };
  }
  return { command, args };
}

function record(kind, pid) {
  const file = process.env.LIVE_MIXCUT_WRAPPER_PIDS;
  if (!file || !Number.isInteger(pid) || pid <= 0) return;
  fs.appendFileSync(file, `${kind} ${pid}\n`);
}

if (process.platform === 'win32' && !globalThis[GUARD]) {
  globalThis[GUARD] = true;
  const original = childProcess.spawn;
  // 只包一层；仍调用真正的 child_process.spawn，返回值/事件/退出码完全不变。
  childProcess.spawn = function patchedSpawn(command, args, options) {
    const normalized = Array.isArray(args) ? args : [];
    const nextOptions = Array.isArray(args) ? options : args;
    const rewritten = rewrite(command, normalized);
    const child = original.call(this, rewritten.command, rewritten.args, nextOptions);
    if (rewritten.kind) record(rewritten.kind, child.pid);
    return child;
  };
  // lib 代码用 ESM 具名导入 `spawn`；同步内置模块的 ESM 绑定才会看到补丁。
  syncBuiltinESMExports();
}
