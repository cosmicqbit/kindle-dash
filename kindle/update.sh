#!/bin/sh
# Kindle dashboard updater — decides WHEN to pull a new render and repaints
# the e-ink display. "Pull" architecture: the Kindle needs no keys, just
# internet access (repo must be public).
#
# Fetch policy (v5): the dashboard is daily data. Network fetches happen
#   - once per day: the first cron slot after midnight where GitHub has
#     published the new day's render (tracked via output/meta.txt)
#   - on every reboot (mode=boot)
#   - on an explicit icon tap (mode=launch)
#   - after waking from sleep, only if the device slept across midnight and
#     the new day's render has since been published
# Waking otherwise just REPAINTS the cached PNG (no network).
#
# Modes (argv[1]):
#   cron    scheduled (default): fetch once per day + guarded repaint
#   boot    after reboot: always fetch + paint
#   launch  icon tap: always fetch + paint
#   wake    after sleep/wake: repaint cache; fetch only if a new day landed
#   repaint repaint the cached PNG only (never any network)
#
# The framework is NEVER stopped: the Kindle stays a normal Kindle — it
# sleeps when idle, shows the stock sleep image, and every UI surface stays
# reachable. The dashboard is an overlay painted straight onto the panel.

MODE="${1:-cron}"
URL="https://raw.githubusercontent.com/cosmicqbit/kindle-dash/main/output/dashboard.png"
META_URL="https://raw.githubusercontent.com/cosmicqbit/kindle-dash/main/output/meta.txt"
# Paths are overridable only so the script can be exercised by `npm test` on a
# machine that is not a Kindle; on the device the defaults are exactly the
# real locations.
BASE="${KINDLE_DASH_BASE:-/mnt/us/dashboard}"
RUN="${KINDLE_DASH_RUN:-/tmp}"
UPSTART_CONF="${KINDLE_DASH_UPSTART_CONF:-/etc/upstart/dashboard.conf}"
SS_DIR="${KINDLE_DASH_SS_DIR:-/usr/share/blanket/screensaver}"
TMP="$RUN/dashboard.png"
META="$RUN/dashboard.meta"
STATE="$BASE/last-fetched-day"
LOG="$BASE/last-update.log"
SS_STAGE="$BASE/ss_dashboard.png"

log() { echo "$(date '+%F %T') [$MODE] $*" >> "$LOG"; }

# --- self-healing rootfs install: keep /etc/upstart/dashboard.conf (crond +
# --- wake-watcher supervisor) identical to the staged copy. This restores
# --- itself automatically after OTA firmware updates wipe the rootfs copy.
if ! cmp -s "$UPSTART_CONF" "$BASE/dashboard.conf"; then
  mount -o remount,rw / 2>/dev/null
  cp "$BASE/dashboard.conf" "$UPSTART_CONF" 2>/dev/null
  mount -o remount,ro / 2>/dev/null
  log "upstart job installed/updated"
  # restart out-of-band: this script runs under that very job. NOTE: a plain
  # `initctl restart` reuses upstart's cached job definition — only a full
  # stop + start makes it re-read the changed conf file.
  if command -v setsid >/dev/null 2>&1; then
    setsid /bin/sh -c 'sleep 5; initctl stop dashboard 2>/dev/null; sleep 2; initctl start dashboard 2>/dev/null' >/dev/null 2>&1 </dev/null &
  else
    (sleep 5; initctl stop dashboard 2>/dev/null; sleep 2; initctl start dashboard 2>/dev/null) >/dev/null 2>&1 &
  fi
fi

# --- ensure the wake-watcher is alive (upstart may keep running an old job
# --- definition after a conf change; this makes the watcher self-healing)
if ! pgrep -f "wake-watcher.sh" >/dev/null 2>&1; then
  if command -v setsid >/dev/null 2>&1; then
    setsid /bin/sh /mnt/us/dashboard/wake-watcher.sh >/dev/null 2>&1 </dev/null &
  else
    (setsid /bin/sh /mnt/us/dashboard/wake-watcher.sh >/dev/null 2>&1 </dev/null &)
  fi
  log "wake-watcher started"
fi

# --- one-time migration: clear the sticky preventScreenSaver flag the v1-v3
# --- always-on scripts set, so normal idle sleep works again
if [ ! -f /mnt/us/dashboard/.sleep_enabled ]; then
  lipc-set-prop com.lab126.powerd preventScreenSaver 0 2>/dev/null
  touch /mnt/us/dashboard/.sleep_enabled 2>/dev/null
  log "preventScreenSaver cleared (normal idle sleep enabled)"
fi

# --- keep SSH reachable after reboots: dropbear is not a boot service and
# --- iptables is cleared at boot. Process-local, so always run it.
if [ -x /mnt/us/koreader/dropbear ] && ! pgrep -f "dropbear.*2222" >/dev/null 2>&1; then
  (cd /mnt/us/koreader && ./dropbear -R -p 2222 -P /tmp/dropbear_kindledash.pid 2>/dev/null)
fi
iptables -C INPUT -p tcp --dport 2222 -j ACCEPT 2>/dev/null || \
  iptables -A INPUT -p tcp --dport 2222 -j ACCEPT 2>/dev/null
iptables -C OUTPUT -p tcp --sport 2222 -j ACCEPT 2>/dev/null || \
  iptables -A OUTPUT -p tcp --sport 2222 -j ACCEPT 2>/dev/null

# --- day bookkeeping: IST day number = floor((unix + 19800) / 86400).
# --- Pure integer math on the UTC epoch; no timezone database needed.
IST_DAY=$(( ($(date +%s) + 19800) / 86400 ))
STATE_DAY="$(cat "$STATE" 2>/dev/null)"

# --- Step 1: does this run need the network at all?
need_net=0
fetch=0
case "$MODE" in
  boot|launch)
    fetch=1
    need_net=1
    ;;
  wake|repaint)
    # repaint the cache; only wake checks whether a new day has been
    # published while the device was asleep
    [ "$MODE" = "wake" ] && [ "$STATE_DAY" != "$IST_DAY" ] && need_net=1
    ;;
  *)  # cron: silent no-op once today's data has been fetched
    if [ "$STATE_DAY" = "$IST_DAY" ]; then
      log "already fetched day $IST_DAY"
      exit 0
    fi
    need_net=1
    ;;
esac

# --- Step 2: bring the network up, but only when we actually need it
# --- (the firmware culls WiFi when idle; leave it culled on no-op slots)
if [ "$need_net" = "1" ]; then
  lipc-set-prop com.lab126.wifid enable 1 2>/dev/null
  i=0
  while [ $i -lt 10 ]; do
    [ "$(lipc-get-prop com.lab126.wifid cmState 2>/dev/null)" = "CONNECTED" ] && break
    sleep 2
    i=$((i+1))
  done
fi

# --- Step 3: fetch. `fresh` means "the image in $TMP is today's render";
# --- only a fresh image may advance the day marker or the sleep wallpaper.
# --- An unconditional fetch (boot/launch) still learns the published day
# --- from meta.txt FIRST: if a newer publish lands between the two
# --- downloads the day marker stays behind and cron simply retries, which
# --- costs one fetch — the other order would stamp a day that was never
# --- actually downloaded and silence the retries until midnight.
fresh=0
if [ "$fetch" = "1" ]; then
  # Retry with -k for firmware with outdated CA bundles.
  curl -sL --max-time 30 "$META_URL" -o "$META" || curl -skL --max-time 30 "$META_URL" -o "$META"
  RENDER_DAY="$(sed -n 's/^day=//p' "$META" 2>/dev/null | head -n1)"
  curl -sL --max-time 60 "$URL" -o "$TMP" || curl -skL --max-time 60 "$URL" -o "$TMP"
  [ "$RENDER_DAY" = "$IST_DAY" ] && fresh=1
elif [ "$need_net" = "1" ]; then
  # wake/cron mid-day: pull the tiny meta file and see whether the new
  # day's render has been published yet
  curl -sL --max-time 30 "$META_URL" -o "$META" || curl -skL --max-time 30 "$META_URL" -o "$META"
  RENDER_DAY="$(sed -n 's/^day=//p' "$META" 2>/dev/null | head -n1)"
  if [ "$RENDER_DAY" = "$IST_DAY" ]; then
    fetch=1
    curl -sL --max-time 60 "$URL" -o "$TMP" || curl -skL --max-time 60 "$URL" -o "$TMP"
    fresh=1
  elif [ "$MODE" = "cron" ]; then
    log "waiting: day $IST_DAY not published yet (meta: ${RENDER_DAY:-none})"
    exit 0
  else
    log "wake: new day not published yet (meta: ${RENDER_DAY:-none}); repainting cache"
  fi
fi

# --- Step 4: framework settle. The scriptlet "book" opens in the reader
# --- applet when the icon is tapped (or is restored at boot); even after
# --- going home, the reader's window survives and its placeholder cover can
# --- redraw over the dashboard on wake or late refreshes. So: let any
# --- pending render finish, raise home, then STOP the reader applet — the
# --- book closes and nothing can redraw it. (Stopping the reader is safe:
# --- the framework relaunches it when you next open a real book.)
settle_framework() {
  sleep 2
  lipc-set-prop com.lab126.appmgrd start app://com.lab126.booklet.home 2>/dev/null
  sleep 2
  lipc-set-prop com.lab126.appmgrd stop com.lab126.booklet.reader 2>/dev/null
  lipc-set-prop com.lab126.appmgrd stop com.lab126.booklet.Reader 2>/dev/null
  sleep 2
}

ACTIVE="$(lipc-get-prop com.lab126.appmgrd activeApp 2>/dev/null)"

if [ "$MODE" = "launch" ]; then
  settle_framework
  ACTIVE="$(lipc-get-prop com.lab126.appmgrd activeApp 2>/dev/null)"
elif [ "$MODE" = "boot" ]; then
  case "$ACTIVE" in
    *Reader*|*reader*|*bookread*)
      settle_framework
      ACTIVE="$(lipc-get-prop com.lab126.appmgrd activeApp 2>/dev/null)"
      ;;
  esac
fi

paint_allowed() {
  case "$ACTIVE" in
    *Reader*|*reader*|*bookread*|*mesquite*|*browser*|*store*|*settings*|*bookwizard*|*discovery*|*oobe*|*tardis*|*ad_booklet*|*experiment*)
      [ "$MODE" = "launch" ] || return 1 ;;
  esac
  return 0
}

# --- sleep screensaver: at suspend the framework picks a random bg_ss*.png
# --- from SS_DIR; all of them are overwritten with the latest render so the
# --- Kindle sleeps showing the dashboard. Called only after a fresh fetch
# --- (wake cache-repaints change nothing). The staged copy on /mnt/us makes
# --- it self-healing: OTA updates restore the stock illustrations, and the
# --- next daily fetch notices the mismatch and re-applies.
refresh_sleep_image() {
  cp "$TMP" "$SS_STAGE" 2>/dev/null || return 0
  if ! cmp -s "$SS_DIR/bg_ss00.png" "$SS_STAGE"; then
    mount -o remount,rw / 2>/dev/null
    for f in "$SS_DIR"/bg_ss*.png; do
      cp "$SS_STAGE" "$f" 2>/dev/null
    done
    mount -o remount,ro / 2>/dev/null
    log "sleep image refreshed"
  fi
}

# Only repaint on a non-empty image, so a network blip never flashes a
# broken/blank screen.
if [ -s "$TMP" ]; then
  if paint_allowed; then
    eips -c
    eips -g "$TMP"
    log "ok $(wc -c < "$TMP") bytes"
    # Day marker / sleep wallpaper advance ONLY on a confirmed-today image;
    # painting a stale one must leave cron free to retry later today.
    if [ "$fresh" = "1" ]; then
      echo "$IST_DAY" > "$STATE"
      refresh_sleep_image
    elif [ "$fetch" = "1" ]; then
      log "painted non-today render; day $IST_DAY stays unfetched"
    fi
  else
    log "skip repaint: active app '$ACTIVE'"
  fi
else
  log "no image to paint (fetch failed or cache empty)"
fi
exit 0
