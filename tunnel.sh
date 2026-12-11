#!/bin/sh
# 一键把本站挂到 Tailscale 公网 HTTPS（免管理员密码方式，写死本机配置）
# 用法：./tunnel.sh            → 起服务 + 开 Funnel，最后打印公网地址
#       ./tunnel.sh --off      → 关掉 Funnel（本地站点不动）
set -u

SN="mac-taws"
TAILNET="tail345791"
TS="/opt/homebrew/opt/tailscale/bin/tailscale"
TSD="/opt/homebrew/opt/tailscale/bin/tailscaled"
SOCK="/tmp/ts.sock"
STATE="/tmp/ts-state"
PORT="8914"

if [ "${1:-}" = "--off" ]; then
  "$TS" --socket="$SOCK" funnel --https=443 off 2>&1 | tail -3
  echo "Funnel 已关闭；公网地址不再可访问。"
  exit 0
fi

# 1) 守护进程（用户态网络，不需要 sudo）
if ! "$TS" --socket="$SOCK" status >/dev/null 2>&1; then
  mkdir -p "$STATE"
  nohup "$TSD" --tun=userspace-networking --socks5-server=localhost:1055 \
    --statedir="$STATE" --state="$STATE/tailscaled.state" --socket="$SOCK" \
    > "$STATE/tailscaled.log" 2>&1 &
  sleep 4
  timeout 8 "$TS" --socket="$SOCK" up --accept-dns=false --hostname="$SN" 2>&1 \
    | grep -E 'visit|login\.tailscale' || true
  "$TS" --socket="$SOCK" status 2>&1 | grep -iE 'log in at|logged out' || true
fi

# 2) 静态站点
if ! lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  cd "$(dirname "$0")" || exit 1
  nohup python3 -m http.server "$PORT" --bind 127.0.0.1 \
    > "/tmp/taws-$PORT.log" 2>&1 &
  sleep 1
fi

# 3) Funnel（幂等，重复跑只是重新声明一次）
"$TS" --socket="$SOCK" funnel --bg --https=443 "http://127.0.0.1:$PORT" >/dev/null 2>&1

URL="https://$SN.$TAILNET.ts.net/"
for _ in 1 2 3 4 5 6; do
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$URL")
  if [ "$code" = "200" ]; then
    echo "OK  $URL"
    exit 0
  fi
  sleep 4
done
echo "WARN: $URL 返回 $code —— 看 $STATE/tailscaled.log"
