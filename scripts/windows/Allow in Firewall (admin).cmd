@echo off
rem Adds one inbound Windows Firewall rule: TCP on the YTM Remote port, Private networks only,
rem limited to the bundled node.exe. Asks for administrator rights (UAC).
setlocal
for /f "usebackq" %%p in (`"%~dp0node.exe" "%~dp0app\server.cjs" --print-port`) do set PORT=%%p
if "%PORT%"=="" set PORT=8765
set PROG=%~dp0node.exe
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile','-Command','Remove-NetFirewallRule -DisplayName ''YTM Remote'' -ErrorAction SilentlyContinue; New-NetFirewallRule -DisplayName ''YTM Remote'' -Direction Inbound -Action Allow -Protocol TCP -LocalPort %PORT% -Profile Private -Program ''%PROG%'' | Out-Null; Write-Host Done; Start-Sleep 2'"
echo Firewall rule "YTM Remote" set for TCP %PORT% (Private profile only).
echo Make sure your Wi-Fi is set to "Private network" in Windows Settings.
pause
