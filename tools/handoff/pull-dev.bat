@echo off
setlocal
chcp 65001 >nul
title Pull DEV - An Tin Pharma Handoff
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0handoff.ps1" -Action pull
set "EXIT_CODE=%ERRORLEVEL%"
echo.
pause
exit /b %EXIT_CODE%
