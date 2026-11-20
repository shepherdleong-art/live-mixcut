/**
 * 数据根可用性判定：桌面入口在启动前用它把「盘没插」翻译成一句能照做的话。
 * 只用临时目录和链接，不起数据库、不碰真实数据根。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataRootUnavailableReason } from '../lib/data-root.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'data-root-guard-'));
const link = (name: string, target: string): string => {
  const file = path.join(scratch, name);
  fs.symlinkSync(target, file, process.platform === 'win32' ? 'junction' : 'dir');
  return file;
};

try {
  // 首次使用：整条路径都不存在，应该放行，让应用按需创建。
  assert.equal(
    dataRootUnavailableReason(path.join(scratch, 'fresh')),
    null,
    '不存在的路径是首次使用，不算不可用',
  );

  // 正常可写目录：放行。
  const writable = path.join(scratch, 'writable');
  fs.mkdirSync(writable);
  assert.equal(dataRootUnavailableReason(writable), null, '可写目录必须放行');

  // 有效链接（数据根链到移动硬盘，盘插着）：按目标判断，放行。
  assert.equal(
    dataRootUnavailableReason(link('good-link', writable)),
    null,
    '能解析的链接要按目标目录判断',
  );

  // 悬空链接（盘拔了）：这是「点了没反应」的根因，必须给出可操作提示。
  const dangling = dataRootUnavailableReason(link('dangling', '/Volumes/NoSuchDisk/LiveMixcut'));
  assert.match(String(dangling), /没有挂载/, '悬空链接要说是磁盘没挂载');
  assert.match(String(dangling), /NoSuchDisk/, '提示要带上链接指向的目标');

  // 悬空的不只是数据根本身，而是上面某一级（盘符目录没挂上）时也要认出来。
  const volumeLink = link('volume', '/Volumes/NoSuchDisk');
  assert.match(
    String(dataRootUnavailableReason(path.join(volumeLink, 'LiveMixcut'))),
    /没有挂载/,
    '上级目录是悬空链接时同样要提示磁盘没挂载',
  );

  // 路径是个文件：不是目录。
  const file = path.join(scratch, 'file');
  fs.writeFileSync(file, 'x');
  assert.match(String(dataRootUnavailableReason(file)), /不是目录/, '文件路径要说是「不是目录」');

  // 只读目录：不可写。
  const readonly = path.join(scratch, 'readonly');
  fs.mkdirSync(readonly, { mode: 0o500 });
  try {
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      assert.match(
        String(dataRootUnavailableReason(readonly)),
        /不可写/,
        '只读目录要说是「不可写」',
      );
    }
  } finally {
    fs.chmodSync(readonly, 0o700);
  }

  console.log('data-root guard: all cases pass');
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
