@echo off
rem Double-click to start the source preview and open it in your default browser.
setlocal EnableExtensions
cd /d "%~dp0" || exit /b 1
title live-mixcut web preview

rem Use the same data directory as start-desktop.cmd for this checkout.
if not defined LIVE_MIXCUT_DATA_ROOT if not defined CREATIVE_STUDIO_DATA_ROOT set "LIVE_MIXCUT_DATA_ROOT=I:\LiveMixcutData"

where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 was not found on PATH.
  if /i not "%~1"=="--no-pause" pause
  exit /b 1
)

node --no-warnings "scripts\windows\start-web-preview.mjs"
if errorlevel 1 (
  if /i not "%~1"=="--no-pause" pause
  exit /b 1
)

start "" "http://127.0.0.1:3216/"
exit /b %ERRORLEVEL%
