// 不依赖生产构建的测试运行器：每个测试用独立临时数据根，单个超时 4 分钟。
// 用法：
//   node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-*.test.ts   # 跑指定测试，全过才退出 0
//   node scripts/live-mixcut-port/run-tests.mjs --all                          # 全部 .test.ts
//   node scripts/live-mixcut-port/run-tests.mjs --all-built                    # 全部 .test.mjs（需先 npm run build）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const files = args[0] === '--all'
  ? fs.readdirSync('scripts').filter(name => name.endsWith('.test.ts')).sort().map(name => `scripts/${name}`)
  : args[0] === '--all-built'
    ? fs.readdirSync('scripts').filter(name => name.endsWith('.test.mjs')).sort().map(name => `scripts/${name}`)
    : args;
if (!files.length) { console.error('没有要跑的测试'); process.exit(1); }

const results = [];
for (const file of files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-test-'));
  const started = Date.now();
  const testEnv = { ...process.env, CREATIVE_STUDIO_DATA_ROOT: root };
  delete testEnv.LIVE_MIXCUT_DATA_ROOT;
  const run = spawnSync(process.execPath, [file], {
    env: testEnv,
    encoding: 'utf8', timeout: 240_000, maxBuffer: 64 * 1024 * 1024,
  });
  fs.rmSync(root, { recursive: true, force: true });
  const passed = run.status === 0;
  const name = path.basename(file);
  results.push({ name, passed, seconds: Math.round((Date.now() - started) / 1000),
    tail: passed ? '' : `${run.error ? `${run.error.message}\n` : ''}${(run.stderr || run.stdout || '').trim().split('\n').slice(-12).join('\n')}` });
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name} ${results.at(-1).seconds}s`);
}

const failed = results.filter(item => !item.passed);
for (const item of failed) console.log(`\n--- ${item.name}\n${item.tail}`);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);
