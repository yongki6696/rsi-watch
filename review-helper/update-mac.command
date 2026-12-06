#!/bin/bash
# 리뷰 도우미 업데이트: 최신 파일을 내려받아 이 폴더에 덮어써요.
# data 폴더(로그인 정보, 작성 기록)와 node_modules 폴더는 건드리지 않아요.
cd "$(dirname "$0")" || exit 1
TARGET="$(pwd)"
URL='https://github.com/yongki6696/rsi-watch/archive/refs/heads/claude/loving-archimedes-5z10qm.zip'
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo
echo "  리뷰 도우미를 최신 버전으로 바꿔요. data 폴더(로그인 정보, 작성 기록)는 그대로 둬요."
echo "  리뷰 도우미 창이 켜져 있으면 먼저 닫고, 엔터를 눌러 주세요."
read -r
echo "  최신 파일을 내려받는 중이에요..."
if ! curl -fsSL "$URL" -o "$TMP/src.zip" || ! unzip -q "$TMP/src.zip" -d "$TMP"; then
  echo "  업데이트하지 못했어요. 인터넷 연결을 확인하고 다시 실행해 주세요."
  read -r
  exit 1
fi
SRC="$(find "$TMP" -maxdepth 3 -type f -path '*/review-helper/server.js' | head -n 1)"
if [ -z "$SRC" ]; then
  echo "  내려받은 파일에서 review-helper 폴더를 찾지 못했어요."
  read -r
  exit 1
fi
SRCDIR="$(dirname "$SRC")"
for f in "$SRCDIR"/* "$SRCDIR"/.[!.]*; do
  [ -e "$f" ] || continue
  case "$(basename "$f")" in data|node_modules) continue ;; esac
  if ! cp -R "$f" "$TARGET/"; then
    echo "  파일을 바꾸지 못했어요. 리뷰 도우미를 끄고 다시 실행해 주세요."
    read -r
    exit 1
  fi
done
chmod +x "$TARGET"/*.command 2>/dev/null
if command -v npm >/dev/null 2>&1; then
  echo "  필요한 파일을 확인하는 중이에요..."
  npm install --no-audit --no-fund
fi
echo
echo "  업데이트가 끝났어요. start-mac.command 를 다시 실행해 주세요."
read -r -p "  엔터를 누르면 창이 닫혀요."
