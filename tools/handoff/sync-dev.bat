@echo off
setlocal
chcp 65001 >nul
title Sync DEV - An Tin Pharma Handoff
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0handoff.ps1" -Action sync
set "EXIT_CODE=%ERRORLEVEL%"
echo.
pause
exit /b %EXIT_CODE%
