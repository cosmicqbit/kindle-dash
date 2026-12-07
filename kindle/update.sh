#!/bin/sh
# Kindle dashboard updater — pulls the latest render over HTTPS and refreshes
# the e-ink display. Pure "pull" architecture: the Kindle needs no keys, just
# internet access (repo must be public).
#
# Install:
#   1. Copy this file to /mnt/us/dashboard/update.sh
#   2. Add to crontab over SSH (`crontab -e`):
#        5,20,35,50 * * * * /bin/sh /mnt/us/dashboard/update.sh
#   3. Ensure crond runs at boot (see repo README).

URL="https://raw.githubusercontent.com/cosmicqbit/kindle-dash/main/output/dashboard.png"
TMP="/tmp/dashboard.png"
LOG="/mnt/us/dashboard/last-update.log"

# Keep SSH reachable after reboots: the Kindle's dropbear (from KOReader's
# tools) is not a boot service, so the cron re-starts it if it died, and
# re-adds the firewall accept rules (iptables is cleared at boot).
if [ -x /mnt/us/koreader/dropbear ] && ! pgrep -f "dropbear.*2222" >/dev/null 2>&1; then
  (cd /mnt/us/koreader && ./dropbear -R -p 2222 -P /tmp/dropbear_kindledash.pid 2>/dev/null)
fi
iptables -C INPUT -p tcp --dport 2222 -j ACCEPT 2>/dev/null || \
  iptables -A INPUT -p tcp --dport 2222 -j ACCEPT 2>/dev/null
iptables -C OUTPUT -p tcp --sport 2222 -j ACCEPT 2>/dev/null || \
  iptables -A OUTPUT -p tcp --sport 2222 -j ACCEPT 2>/dev/null

# Wake WiFi if the firmware culled it while idle (no-op when already connected)
lipc-set-prop com.lab126.wifid enable 1 2>/dev/null
i=0
while [ $i -lt 10 ]; do
  [ "$(lipc-get-prop com.lab126.wifid cmState 2>/dev/null)" = "CONNECTED" ] && break
  sleep 2
  i=$((i+1))
done

# Retry with -k for firmware with outdated CA bundles.
curl -sL --max-time 60 "$URL" -o "$TMP" || curl -skL --max-time 60 "$URL" -o "$TMP"

# Only redraw when the fetch succeeded and produced a non-empty file,
# so a network blip never flashes a broken/blank screen.
if [ -s "$TMP" ]; then
  # keep the dashboard visible 24/7 (re-asserted on every refresh; reset on reboot)
  lipc-set-prop com.lab126.powerd preventScreenSaver 1
  eips -c
  eips -g "$TMP"
  echo "$(date '+%F %T') ok $(wc -c < "$TMP") bytes" >> "$LOG"
else
  echo "$(date '+%F %T') FAILED to fetch $URL" >> "$LOG"
fi
