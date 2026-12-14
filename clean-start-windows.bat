@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo ==========================================================
echo   CLEAN START - deletes ALL demo data (a backup is kept)
echo   بدء نظيف - يحذف كل البيانات التجريبية (مع حفظ نسخة احتياطية)
echo ==========================================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it from https://nodejs.org
  pause
  exit /b 1
)
set /p OK=Type Y then Enter to continue / اكتب Y ثم Enter للمتابعة: 
if /i not "%OK%"=="Y" (
  echo Cancelled. Nothing was changed.
  pause
  exit /b 0
)
rem Stop the system if it is running (only Node.js processes on port 3000).
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /c:":3000 "') do (
  tasklist /fi "PID eq %%p" /nh 2>nul | findstr /i "node.exe" >nul && taskkill /f /pid %%p >nul 2>nul
)
timeout /t 1 /nobreak >nul
if not exist "node_modules\@anthropic-ai\sdk" call npm install
:askpw
echo.
echo Choose the password for the admin account (8+ letters and numbers).
echo اختر كلمة مرور لحساب المدير admin (8 أحرف أو أرقام على الأقل، بالإنجليزي).
set "ADMIN_PASSWORD="
set /p ADMIN_PASSWORD=Password / كلمة المرور: 
node --disable-warning=ExperimentalWarning server/db/fresh.js
if errorlevel 1 goto askpw
set "ADMIN_PASSWORD="
echo.
echo ==========================================================
echo   Done. User: admin   Password: the one you just chose
echo   تم. المستخدم: admin   كلمة المرور: التي اخترتها الآن
echo ==========================================================
echo.
pause
call "%~dp0start-windows.bat"
