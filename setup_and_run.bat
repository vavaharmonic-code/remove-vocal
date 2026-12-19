@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul 2>&1
title Remove Vocal - Setup ^& Launch

cd /d "%~dp0"

echo.
echo ========================================================
echo   Remove Vocal - Local Server Setup ^& Launcher
echo ========================================================
echo.

REM ---------------------------------------------------------
REM 1. Find Python (ignore the empty Microsoft Store alias)
REM ---------------------------------------------------------
set "PYTHON_CMD="
where py >nul 2>&1 && (
    py -3 -c "import sys; print(sys.version)" >nul 2>&1 && set "PYTHON_CMD=py -3"
)
if not defined PYTHON_CMD (
    where python >nul 2>&1 && (
        python -c "import sys; print(sys.version)" >nul 2>&1 && set "PYTHON_CMD=python"
    )
)

if not defined PYTHON_CMD (
    echo [ERROR] Python 3.10+ was not found on this PC.
    echo.
    echo Install Python via winget or python.org:
    echo   winget install Python.Python.3.11
    echo   Check "Add Python to PATH" during install.
    echo.
    pause
    exit /b 1
)

for /f "delims=" %%v in ('%PYTHON_CMD% -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')"') do set "PY_VER=%%v"
echo [OK] Python %PY_VER% found (%PYTHON_CMD%).

REM ---------------------------------------------------------
REM 2. Verify FFmpeg is installed and in PATH
REM ---------------------------------------------------------
where ffmpeg >nul 2>&1
if errorlevel 1 (
    echo.
    echo [ERROR] FFmpeg was not found in PATH.
    echo FFmpeg is required to encode separated audio to 320kbps MP3.
    echo.
    echo Install it in a new Administrator/PowerShell window:
    echo   winget install Gyan.FFmpeg
    echo Then close and re-run setup_and_run.bat.
    echo.
    pause
    exit /b 1
)
echo [OK] FFmpeg found in PATH.

REM ---------------------------------------------------------
REM 3. Create / Activate virtual environment (.venv)
REM ---------------------------------------------------------
if not exist ".venv\Scripts\python.exe" (
    echo.
    echo [STEP] Creating Python virtual environment in .venv...
    %PYTHON_CMD% -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Failed to create virtual environment.
        pause
        exit /b 1
    )
)

call ".venv\Scripts\activate.bat"
if errorlevel 1 (
    echo [ERROR] Failed to activate .venv.
    pause
    exit /b 1
)
echo [OK] Virtual environment active.

REM ---------------------------------------------------------
REM 4. Install dependencies (CPU PyTorch + Demucs + FastAPI)
REM ---------------------------------------------------------
if not exist ".venv\.deps_installed" (
    echo.
    echo [STEP] Upgrading pip...
    python -m pip install --upgrade pip

    echo.
    echo [STEP] Installing CPU-only PyTorch and Torchaudio ^(faster ^& smaller^)...
    pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu
    if errorlevel 1 (
        echo [WARN] CPU wheel index failed; falling back to default PyPI torch...
        pip install torch torchaudio
    )

    echo.
    echo [STEP] Installing FastAPI, uvicorn, requests, and Demucs...
    pip install -r requirements.txt
    if errorlevel 1 (
        echo [ERROR] Dependency installation failed.
        pause
        exit /b 1
    )

    echo ok> ".venv\.deps_installed"
) else (
    echo [OK] Dependencies already installed.
)

REM Quick verification that Demucs is importable
python -c "import demucs, fastapi, uvicorn, requests" >nul 2>&1
if errorlevel 1 (
    echo [WARN] One or more packages missing. Reinstalling requirements...
    pip install -r requirements.txt
    if errorlevel 1 (
        echo [ERROR] Could not repair Python dependencies.
        pause
        exit /b 1
    )
)
echo [OK] Demucs (htdemucs CPU mode) ready.

REM ---------------------------------------------------------
REM 5. Ensure .env exists (optional Google Drive API config)
REM ---------------------------------------------------------
if not exist ".env" (
    if exist ".env.example" (
        copy /Y ".env.example" ".env" >nul
        echo [INFO] Created .env from .env.example ^(optional Google Drive API config^).
    )
)

REM ---------------------------------------------------------
REM 6. Detect local Wi-Fi / LAN IP for mobile access
REM ---------------------------------------------------------
set "LAN_IP="
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notlike '*Loopback*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } | Select-Object -First 1).IPAddress"`) do set "LAN_IP=%%i"

if not defined LAN_IP set "LAN_IP=localhost"

echo.
echo ========================================================
echo   Server Ready!
echo   - Desktop URL : http://localhost:8000
echo   - Mobile URL  : http://%LAN_IP%:8000
echo     (Connect your phone to the same Wi-Fi network)
echo.
echo   Tip: To allow mobile access, permit Python/port 8000
echo        in Windows Defender Firewall if prompted.
echo   Press Ctrl+C to stop the server.
echo ========================================================
echo.

REM Open the app in the default browser after a brief delay
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:8000"

REM Launch FastAPI serving both API and PWA frontend on all interfaces
python -m uvicorn backend.main:app --host 0.0.0.0 --port 8000

echo.
echo Server stopped.
pause
