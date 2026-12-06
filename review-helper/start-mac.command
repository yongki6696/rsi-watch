#!/bin/bash
# 리뷰 도우미 실행 (맥): 이 파일을 더블클릭하세요.
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Node.js가 설치되어 있지 않아요."
  echo "  https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요."
  echo ""
  read -n 1 -s -r -p "  아무 키나 누르면 닫혀요."
  exit 1
fi
if [ ! -f node_modules/playwright-core/package.json ]; then
  echo ""
  echo "  처음 실행이라 필요한 파일을 내려받는 중이에요. 잠시만 기다려 주세요..."
  if ! npm install --no-audit --no-fund; then
    echo ""
    echo "  설치하지 못했어요. 인터넷 연결을 확인하고 다시 실행해 주세요."
    read -n 1 -s -r -p "  아무 키나 누르면 닫혀요."
    exit 1
  fi
fi
exec node server.js --open
