@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo ==========================================================
echo   RESET A PASSWORD (forgotten password)
echo   استعادة كلمة المرور (عند نسيانها)
echo ==========================================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it from https://nodejs.org
  pause
  exit /b 1
)
rem Stop the system if it is running (only Node.js processes on port 3000); this also clears login lockouts.
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /c:":3000 "') do (
  tasklist /fi "PID eq %%p" /nh 2>nul | findstr /i "node.exe" >nul && taskkill /f /pid %%p >nul 2>nul
)
timeout /t 1 /nobreak >nul
set "RESET_USERNAME="
set /p RESET_USERNAME=Username - press Enter for admin / اسم المستخدم - اضغط Enter لـ admin: 
if "%RESET_USERNAME%"=="" set "RESET_USERNAME=admin"
:askpw
set "NEW_PASSWORD="
set /p NEW_PASSWORD=New password, 8+ English letters/numbers / كلمة المرور الجديدة (8 أحرف أو أرقام بالإنجليزي): 
node --disable-warning=ExperimentalWarning server/db/reset-password.js
if errorlevel 1 goto askpw
set "NEW_PASSWORD="
echo.
pause
call "%~dp0start-windows.bat"
