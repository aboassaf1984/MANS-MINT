@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js is not installed. Install it from https://nodejs.org then run this file again.
  echo Node.js غير مثبت. ثبته من nodejs.org ثم شغل هذا الملف مرة اخرى
  start https://nodejs.org
  pause
  exit /b 1
)
if not exist "node_modules\@anthropic-ai\sdk" (
  echo Installing libraries...
  call npm install
)
if not exist "data\maintenance.db" (
  echo Creating demo data...
  call npm run seed
)
echo.
echo ==========================================================
echo   http://localhost:3000     user: admin   password: Passw0rd!
echo   Keep this window open. Close it to stop the system.
echo   اترك هذه النافذة مفتوحة. اغلقها لايقاف النظام
echo ==========================================================
start "" http://localhost:3000
call npm start
pause
