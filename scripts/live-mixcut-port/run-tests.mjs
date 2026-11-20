// 不依赖生产构建的测试运行器：每个测试用独立临时数据根，默认单项超时 5 分钟。
// 用法：
//   node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-*.test.ts   # 跑指定测试，全过才退出 0
//   node scripts/live-mixcut-port/run-tests.mjs --all                          # 全部 .test.ts
//   node scripts/live-mixcut-port/run-tests.mjs --all-built                    # 全部 .test.mjs（需先 npm run build）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Windows：删除临时数据根前关闭懒打开的全局 SQLite 连接，避免收尾 EBUSY
// 把已经通过的断言伪装成失败。只影响测试子进程，不进入生产构建。
const windowsTeardown = pathToFileURL(path.resolve('scripts/runtime/test-windows-teardown.mjs')).href;

const args = process.argv.slice(2);
const files = args[0] === '--all'
  ? fs.readdirSync('scripts').filter(name => name.endsWith('.test.ts')).sort().map(name => `scripts/${name}`)
  : args[0] === '--all-built'
    ? fs.readdirSync('scripts').filter(name => name.endsWith('.test.mjs')).sort().map(name => `scripts/${name}`)
    : args;
if (!files.length) { console.error('没有要跑的测试'); process.exit(1); }

// 这两项分别需要真实多次成片渲染、300 条媒体导入和限流恢复等待。
// 素材分析自身的 120 秒性能断言仍由用例独立计时。
const longRunningTests = new Set(['live-mixcut-narration-stage.test.ts', 'live-mixcut-material-analysis-concurrency.test.ts']);
const results = [];
for (const file of files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-test-'));
  const started = Date.now();
  const name = path.basename(file);
  const testEnv = { ...process.env, CREATIVE_STUDIO_DATA_ROOT: root };
  delete testEnv.LIVE_MIXCUT_DATA_ROOT;
  const run = spawnSync(process.execPath, ['--import', windowsTeardown, file], {
    env: testEnv,
    timeout: longRunningTests.has(name) ? 600_000 : 300_000,
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  fs.rmSync(root, { recursive: true, force: true });
  const passed = run.status === 0;
  results.push({ name, passed, seconds: Math.round((Date.now() - started) / 1000),
    tail: passed ? '' : `${run.error ? `${run.error.message}\n` : ''}${(run.stderr || run.stdout || '').trim().split('\n').slice(-12).join('\n')}` });
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name} ${results.at(-1).seconds}s`);
}

const failed = results.filter(item => !item.passed);
for (const item of failed) console.log(`\n--- ${item.name}\n${item.tail}`);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);
