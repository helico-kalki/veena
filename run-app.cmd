@echo off
setlocal
chcp 65001 >nul
set "APP=%~dp0apps\desktop\dist\Veena-win32-x64\Veena.exe"
if not exist "%APP%" (
  echo The Windows app is not built.
  echo Run: npm run app:desktop:build
  exit /b 1
)
start "" "%APP%" %*
