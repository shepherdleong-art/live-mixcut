@echo off
rem Windows stopper for the live-mixcut desktop service. Double-click to stop.
rem
rem All checks and Chinese messages live in scripts\stop-desktop.mjs: cmd.exe
rem parses this file with the active code page, so it stays ASCII-only.
rem
rem Only the instance whose state file and health identity match is stopped.
rem Options:
rem   --no-pause      do not wait for a key when stopping fails
setlocal EnableExtensions
cd /d "%~dp0"
title live-mixcut stopper

set "DO_PAUSE=1"
if defined LIVE_MIXCUT_NO_PAUSE set "DO_PAUSE="
if /i "%~1"=="--no-pause" set "DO_PAUSE="

where node.exe >nul 2>nul
if errorlevel 1 goto no_node

node --no-warnings "scripts\stop-desktop.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="0" goto done

echo.
if defined DO_PAUSE pause
goto done

:no_node
echo.
echo Node.js was not found on PATH. Install Node.js 22 (x64) and try again.
set "EXIT_CODE=1"
if defined DO_PAUSE pause

:done
endlocal & exit /b %EXIT_CODE%
