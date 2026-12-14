@echo off
cd /d "%~dp0"
tasklist /FI "IMAGENAME eq Ultraleap-Tracking-WS.exe" 2>NUL | find /I /N "Ultraleap-Tracking-WS.exe">NUL
if "%ERRORLEVEL%"=="1" (
    start "Ultraleap WS Bridge" /D "%~dp0bin" "%~dp0bin\Ultraleap-Tracking-WS.exe"
    timeout /t 2 /nobreak >nul
)
if exist "%~dp0web\campfire.html" (
    start "" "%~dp0web\campfire.html"
) else (
    start "" "%~dp0web\index.html"
)