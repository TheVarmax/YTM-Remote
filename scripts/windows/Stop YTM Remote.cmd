@echo off
rem Stops the running YTM Remote bridge gracefully.
"%~dp0node.exe" "%~dp0app\server.cjs" --stop
timeout /t 2 >nul
