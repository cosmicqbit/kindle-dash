#!/bin/sh
# Kindle dashboard updater — pulls the latest render over HTTPS and refreshes
# the e-ink display. Pure "pull" architecture: the Kindle needs no keys, just
# internet access (repo must be public).
#
# Install:
#   1. Copy this file to /mnt/us/dashboard/update.sh  (chmod +x)
#   2. Add to crontab over SSH (`crontab -e`):
#        0 * * * * /bin/sh /mnt/us/dashboard/update.sh
#   3. Optional: keep the dashboard visible 24/7 (no screensaver):
#        lipc-set-prop com.lab126.powerd preventScreenSaver 1

URL="https://raw.githubusercontent.com/cosmicqbit/kindle-dash/main/output/dashboard.png"
TMP="/tmp/dashboard.png"

# Only redraw when the fetch succeeded and produced a non-empty file,
# so a network blip never flashes a broken/blank screen.
curl -sL "$URL" -o "$TMP" && [ -s "$TMP" ] && {
  eips -c
  eips -g "$TMP"
}
