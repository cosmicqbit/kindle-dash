#!/bin/sh
# Kindle dashboard updater — pulls the latest render over HTTPS and refreshes
# the e-ink display. "Pull" architecture: the Kindle needs no keys, just
# internet access (repo must be public).
#
# Modes (argv[1]):
#   cron    scheduled refresh (default) — repaints only when the user is not
#           actively using another app (reading, browsing...)
#   wake    called by wake-watcher.sh right after a sleep/wake cycle
#   boot    called by wake-watcher.sh once after boot (same guard as cron)
#   launch  called by the Dashboard.sh icon scriptlet — always fetches and
#           paints; that is the whole point of tapping the icon
#   repaint re-paints the already-fetched PNG (no network)
#
# The framework is NEVER stopped: the Kindle stays a normal Kindle — it
# sleeps when idle, shows the stock sleep image, and every UI surface stays
# reachable. The dashboard is an overlay painted straight onto the panel.

MODE="${1:-cron}"
URL="https://raw.githubusercontent.com/cosmicqbit/kindle-dash/main/output/dashboard.png"
TMP="/tmp/dashboard.png"
LOG="/mnt/us/dashboard/last-update.log"

log() { echo "$(date '+%F %T') [$MODE] $*" >> "$LOG"; }

# --- keep SSH reachable after reboots: dropbear is not a boot service and
# --- iptables is cleared at boot
if [ -x /mnt/us/koreader/dropbear ] && ! pgrep -f "dropbear.*2222" >/dev/null 2>&1; then
  (cd /mnt/us/koreader && ./dropbear -R -p 2222 -P /tmp/dropbear_kindledash.pid 2>/dev/null)
fi
iptables -C INPUT -p tcp --dport 2222 -j ACCEPT 2>/dev/null || \
  iptables -A INPUT -p tcp --dport 2222 -j ACCEPT 2>/dev/null
iptables -C OUTPUT -p tcp --sport 2222 -j ACCEPT 2>/dev/null || \
  iptables -A OUTPUT -p tcp --sport 2222 -j ACCEPT 2>/dev/null

# --- wake WiFi if the firmware culled it while idle (no-op when connected)
lipc-set-prop com.lab126.wifid enable 1 2>/dev/null
i=0
while [ $i -lt 10 ]; do
  [ "$(lipc-get-prop com.lab126.wifid cmState 2>/dev/null)" = "CONNECTED" ] && break
  sleep 2
  i=$((i+1))
done

if [ "$MODE" = "repaint" ] && [ -s "$TMP" ]; then
  : # reuse the already-fetched PNG
else
  # Retry with -k for firmware with outdated CA bundles.
  curl -sL --max-time 60 "$URL" -o "$TMP" || curl -skL --max-time 60 "$URL" -o "$TMP"
fi

# --- repaint guard: never paint the dashboard over what the user is doing.
# --- An empty answer counts as "idle / at home" and is allowed.
ACTIVE="$(lipc-get-prop com.lab126.appmgr activeApplication 2>/dev/null)"
paint_allowed() {
  case "$ACTIVE" in
    *bookreader*|*kite*|*browser*|*store*|*mesquite*|*experiment*)
      [ "$MODE" = "launch" ] || return 1 ;;
  esac
  return 0
}

# Only redraw when the fetch succeeded and produced a non-empty file, so a
# network blip never flashes a broken/blank screen.
if [ -s "$TMP" ]; then
  if paint_allowed; then
    eips -c
    eips -g "$TMP"
    log "ok $(wc -c < "$TMP") bytes"
  else
    log "skip repaint: active app '$ACTIVE'"
  fi
else
  log "FAILED to fetch $URL"
fi
