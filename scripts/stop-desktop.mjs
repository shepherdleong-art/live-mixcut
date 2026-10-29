import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const root = process.env.LIVE_MIXCUT_DATA_ROOT || process.env.CREATIVE_STUDIO_DATA_ROOT
  || path.join(os.homedir(), 'Library', 'Application Support', 'LiveMixcut');
const file = path.join(root, 'storage', 'run', 'electron-service.json');
if (!fs.existsSync(file)) { console.log('实拍混剪桌面服务未运行。'); process.exit(0); }
const state = JSON.parse(fs.readFileSync(file,'utf8'));
const url = new URL(state.origin);
if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !state.instanceId) throw new Error('桌面服务状态无效');
const response = await fetch(new URL('/api/desktop/health',url), { signal: AbortSignal.timeout(3000) });
const health = await response.json();
if (!response.ok || health.instanceId !== state.instanceId) throw new Error('桌面服务身份不一致，未发送停止请求');
await fetch(new URL('/api/shutdown',url), { method:'POST', signal:AbortSignal.timeout(15000) });
console.log('实拍混剪服务已停止。');
