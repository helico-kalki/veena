@echo off
setlocal
chcp 65001 >nul
set "INSTALLER="
for %%F in ("%~dp0apps\desktop\dist\Veena-Setup-*.exe") do (
  if exist "%%~fF" set "INSTALLER=%%~fF"
)
if not defined INSTALLER (
  echo The Windows installer is not built.
  echo Run: npm run app:windows:installer
  exit /b 1
)
echo Opening "%INSTALLER%"
start "" "%INSTALLER%" %*
