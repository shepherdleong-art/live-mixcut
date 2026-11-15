import fs from 'node:fs';
import path from 'node:path';

// 停止本机桌面服务：只停止状态文件与健康检查身份一致的那一个实例。
//
// 数据根只有一个判定入口：与桌面壳、网页启动共用 lib/data-root.ts。
// 它在 Windows 上默认 %APPDATA%\LiveMixcut，在 macOS 上默认
// ~/Library/Application Support/LiveMixcut；启动入口显式设置环境变量时以环境为准。
const { dataRoot } = await import(new URL('../lib/data-root.ts', import.meta.url).href);

try {
  const file = path.join(dataRoot(), 'storage', 'run', 'electron-service.json');

  if (!fs.existsSync(file)) {
    console.log('实拍混剪桌面服务未运行。');
    process.exit(0);
  }

  let state;
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`桌面服务状态文件损坏：${file}`);
  }

  const url = new URL(state.origin);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !state.instanceId) {
    throw new Error('桌面服务状态无效');
  }

  let response;
  try {
    response = await fetch(new URL('/api/desktop/health', url), { signal: AbortSignal.timeout(3000) });
  } catch (error) {
    // 状态文件还在但端口连不上：进程已经退出（崩溃或被强杀）。不删状态文件，
    // 只把原因说清楚；下次启动会重写它。
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`连不上桌面服务（${detail}）。它可能已经退出，请确认窗口已关闭后重试。`);
  }

  const health = await response.json();
  if (!response.ok || health.instanceId !== state.instanceId) {
    throw new Error('桌面服务身份不一致，未发送停止请求');
  }

  await fetch(new URL('/api/shutdown', url), { method: 'POST', signal: AbortSignal.timeout(15000) });
  console.log('实拍混剪服务已停止。');
} catch (error) {
  process.stderr.write(`停止实拍混剪失败：${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
