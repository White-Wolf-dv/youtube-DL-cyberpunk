@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo [PulseFetch] Checking Python...
where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Python is not installed or not in PATH.
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [PulseFetch] Creating local virtual environment...
    python -m venv .venv
)

echo [PulseFetch] Ensuring yt-dlp is installed and up to date...
".venv\Scripts\python.exe" -m pip install --upgrade -r requirements.txt --quiet

where ffmpeg >nul 2>nul
if errorlevel 1 (
    echo [WARN] FFmpeg not found in PATH. 1080p+/4K merge and MP3/FLAC/WAV require FFmpeg.
    echo        Install via: winget install Gyan.FFmpeg
)

echo [PulseFetch] Starting companion server on http://127.0.0.1:47821 ...
".venv\Scripts\python.exe" server.py
pause
