@echo off
cd /d "%~dp0"
echo Starting LeapC + MediaPipe Sensor Fusion WebSocket Server (ws://127.0.0.1:6437)...
start "LeapC + MediaPipe Fusion Server" py "%~dp0leap_fusion_server.py"
timeout /t 2 /nobreak >nul
if exist "%~dp0web\campfire.html" (
    start "" "%~dp0web\campfire.html"
) else (
    start "" "%~dp0web\index.html"
)
