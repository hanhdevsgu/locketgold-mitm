# LocketGold start-all: server MITM (8787/443) + Photobooth local (8099)
# Chay: chuot phai -> Run with PowerShell, hoac double-click locketgold-start.bat
$ErrorActionPreference = 'SilentlyContinue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = Join-Path $env:LOCALAPPDATA 'locketgold\node\node.exe'
if (-not (Test-Path $node)) { $node = 'node' }

# 1) Tat instance cu (chi node cua locketgold.mjs / photobooth-local.mjs)
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'locketgold\.mjs|photobooth-local\.mjs' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep -Milliseconds 600

# 2) Bat server chinh (DoH + MITM + RC/RevenueCat/Locket patch)
$p1 = Start-Process -FilePath $node -ArgumentList 'locketgold.mjs' -WorkingDirectory $here -RedirectStandardOutput (Join-Path $here 'locketgold-log.txt') -RedirectStandardError (Join-Path $here 'locketgold-err.txt') -WindowStyle Hidden -PassThru
# 3) Bat Photobooth local (proxy + cache + mo khoa Gold)
$p2 = Start-Process -FilePath $node -ArgumentList 'photobooth-local.mjs' -WorkingDirectory $here -RedirectStandardOutput (Join-Path $here 'photobooth-local.log') -RedirectStandardError (Join-Path $here 'photobooth-local.err') -WindowStyle Hidden -PassThru
Start-Sleep -Seconds 3

Write-Host ""
Write-Host "LocketGold server  PID $($p1.Id)  -> http://127.0.0.1:8787  (DoH/TLS :443)" -ForegroundColor Yellow
Write-Host "Photobooth local   PID $($p2.Id)  -> http://127.0.0.1:8099/photobooth  (LAN: http://<ip-PC>:8099/photobooth)" -ForegroundColor Yellow
try {
  $s = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/status' -TimeoutSec 5
  Write-Host ("ip: {0} | patch: rc={1} locket={2} cfg={3} | authorized: {4}" -f $s.ip, $s.patch.rc, $s.patch.locket, $s.patch.cfg, ($s.authorized_clients -join ',')) -ForegroundColor Green
} catch { Write-Host "khong doc duoc /api/status: $($_.Exception.Message)" -ForegroundColor Red }
try {
  $v = Invoke-RestMethod -Uri 'http://127.0.0.1:8099/api/photobooth/verify' -Method Post -ContentType 'application/json' -Body '{"username":"tdat1601"}' -TimeoutSec 5
  Write-Host ("photobooth verify: unlocked={0} username={1}" -f $v.unlocked, $v.username) -ForegroundColor Green
} catch { Write-Host "photobooth chua san sang: $($_.Exception.Message)" -ForegroundColor Red }
