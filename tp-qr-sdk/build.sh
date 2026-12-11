#!/usr/bin/env bash
# 构建单文件 tp-qr-sdk.js（内嵌 qrcode-generator + jsQR）
set -euo pipefail
cd "$(dirname "$0")"
{
  echo '/*! tp-qr-sdk v1.0.0 · TP 冷钱包扫码签名工具包 · MIT */'
  cat vendor/qrcode-generator.js
  echo
  echo ';'
  cat vendor/jsQR.js
  echo
  echo ';'
  cat src/tp-qr-sdk.src.js
} > tp-qr-sdk.js
node --check tp-qr-sdk.js
echo "built tp-qr-sdk.js ($(wc -c < tp-qr-sdk.js) bytes)"
