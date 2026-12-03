@echo off
setlocal
cd /d "%~dp0"
node -e "if (Number(process.versions.node.split('.')[0]) < 24) process.exit(1)" >nul 2>&1
if errorlevel 1 (
  echo This app needs Node.js 24 or newer. Install it from https://nodejs.org/
  pause
  exit /b 1
)
if not exist "node_modules\teleproto\package.json" (
  call npm ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 (
    echo Dependency installation failed.
    pause
    exit /b 1
  )
)
rem the server opens the browser after it starts -jedcx
node server.mjs --open
if errorlevel 1 pause


