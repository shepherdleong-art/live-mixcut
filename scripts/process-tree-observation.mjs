// 验收测试的跨平台进程树观察。
//
// POSIX 继续用 `/bin/ps -axo pid=,ppid=,command=`；Windows 没有等价的 ps，
// `tasklist /FO CSV` 又不带父进程和命令行，所以用 `wmic process ... /format:csv`
// 取 ProcessId/ParentProcessId/CommandLine。WMIC 在新版 Windows 上被移除，
// 因此失败时退回 PowerShell CIM（`Get-CimInstance Win32_Process`）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

/** 进程是否仍然存活；与 POSIX `kill -0` 语义一致。 */
export function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

/** 返回 `{ pid, ppid, command }` 列表，字段与 `ps -axo pid=,ppid=,command=` 对齐。 */
export function listProcessTree() {
  return process.platform === 'win32' ? windowsProcessTree() : posixProcessTree();
}

function posixProcessTree() {
  const result = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split('\n').map(line => line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
}

function windowsProcessTree() {
  const wmic = spawnSync('wmic', ['process', 'get', 'ProcessId,ParentProcessId,CommandLine', '/format:csv'],
    { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  if (wmic.status === 0) return parseWmicCsv(wmic.stdout);
  const cim = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress'],
  { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  assert.equal(cim.status, 0, `wmic failed: ${wmic.stderr}; CIM failed: ${cim.stderr}`);
  const parsed = JSON.parse(cim.stdout || '[]');
  return (Array.isArray(parsed) ? parsed : [parsed]).map(item => ({
    pid: Number(item.ProcessId), ppid: Number(item.ParentProcessId), command: String(item.CommandLine ?? ''),
  })).filter(entry => Number.isInteger(entry.pid));
}

// WMIC 的 CSV 只在字段含双引号时才加引号，命令行里的逗号不会被转义；所以不能
// 简单按逗号切分。固定列顺序是 `Node,CommandLine,ParentProcessId,ProcessId`，
// 最后两列（父/子 PID）一定是纯数字，从右边解析即可。非 ASCII 路径可能按控制台
// 代码页变成乱码，但本文件只匹配 ASCII 子串。
function parseWmicCsv(text) {
  const rows = text.split(/\r?\n/).filter(line => line.trim().length > 0);
  assert(rows.length > 0, 'wmic process listing is empty');
  const header = rows[0].split(',').map(cell => cell.trim().toLowerCase());
  assert.equal(header.at(-2), 'parentprocessid', `unexpected wmic header: ${rows[0]}`);
  assert.equal(header.at(-1), 'processid', `unexpected wmic header: ${rows[0]}`);
  return rows.slice(1).flatMap(row => {
    const pidComma = row.lastIndexOf(',');
    const ppidComma = row.lastIndexOf(',', pidComma - 1);
    const nodeComma = row.indexOf(',');
    if (pidComma <= ppidComma || ppidComma <= nodeComma) return [];
    const pid = Number(row.slice(pidComma + 1));
    const ppid = Number(row.slice(ppidComma + 1, pidComma));
    if (!Number.isInteger(pid)) return [];
    const commandCell = row.slice(nodeComma + 1, ppidComma);
    const command = commandCell.startsWith('"') && commandCell.endsWith('"')
      ? commandCell.slice(1, -1).replaceAll('""', '"')
      : commandCell;
    return [{ pid, ppid, command }];
  });
}
