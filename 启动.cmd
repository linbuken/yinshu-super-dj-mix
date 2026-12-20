@echo off
chcp 65001 >nul
title 歌词实验室 LyricLab
cd /d "%~dp0"

echo.
echo   正在启动 歌词实验室 LyricLab ...
echo.

node src/server.js

if errorlevel 1 (
  echo.
  echo   启动失败。请检查是否安装了 Node.js 18+。
  echo.
  pause
)
