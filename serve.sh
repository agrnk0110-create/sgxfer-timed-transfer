#!/bin/sh
# 本地预览：http://<本机IP>:8914/   （中继 key 的 origin 白名单要包含这个地址）
cd "$(dirname "$0")" || exit 1
PORT="${1:-8914}"
python3 -m http.server "$PORT" --bind 0.0.0.0
