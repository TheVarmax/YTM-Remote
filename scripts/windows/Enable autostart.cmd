@echo off
rem Starts YTM Remote in the background when you sign in to Windows (current user only, no admin rights needed).
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "YTM Remote" /t REG_SZ /d "wscript.exe \"%~dp0Start YTM Remote.vbs\" /background" /f
if %errorlevel%==0 (echo Autostart enabled.) else (echo Could not enable autostart.)
pause
