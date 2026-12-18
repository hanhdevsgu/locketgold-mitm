@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
title LocketGold Auto

set "NODE_EXE="
where node >nul 2>nul
if %errorlevel%==0 set "NODE_EXE=node"

if not defined NODE_EXE (
  if exist "%LOCALAPPDATA%\locketgold\node\node.exe" set "NODE_EXE=%LOCALAPPDATA%\locketgold\node\node.exe"
)

if not defined NODE_EXE (
  echo Chua co Node tren may. Dang tai Node 22 portable vao %LOCALAPPDATA%\locketgold ...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $d=Join-Path $env:LOCALAPPDATA 'locketgold'; New-Item -ItemType Directory -Force -Path $d | Out-Null; $nodeDir=Join-Path $d 'node'; if(-not (Test-Path (Join-Path $nodeDir 'node.exe'))){ $zip=Join-Path $d 'node.zip'; Invoke-WebRequest -Uri 'https://nodejs.org/dist/v22.11.0/node-v22.11.0-win-x64.zip' -OutFile $zip -UseBasicParsing; Expand-Archive -Path $zip -DestinationPath $d -Force; if(Test-Path $nodeDir){ Remove-Item $nodeDir -Recurse -Force }; Rename-Item -Path (Join-Path $d 'node-v22.11.0-win-x64') -NewName 'node' -Force }"
  if exist "%LOCALAPPDATA%\locketgold\node\node.exe" set "NODE_EXE=%LOCALAPPDATA%\locketgold\node\node.exe"
)

if not defined NODE_EXE (
  echo Khong tim thay hoac tai duoc Node. Cai Node LTS tu https://nodejs.org roi chay lai file nay.
  pause
  exit /b 1
)

echo Dang chay LocketGold bang: %NODE_EXE%
echo Giu cua so nay mo. Bam Ctrl+C de tat.
echo.
"%NODE_EXE%" "%~dp0locketgold.mjs" %*
echo.
pause