@echo off
title Targitrage auto-update setup
set "TT_SELF=%~f0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:TT_SELF); $i=$t.IndexOf('#PS'+'START'); & ([scriptblock]::Create($t.Substring($i)))"
exit /b
#PSSTART
$ErrorActionPreference = 'Stop'
$base = 'https://raw.githubusercontent.com/yougotadeal2025/targitrage/main/ext'
$home2 = Join-Path $env:LOCALAPPDATA 'TargitrageUpdater'
Write-Host ''
Write-Host '  Targitrage auto-update setup' -ForegroundColor Green
Write-Host ''
try {
  # where is Targitrage on this computer?
  Write-Host '  Looking for your Targitrage folder...'
  $found = @()
  foreach ($root in @("$env:USERPROFILE\Downloads", "$env:USERPROFILE\Desktop", "$env:USERPROFILE\Documents", "$env:USERPROFILE\OneDrive\Desktop", "$env:USERPROFILE\OneDrive\Documents")) {
    if (-not (Test-Path -LiteralPath $root)) { continue }
    Get-ChildItem -LiteralPath $root -Filter manifest.json -Recurse -Depth 4 -File -ErrorAction SilentlyContinue | ForEach-Object {
      try {
        $m = Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($m.name -like 'Targitrage*' -and $m.manifest_version -eq 3 -and (Test-Path -LiteralPath (Join-Path $_.DirectoryName 'self-update.js'))) {
          $found += [pscustomobject]@{ Dir = $_.DirectoryName; Ver = $m.version }
        }
      } catch {}
    }
  }
  $found = @($found | Sort-Object Dir -Unique)
  $dir = $null
  if ($found.Count -eq 1) { $dir = $found[0].Dir }
  elseif ($found.Count -gt 1) {
    Write-Host ''
    Write-Host '  More than one Targitrage folder is here. Which one does Chrome use?' -ForegroundColor Yellow
    Write-Host '  (chrome://extensions > Targitrage > Details > "Loaded from")'
    for ($i = 0; $i -lt $found.Count; $i++) { Write-Host ("   {0}. {1}   (version {2})" -f ($i + 1), $found[$i].Dir, $found[$i].Ver) }
    $n = Read-Host '  Type its number'
    if ($n -match '^\d+$' -and [int]$n -ge 1 -and [int]$n -le $found.Count) { $dir = $found[[int]$n - 1].Dir }
  }
  if (-not $dir) {
    Write-Host '  Paste the folder Chrome loads Targitrage from (chrome://extensions > Details > "Loaded from"):'
    $dir = (Read-Host '  Folder').Trim().Trim('"')
  }
  if (-not (Test-Path -LiteralPath (Join-Path $dir 'manifest.json'))) { throw "No Targitrage in: $dir" }

  New-Item -ItemType Directory -Force -Path $home2 | Out-Null
  Set-Content -LiteralPath (Join-Path $home2 'folder.txt') -Value $dir -Encoding UTF8

  $upd = @'
# Targitrage auto-update: gets a newer version from GitHub into the same folder. Runs every 15 minutes.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$base = '__BASE__'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path $here 'log.txt'
function Say($t) {
  $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $t
  $old = @(); if (Test-Path -LiteralPath $log) { $old = @(Get-Content -LiteralPath $log -Tail 200) }
  Set-Content -LiteralPath $log -Value ($old + $line) -Encoding UTF8
}
$tmp = Join-Path $here 'tmp'
try {
  $dir = (Get-Content -LiteralPath (Join-Path $here 'folder.txt') -Raw -Encoding UTF8).Trim()
  $mf = Join-Path $dir 'manifest.json'
  if (-not (Test-Path -LiteralPath $mf)) { throw "Targitrage folder not found: $dir" }
  $have = [version]((Get-Content -LiteralPath $mf -Raw -Encoding UTF8 | ConvertFrom-Json).version)
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $v = Invoke-RestMethod -UseBasicParsing -Uri ($base + '/version.json?t=' + [DateTime]::UtcNow.Ticks)
  if ($v -is [string]) { $v = $v.TrimStart([char]0xFEFF) | ConvertFrom-Json }
  $new = [version]$v.version
  if ($new -le $have) { exit 0 }
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  $zip = Join-Path $tmp 't.zip'
  Invoke-WebRequest -UseBasicParsing -Uri ($base + '/' + $v.file + '?t=' + [DateTime]::UtcNow.Ticks) -OutFile $zip
  if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $v.sha256) { throw 'Download was not complete; trying again later' }
  $x = Join-Path $tmp 'x'
  Expand-Archive -LiteralPath $zip -DestinationPath $x -Force
  $m = Get-Content -LiteralPath (Join-Path $x 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($m.name -notlike 'Targitrage*' -or [version]$m.version -ne $new) { throw 'Not the version expected' }
  # everything first, manifest.json last: Targitrage reloads itself when the version there changes.
  # computer.json (this computer's own settings) is never touched, and nothing is deleted.
  foreach ($f in Get-ChildItem -LiteralPath $x -Recurse -File) {
    $rel = $f.FullName.Substring($x.Length).TrimStart('\', '/')
    if ($rel -eq 'manifest.json' -or $rel -eq 'computer.json') { continue }
    $to = Join-Path $dir $rel
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null
    Copy-Item -LiteralPath $f.FullName -Destination $to -Force
  }
  Copy-Item -LiteralPath (Join-Path $x 'manifest.json') -Destination $mf -Force
  Say "Updated $have to $new"
} catch {
  Say ('Not updated: ' + $_.Exception.Message)
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
'@
  Set-Content -LiteralPath (Join-Path $home2 'update.ps1') -Value ($upd.Replace('__BASE__', $base)) -Encoding UTF8
  $vbs = 'CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -File ""' + (Join-Path $home2 'update.ps1') + '""", 0, False'
  Set-Content -LiteralPath (Join-Path $home2 'run.vbs') -Value $vbs -Encoding Unicode

  $act = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('//B //Nologo "' + (Join-Path $home2 'run.vbs') + '"')
  $trg = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 15)
  $set = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
  Register-ScheduledTask -TaskName 'Targitrage auto-update' -Action $act -Trigger $trg -Settings $set -Description 'Keeps the Targitrage extension up to date from GitHub.' -Force | Out-Null

  Write-Host "  Folder: $dir"
  Write-Host '  Checking for a new version now...'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $home2 'update.ps1')
  $ver = (Get-Content -LiteralPath (Join-Path $dir 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
  $last = Join-Path $home2 'log.txt'
  if (Test-Path -LiteralPath $last) { Write-Host ('  ' + (Get-Content -LiteralPath $last -Tail 1)) }
  Write-Host ''
  Write-Host "  Done. Targitrage here is version $ver, and it will update by itself from now on." -ForegroundColor Green
  Write-Host '  To turn it off: Task Scheduler > "Targitrage auto-update" > Disable.'
} catch {
  Write-Host ''
  Write-Host ('  Something went wrong: ' + $_.Exception.Message) -ForegroundColor Red
  Write-Host '  Send a photo of this window to Claude.'
}
Write-Host ''
Read-Host '  Press Enter to close' | Out-Null
