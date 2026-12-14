@echo off
chcp 65001 >nul
cd /d "%~dp0.."
title 环球拓客
where node >nul 2>&1
if errorlevel 1 (
  echo 未检测到 Node.js。请先安装 Node.js 20 或更高版本：https://nodejs.org
  pause
  exit /b 1
)
node scripts\desktop.mjs
if errorlevel 1 pause
