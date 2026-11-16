@echo off
rem Windows launcher for the live-mixcut desktop app. Double-click to start.
rem
rem All checks and Chinese messages live in scripts\windows\start-desktop.mjs:
rem cmd.exe parses this file with the active code page, so keeping it ASCII-only
rem means the launcher never depends on the console code page or file encoding.
rem
rem Usage from a terminal:
rem   start-desktop.cmd                 start (build only when the build stamp is stale)
rem   start-desktop.cmd --rebuild       force a rebuild first
rem   start-desktop.cmd --no-pause      do not wait for a key when startup fails
setlocal EnableExtensions
cd /d "%~dp0"
rem Default app data root for this checkout; override with LIVE_MIXCUT_DATA_ROOT.
if not defined LIVE_MIXCUT_DATA_ROOT set "LIVE_MIXCUT_DATA_ROOT=I:\LiveMixcutData"
title live-mixcut launcher

set "DO_PAUSE=1"
if defined LIVE_MIXCUT_NO_PAUSE set "DO_PAUSE="
if /i "%~1"=="--no-pause" set "DO_PAUSE="
if /i "%~2"=="--no-pause" set "DO_PAUSE="

where node.exe >nul 2>nul
if errorlevel 1 goto no_node

rem Start the project-local LiteLLM sidecar when its runtime is installed.
rem Failure does not block direct providers; the app reports the state in settings.
if exist ".venv-litellm\Scripts\litellm.exe" node --no-warnings "scripts\windows\litellm.mjs" start

node "scripts\windows\start-desktop.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="0" goto done

echo.
echo live-mixcut did not start (exit code %EXIT_CODE%). See the message above.
if defined DO_PAUSE pause
goto done

:no_node
echo.
echo Node.js was not found on PATH.
echo Install Node.js 22 (x64) from https://nodejs.org, then run this file again.
set "EXIT_CODE=1"
if defined DO_PAUSE pause

:done
endlocal & exit /b %EXIT_CODE%
