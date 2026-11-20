@echo off
rem Windows stopper for the project-local LiteLLM sidecar.
rem ASCII-only: cmd.exe parses this file with the active code page.
setlocal EnableExtensions
cd /d "%~dp0"
if not defined LIVE_MIXCUT_DATA_ROOT set "LIVE_MIXCUT_DATA_ROOT=I:\LiveMixcutData"
title live-mixcut litellm stopper

where node.exe >nul 2>nul
if errorlevel 1 goto no_node

node --no-warnings "scripts\windows\litellm.mjs" stop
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
