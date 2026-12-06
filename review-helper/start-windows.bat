@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 리뷰 도우미
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js가 설치되어 있지 않아요.
  echo   https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요.
  echo.
  pause
  exit /b 1
)
if not exist "node_modules\playwright-core\package.json" (
  echo.
  echo   처음 실행이라 필요한 파일을 내려받는 중이에요. 잠시만 기다려 주세요...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo   설치하지 못했어요. 인터넷 연결을 확인하고 다시 실행해 주세요.
    pause
    exit /b 1
  )
)
node server.js --open
echo.
pause
