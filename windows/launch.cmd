@echo off
rem SPDX-License-Identifier: MPL-2.0
setlocal
set "KIT=%~dp0..\target\wayfinch-kit"
set "DATA=%KIT%\dev-profile"
set "STARTUP="
set "SEED=%~dp0..\target\debug\examples\windows_recall.exe"
if not exist "%KIT%\browser\wayfinch.exe" (
  echo Stage the Windows development build first. See docs\windows.md.
  exit /b 1
)
if /i "%~1"=="sample" (
  set "DATA=%KIT%\sample-profile"
  set "STARTUP=--wayfinch-features"
) else if /i "%~1"=="features" (
  set "STARTUP=--wayfinch-features"
) else if /i "%~1"=="settings" (
  set "STARTUP=--wayfinch-settings"
) else if /i "%~1"=="private" (
  set "STARTUP=--incognito"
) else if not "%~1"=="" (
  echo Usage: launch.cmd [settings^|features^|private^|sample]
  exit /b 1
)
if /i "%~1"=="sample" if not exist "%DATA%\Default\Wayfinch" (
  if not exist "%SEED%" (
    echo Build the windows_recall example first. See docs\windows.md.
    exit /b 1
  )
  if not exist "%DATA%\Default" mkdir "%DATA%\Default"
  "%SEED%" "%DATA%\Default\Wayfinch"
  if errorlevel 1 exit /b 1
)
start "Wayfinch development" "%KIT%\browser\wayfinch.exe" --user-data-dir="%DATA%" --no-first-run --no-default-browser-check %STARTUP%
