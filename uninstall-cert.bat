@echo off
rem Remove the wechat-crawler root CA from the Windows trusted root store.
rem Right-click this file and "Run as administrator".

net session >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Please run this script as Administrator ^(right-click - Run as administrator^).
  pause
  exit /b 1
)

echo Removing root CA from the trusted root store...
certutil -delstore ROOT "WeChat Article Crawler Root CA"
echo.
echo Done.
pause
