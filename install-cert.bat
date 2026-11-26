@echo off
rem Install the wechat-crawler root CA into the Windows trusted root store.
rem Right-click this file and "Run as administrator".

net session >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Please run this script as Administrator ^(right-click - Run as administrator^).
  pause
  exit /b 1
)

if not exist "%~dp0certs\rootCA.crt" (
  echo [ERROR] certs\rootCA.crt not found.
  echo Run "npm start" once first to generate it, then run this script again.
  pause
  exit /b 1
)

echo Installing root CA into the trusted root store...
certutil -addstore -f ROOT "%~dp0certs\rootCA.crt"
echo.
echo Done. WeChat articles can now be decrypted.
pause
