#!/bin/sh
# kindledash wake-watcher — repaints the dashboard the moment the Kindle
# wakes up, so the data is fresh the instant you pick the device up.
#
# How it detects sleep: while the device is suspended every process is
# frozen, so if the wall clock jumps between loop iterations, a sleep/wake
# cycle just happened. No lipc or kernel dependencies.

LAST=$(date +%s)

# After boot: let the framework settle, then show the dashboard. The update
# script's guard skips the paint if you are already using the device.
sleep 75
/bin/sh /mnt/us/dashboard/update.sh boot

while :; do
  sleep 5
  NOW=$(date +%s)
  if [ $((NOW - LAST)) -ge 120 ]; then
    # let the framework finish its own post-wake redraw first, so our
    # dashboard lands on top instead of racing it
    sleep 4
    /bin/sh /mnt/us/dashboard/update.sh wake
  fi
  LAST=$NOW
done
