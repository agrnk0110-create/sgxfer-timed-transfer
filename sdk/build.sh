#!/usr/bin/env bash
# 构建 dist/tp-qr-sdk.js（单文件，内嵌 qrcode-generator + jsQR）
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=dist/tp-qr-sdk.js
{
  echo '/*! tp-qr-sdk v1.0.0 · TP 冷钱包扫码签名工具包 · MIT · https://taws.pages.dev/dist/tp-qr-sdk.js */'
  cat vendor/qrcode-generator.js
  echo
  echo ';'
  cat vendor/jsQR.js
  echo
  echo ';'
  cat sdk/tp-qr-sdk.src.js
} > "$OUT"
node --check "$OUT"
echo "built $OUT ($(wc -c < "$OUT") bytes)"
