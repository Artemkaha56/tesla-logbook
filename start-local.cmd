@echo off
rem Tesla Logbook: opens the app on this computer (local mode, or your Supabase if web\config.js is filled in).
cd /d "%~dp0web"
where node >nul 2>nul
if %errorlevel%==0 (
  start "" cmd /c "timeout /t 3 >nul & start http://localhost:5173"
  npx --yes http-server . -p 5173 -c-1
  goto :eof
)
where python >nul 2>nul
if %errorlevel%==0 (
  start "" cmd /c "timeout /t 2 >nul & start http://localhost:5173"
  python -m http.server 5173
  goto :eof
)
echo Node.js or Python is needed to run the app locally.
pause
