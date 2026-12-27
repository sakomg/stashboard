#!/usr/bin/env bash
set -euo pipefail

: "${STASHBOARD_URL:?Set STASHBOARD_URL, for example https://stash.example.duckdns.org}"
: "${TELEGRAM_BOT_TOKEN:?Set TELEGRAM_BOT_TOKEN}"
: "${TELEGRAM_CHAT_ID:?Set TELEGRAM_CHAT_ID}"
STATE_DIR="${STATE_DIRECTORY:-/var/lib/stashboard-watchdog}"
FAILURES_BEFORE_ALERT=5

tell() {
  curl -fsS --max-time 15 -o /dev/null --config - --data-urlencode "text=$1" <<CURL
url = "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/sendMessage"
data-urlencode = "chat_id=$TELEGRAM_CHAT_ID"
CURL
}

mkdir -p "$STATE_DIR"
failures=$(cat "$STATE_DIR/failures" 2>/dev/null || echo 0)

if curl -fsS --max-time 15 -o /dev/null "$STASHBOARD_URL/healthz"; then
  if [[ -f "$STATE_DIR/alerted" ]]; then
    tell "🟢 Stashboard answers again."
    rm -f "$STATE_DIR/alerted"
  fi
  echo 0 >"$STATE_DIR/failures"
  exit 0
fi

failures=$((failures + 1))
echo "$failures" >"$STATE_DIR/failures"
if ((failures >= FAILURES_BEFORE_ALERT)) && [[ ! -f "$STATE_DIR/alerted" ]]; then
  tell "🔴 Stashboard has not answered for $failures checks. Until it does, nobody watches the projects."
  touch "$STATE_DIR/alerted"
fi
