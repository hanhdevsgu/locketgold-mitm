@echo off
setlocal
cd /d "%~dp0"
title Deploy LocketGold MITM to Fly.io (24/7 Cloud)

where flyctl >nul 2>&1
if errorlevel 1 (
  echo [1/5] Dang cai dat Fly.io CLI ^(flyctl^)...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "iwr https://fly.io/install.ps1 -useb | iex"
  set "PATH=%USERPROFILE%\.fly\bin;%PATH%"
)

echo [2/5] Kiem tra dang nhap Fly.io...
flyctl auth whoami >nul 2>&1
if errorlevel 1 (
  flyctl auth login
  if errorlevel 1 (
    echo Dang nhap Fly.io that bai.
    pause
    exit /b 1
  )
)

echo [3/5] Tao app tren Fly.io ^(neu chua co^)...
flyctl apps create locketgold-mitm 2>nul

echo [4/5] Nap Root CA key/cert vao Fly Secrets ^(khop 100%% voi Vercel^)...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$k=[Convert]::ToBase64String([IO.File]::ReadAllBytes('locketgold-data\ca.key.pem'));" ^
  "$c=[Convert]::ToBase64String([IO.File]::ReadAllBytes('locketgold-data\ca.crt.pem'));" ^
  "& flyctl secrets set LOCKETGOLD_CA_KEY_B64=$k LOCKETGOLD_CA_PEM_B64=$c --stage"

echo [5/5] Deploy len Fly.io + cap IPv4 rieng cho cong 443...
flyctl deploy --ha=false
flyctl ips allocate-v4 --yes 2>nul
echo.
echo === DANH SACH IP FLY.IO (lay IPv4 nay gan vao LOCKETGOLD_MITM_IP tren Vercel) ===
flyctl ips list
echo.
pause
