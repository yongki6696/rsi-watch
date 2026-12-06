@echo off
chcp 65001 >nul
rem 리뷰 도우미 업데이트: 최신 파일을 내려받아 이 폴더에 덮어써요.
rem data 폴더(로그인 정보, 작성 기록)와 node_modules 폴더는 건드리지 않아요.
rem 업데이트하면서 이 파일도 바뀌기 때문에, 임시 폴더에 복사한 것으로 실행해요.
if /i not "%~1"=="--run" (
  copy /y "%~f0" "%TEMP%\rh-update.bat" >nul
  "%TEMP%\rh-update.bat" --run "%~dp0."
)
set "RH_TARGET=%~f2"
title 리뷰 도우미 업데이트
echo.
echo   리뷰 도우미를 최신 버전으로 바꿔요.
echo   data 폴더(로그인 정보, 작성 기록)는 그대로 둬요.
echo.
echo   리뷰 도우미 검은 창이 켜져 있으면 먼저 닫고, 아무 키나 눌러 주세요.
pause >nul
echo.
echo   최신 파일을 내려받는 중이에요...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue';" ^
  "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12;" ^
  "$url = 'https://github.com/yongki6696/rsi-watch/archive/refs/heads/claude/loving-archimedes-5z10qm.zip';" ^
  "$tmp = Join-Path $env:TEMP ('rh-update-' + [guid]::NewGuid().ToString('N'));" ^
  "New-Item -ItemType Directory -Path $tmp | Out-Null;" ^
  "try {" ^
  "  $zip = Join-Path $tmp 'src.zip';" ^
  "  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing;" ^
  "  Expand-Archive -Path $zip -DestinationPath $tmp -Force;" ^
  "  $src = Get-ChildItem -Path $tmp -Directory | ForEach-Object { Join-Path $_.FullName 'review-helper' } | Where-Object { Test-Path (Join-Path $_ 'server.js') } | Select-Object -First 1;" ^
  "  if (-not $src) { throw 'review-helper folder not found in the download' }" ^
  "  Get-ChildItem -Path $src -Force | Where-Object { @('data', 'node_modules') -notcontains $_.Name } | ForEach-Object { Copy-Item -Path $_.FullName -Destination $env:RH_TARGET -Recurse -Force };" ^
  "} finally { Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue }"
if errorlevel 1 (
  echo.
  echo   업데이트하지 못했어요. 인터넷 연결을 확인하고 다시 실행해 주세요.
  echo.
  pause
  exit /b 1
)
cd /d "%RH_TARGET%"
where npm >nul 2>nul
if errorlevel 1 goto done
echo.
echo   필요한 파일을 확인하는 중이에요...
call npm install --no-audit --no-fund
:done
echo.
echo   업데이트가 끝났어요. start-windows.bat 을 다시 실행해 주세요.
echo.
pause
