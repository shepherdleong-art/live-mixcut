$ErrorActionPreference = 'Stop'
$worktree = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\..\..\..')).Path
if (-not (Test-Path -LiteralPath (Join-Path $worktree 'dist-desktop\main.js'))) {
  throw '请先在仓库根运行 npm run build:desktop 和 npm run build'
}
$ev = Join-Path $worktree 'docs\verification\selling-point-summary-c\after-t12\desktop'
New-Item -ItemType Directory -Force -Path $ev | Out-Null
$root = Join-Path $worktree ('.cache\desktop-check-' + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Force -Path $root | Out-Null
$script:log = @()
function Log($m) { $script:log += $m; Write-Host $m }
$savedRunAsNode = $env:ELECTRON_RUN_AS_NODE
$savedDataRoot = $env:LIVE_MIXCUT_DATA_ROOT
$savedStudioRoot = $env:CREATIVE_STUDIO_DATA_ROOT
$savedPackaging = $env:CREATIVE_STUDIO_PACKAGING_DIR
$savedNode = $env:CREATIVE_STUDIO_NODE
$env:LIVE_MIXCUT_DATA_ROOT = $root
$env:CREATIVE_STUDIO_DATA_ROOT = $root
$env:CREATIVE_STUDIO_PACKAGING_DIR = (Join-Path $worktree 'packaging')
$env:CREATIVE_STUDIO_NODE = (Get-Command node).Source
$electronExe = Join-Path $worktree 'node_modules\electron\dist\electron.exe'
function Start-App() {
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  $p = Start-Process -WindowStyle Hidden -FilePath $electronExe -ArgumentList @('.', ('"--user-data-dir=' + $root + '\profile"')) -WorkingDirectory $worktree `
    -RedirectStandardOutput (Join-Path $root 'electron.out.log') -RedirectStandardError (Join-Path $root 'electron.err.log') -PassThru
  $state = Join-Path $root 'storage\run\electron-service.json'
  $deadline = (Get-Date).AddSeconds(50)
  while ((Get-Date) -lt $deadline) {
    if ($p.HasExited) { throw "electron exited early code=$($p.ExitCode)" }
    if (Test-Path $state) {
      try {
        $s = Get-Content $state -Raw | ConvertFrom-Json
        if ($s.origin) { return @{ proc = $p; origin = $s.origin; state = $state } }
      } catch {}
    }
    Start-Sleep -Milliseconds 400
  }
  throw 'electron service state timeout'
}
try {
  $a = Start-App
  Log "launch1 pid=$($a.proc.Id) origin=$($a.origin)"
  $r = Invoke-WebRequest "$($a.origin)/" -UseBasicParsing -TimeoutSec 20
  Log "http GET / status=$($r.StatusCode) bytes=$($r.RawContentLength)"
  Start-Sleep -Milliseconds 2000
  $ep = Get-Process -Id $a.proc.Id -ErrorAction SilentlyContinue
  Log "window title=[$($ep.MainWindowTitle)] responding=$($ep.Responding)"
  $db = Join-Path $root 'data\workbench.db'
  Log "db exists=$(Test-Path $db) size=$((Get-Item $db).Length)"
  $store = 'K' + [char]0x5E97
  $body = @{ storeCode = $store; productCode = 'DESK12'; editorName = 'desktop-check' } | ConvertTo-Json
  $enc = [System.Text.Encoding]::UTF8.GetBytes($body)
  $proj = Invoke-RestMethod -Uri "$($a.origin)/api/live-mixcut/projects" -Method Post -ContentType 'application/json; charset=utf-8' -Body $enc
  Log "created project=$($proj.project.id) batch=$($proj.project.batchId)"
  $sh = Invoke-RestMethod -Uri "$($a.origin)/api/shutdown" -Method Post -TimeoutSec 20
  Log "shutdown1 stopped=$($sh.stopped) pending=$($sh.pendingTasks)"
  $deadline = (Get-Date).AddSeconds(25)
  while ((Get-Date) -lt $deadline -and (Get-Process -Id $a.proc.Id -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 400 }
  Log "electron1 exited=$(-not (Get-Process -Id $a.proc.Id -ErrorAction SilentlyContinue))"
  Start-Sleep -Seconds 1
  $b = Start-App
  Log "launch2 pid=$($b.proc.Id) origin=$($b.origin)"
  $rp = Invoke-WebRequest "$($b.origin)/" -UseBasicParsing -TimeoutSec 20
  Log "http GET / status=$($rp.StatusCode)"
  $away = Invoke-RestMethod -Uri "$($b.origin)/api/live-mixcut/projects/$($proj.project.id)" -Method Get
  Log "restart project readback id=$($away.project.id) batch=$($away.project.batchId)"
  $sh2 = Invoke-RestMethod -Uri "$($b.origin)/api/shutdown" -Method Post -TimeoutSec 20
  Log "shutdown2 stopped=$($sh2.stopped)"
  if (!$sh.stopped -or !$sh2.stopped -or !$proj.project.id -or !$proj.project.batchId -or
    $away.project.id -ne $proj.project.id -or $away.project.batchId -ne $proj.project.batchId) {
    throw '重启后任务或批次不一致，或服务未正常停止'
  }
  $deadline = (Get-Date).AddSeconds(25)
  while ((Get-Date) -lt $deadline -and (Get-Process -Id $b.proc.Id -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 400 }
  Log "electron2 exited=$(-not (Get-Process -Id $b.proc.Id -ErrorAction SilentlyContinue))"
  Log "state file cleared=$(-not (Test-Path (Join-Path $root 'storage\run\electron-service.json')))"
  $script:log | Set-Content -Path (Join-Path $ev 'launch.log') -Encoding UTF8
  Copy-Item (Join-Path $root 'electron.err.log') (Join-Path $ev 'electron.err.log') -ErrorAction SilentlyContinue
  Copy-Item (Join-Path $root 'electron.out.log') (Join-Path $ev 'electron.out.log') -ErrorAction SilentlyContinue
} catch {
  Log "ERROR: $_"
  $script:log | Set-Content -Path (Join-Path $ev 'launch.log') -Encoding UTF8
  Copy-Item (Join-Path $root 'electron.err.log') (Join-Path $ev 'electron.err.log') -ErrorAction SilentlyContinue
  throw
} finally {
  if ($savedRunAsNode) { $env:ELECTRON_RUN_AS_NODE = $savedRunAsNode }
  $env:LIVE_MIXCUT_DATA_ROOT = $savedDataRoot
  $env:CREATIVE_STUDIO_DATA_ROOT = $savedStudioRoot
  $env:CREATIVE_STUDIO_PACKAGING_DIR = $savedPackaging
  $env:CREATIVE_STUDIO_NODE = $savedNode
}
