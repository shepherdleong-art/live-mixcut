@echo off
rem Windows launcher for the project-local LiteLLM sidecar.
rem ASCII-only: cmd.exe parses this file with the active code page.
rem Override defaults with LIVE_MIXCUT_DATA_ROOT / CREATIVE_STUDIO_LITELLM_PORT.
setlocal EnableExtensions
cd /d "%~dp0"
if not defined LIVE_MIXCUT_DATA_ROOT set "LIVE_MIXCUT_DATA_ROOT=I:\LiveMixcutData"
title live-mixcut litellm

where node.exe >nul 2>nul
if errorlevel 1 goto no_node

node --no-warnings "scripts\windows\litellm.mjs" start
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="0" goto done
pause
goto done

:no_node
echo.
echo Node.js was not found on PATH. Install Node.js 22 (x64) and try again.
pause
set "EXIT_CODE=1"

:done
endlocal & exit /b %EXIT_CODE%
