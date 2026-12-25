@echo off
setlocal
powershell.exe -NoProfile -File "%~dp0setup.ps1" -AutoStart %*
if errorlevel 1 (
  echo Installation failed. Check the message above.
  pause
  exit /b 1
)
pause
