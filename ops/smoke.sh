#!/usr/bin/env bash
# 冒烟：api 健康（pg/redis up）+ worker 已连队列（bull:svn-sync:meta 存在）
set -euo pipefail
API="${API_URL:-http://127.0.0.1:3000}"
COMPOSE="docker compose --env-file .env -f $(cd "$(dirname "$0")" && pwd)/docker-compose.yml"
cd "$(dirname "$0")/.."   # compose 的相对卷路径基于仓库根
fail() { echo "[smoke] FAIL: $1"; exit 1; }

body="$(curl -fsS "$API/health" 2>/dev/null)" || fail "api /health 不可达"
echo "$body" | grep -q '"pg":"up"'    || fail "pg 未就绪: $body"
echo "$body" | grep -q '"redis":"up"' || fail "redis 未就绪: $body"

n="$($COMPOSE exec -T redis redis-cli EXISTS bull:svn-sync:meta)"
[ "$n" = "1" ] || fail "队列 bull:svn-sync 无连接者（worker 未启动或未连上）"
echo "[smoke] PASS: api 健康、pg/redis up、worker 已连队列"
