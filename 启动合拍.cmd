@echo off
setlocal
cd /d "%~dp0"
node -e "if(Number(process.versions.node.split('.')[0])<22) process.exit(1)"
if errorlevel 1 (
  echo Please install Node.js 22 or newer.
  pause
  exit /b 1
)
if not exist "scripts\netease\node_modules\yun-playlist-downloader\dist\index.js" goto setup
if exist "scripts\netease\node_modules\NeteaseCloudMusicApi\main.js" goto launch
:setup
echo Installing playlist support...
call npm.cmd ci --prefix scripts\netease --no-audit --no-fund --ignore-scripts
if errorlevel 1 (
  echo Setup failed. Local files and public playlist parsing are still available.
)
:launch
node scripts\serve.mjs --open
if errorlevel 1 pause
