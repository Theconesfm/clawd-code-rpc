@echo off
rem Double-click to set up Clawd Code (Discord status for Claude Code).
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is needed. Install it from https://nodejs.org ^(LTS^), then run this again.
  start "" https://nodejs.org
  pause
  exit /b 1
)
node setup.js
pause
