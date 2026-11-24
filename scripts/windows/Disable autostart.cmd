@echo off
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "YTM Remote" /f >nul 2>&1
echo Autostart disabled.
pause
