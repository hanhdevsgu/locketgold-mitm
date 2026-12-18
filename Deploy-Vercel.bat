@echo off
setlocal
cd /d "%~dp0"
title Deploy LocketGold to Vercel

echo [1/4] Kiem tra Serverless App (api/index.mjs --selftest)...
node "%~dp0api\index.mjs" --selftest
if errorlevel 1 (
  echo Selftest that bai. Dung deploy.
  pause
  exit /b 1
)

echo.
echo [2/4] Dong goi Vercel Build Output API v3 (.vercel/output, zero symlink)...
node "%~dp0build-vercel.mjs"
if errorlevel 1 (
  echo Dong goi that bai.
  pause
  exit /b 1
)

echo.
echo [3/4] Xuat thong tin CA ^& IP hien tai...
node "%~dp0export-vercel-env.mjs"

echo.
echo [4/4] Deploy len Vercel (--prebuilt --prod)...
call npx --yes vercel deploy --prebuilt --prod
echo.
pause
