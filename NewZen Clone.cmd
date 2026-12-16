@echo off
setlocal
title NewZen Clone
rem Never run a program that happens to sit in the current folder.
set NoDefaultCurrentDirectoryInExePath=1
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  NewZen Clone can Node.js 18 tro len, may nay chua cai.
  echo  Tai ban LTS tai https://nodejs.org - cai xong mo lai file nay.
  echo.
  start "" "https://nodejs.org/"
  pause
  exit /b 1
)
node "%~dp0bin\newzen.mjs" ui --background %*
if errorlevel 1 (
  echo.
  echo  NewZen Clone da dung vi loi o tren.
  pause
  exit /b 1
)
