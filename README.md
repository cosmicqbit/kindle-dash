# kindledash — Kindle E-Ink Islamic & Weather Dashboard

An automated pipeline that renders an **8-bit grayscale PNG dashboard** (prayer
times, Hijri date, fasting times, prohibited prayer times, weather, and an
engraved mountain skyline) for a jailbroken Kindle, refreshed automatically by
GitHub Actions. The Kindle stays a **normal Kindle** — sleep, screensaver,
KOReader, the home screen and touches all keep working — and the dashboard is
painted straight onto the e-ink panel as an overlay.

**Latest image (always current):**

```
https://raw.githubusercontent.com/cosmicqbit/kindle-dash/main/output/dashboard.png
```

---

## End-to-end flow

```
        ┌──────────────────── GitHub (public repo) ───────────────────────┐
        │                                                                 │
AlAdhan ───►│ Actions cron  */10 UTC  (best-effort — GitHub drops runs)   │
Open-Meteo ─►│   node generate.js                                          │
        │    │    ├─ fetch prayer + weather data                            │
        │    │    ├─ Hijri date = API's date − 1 (HIJRI_OFFSET)             │
        │    │    ├─ render layout 1072×1448 @2× (headless Chromium)        │
        │    │    └─ downscale → 8-bit grayscale 600×800 → commit           │
        │    │         output/dashboard.png + output/meta.txt (day marker) │
        │    │                                                             │
        └────┼─────────────────────────────────────────────────────────────┘
             │
             │  raw.githubusercontent.com/…/output/…
             ▼
Kindle (600×800 panel, 167 ppi) — cron 5,20,35,50 * * * * (UTC)
  └─ /mnt/us/dashboard/update.sh   ← decides WHEN the network is used:
       ├─ once per day: first slot after midnight IST where meta.txt says
       │   the new day's render is published
       ├─ on every reboot (watcher's boot pass)
       ├─ on icon tap (instant fresh)
       └─ otherwise: repaint the cached PNG only (WiFi stays culled)
```

**Data freshness:** the dashboard is *daily* data — it is fetched once at day
rollover and stays up all day. The "upcoming prayer" highlight and weather
reflect the moment of the render; tapping the icon re-fetches the latest
render any time you want them current.

**Kindle-side behavior (exitable overlay):**

- Tapping the *Islamic Dashboard* icon → fresh fetch → home screen → the
  dashboard is painted full-screen.
- **Touching the screen exits** — the framework is never stopped, so the
  Kindle UI works normally. Tap the icon again to bring the dashboard back.
- The Kindle **sleeps like a normal Kindle** (idle auto-suspend, stock sleep
  flow) and wakes with the dashboard **auto-refreshed**.
- **The sleep image is the dashboard** — at suspend the framework picks a
  random sleep illustration, so `update.sh` overwrites all of them with the
  latest render (see *Sleep image* below).

---

## Stack

| Piece         | Tech                                                               |
| ------------- | ------------------------------------------------------------------ |
| Template      | `template.html` — self-contained HTML/CSS + inline SVG line art     |
| Renderer      | `generate.js` — Playwright (headless Chromium) + Sharp             |
| Prayer data   | [AlAdhan API](https://aladhan.com/prayer-times-api) — no API key    |
| Weather       | [Open-Meteo API](https://open-meteo.com) — no API key              |
| CI            | `.github/workflows/update-dashboard.yml` — cron every 10 min       |
| Output        | `output/dashboard.png` (600×800, 8-bit gray) + `output/meta.txt`   |

### Rendering details

1. Fetch AlAdhan timings (`method=1` Karachi, `school=1` Hanafi) and Open-Meteo
   weather for **Pulwama, India**.
2. **Hijri date = the API's date minus one day** (`HIJRI_OFFSET=-1`): the
   offset is applied by asking AlAdhan to convert *yesterday's* Gregorian date
   (`/v1/gToH`), so month lengths and month/year boundaries are handled by the
   API instead of arithmetic. (AlAdhan's Hijri runs a day ahead of local moon
   sighting in Pulwama.)
3. Inject data into `template.html`, render at **2×** on a 1072×1448 layout
   canvas (Bitter slab serif — uniform stroke width, no hairlines on e-ink),
   Lanczos-downscale to 600×800, convert to single-channel 8-bit grayscale.
4. Write `output/meta.txt`: the render's **IST day number**
   (`floor((unix + 19800) / 86400)`) — the device-side contract for "the new
   day's render is published".

### Time rules (important)

- All prayer times are the **raw API timestamps, never altered or padded** —
  Fajr, Dhuhr, Asr, Maghrib, Isha, Sunrise, Sunset.
- `Suhoor (End)` = exact Fajr · `Iftaar` = exact Maghrib.
- Prohibited windows: `After Fajr = Sunrise → Sunrise + 20 min`, `Zawāl =
  Dhuhr − 15 min → Dhuhr`, `Before Maghrib = Maghrib − 20 min → Maghrib`.
- Hijri date: API value **− 1 day** (see above).

---

## Configuration (env vars, all optional)

| Var        | Default       | Notes                                   |
| ---------- | ------------- | --------------------------------------- |
| `WIDTH`    | `1072`        | Output width (this deployment: `600`)   |
| `HEIGHT`   | `1448`        | Output height (this deployment: `800`)  |
| `RENDER_W` / `RENDER_H` | `1072` / `1448` | Internal layout canvas (always rendered here, then downscaled) |
| `SCALE`    | `2`           | Supersampling factor for text crispness |
| `CITY`     | `Pulwama`     | AlAdhan city                            |
| `COUNTRY`  | `India`       | AlAdhan country                         |
| `METHOD`   | `1`           | Calculation method (1 = Karachi)        |
| `SCHOOL`   | `1`           | Jurisprudence (1 = Hanafi, 0 = Shafi)   |
| `LAT`/`LON`| Pulwama coords| Fallback if city lookup fails           |
| `TZ_NAME`  | `Asia/Kolkata`| Timezone for "next prayer" logic + day marker |
| `HIJRI_OFFSET` | `-1`      | Hijri display offset in days (−1 = local moon sighting) |
| `OUT`      | `output/dashboard.png` | Output path                    |
| `THRESHOLD`| *(off)*       | e.g. `180` → crisp bilevel output       |
| `CONTRAST` | *(off)*       | e.g. `1.15` → linear contrast gain      |

## Local development

```bash
npm install
npx playwright install chromium
npm test                                  # pins the time rules (node:test, no browser needed)
WIDTH=600 HEIGHT=800 node generate.js    # writes output/dashboard.png + meta.txt
```

## GitHub Actions

The workflow runs every 10 minutes (plus manual `workflow_dispatch`), re-renders
the PNG, and commits it straight to `main`. Requires **Actions → Workflow
permissions → Read and write** (the workflow requests `contents: write`
explicitly).

> ⚠️ **GitHub's scheduler is best-effort** — during high load it drops queued
> `schedule` runs entirely. Measured over 2026-12-08 → 12-12: **7 scheduled
> runs out of ~576 ten-minute slots (≈99% dropped)**, including a 9-hour gap
> overnight on 11→12 Dec that left the dashboard a day stale. The `*/10`
> cadence is mitigation, not a cure; the device also self-heals *within a day*
> because it keeps polling `meta.txt` and fetches the moment the new day's
> render appears.
>
> **Consequence for the day marker:** because publication can lag a whole day,
> an icon tap must never advance `last-fetched-day` on a stale image — that
> would silence every cron retry until midnight. `update.sh` only stamps the
> marker when the published `meta.txt` day matches the device's day (pinned by
> `update.test.js`). A stale tap paints the old image and leaves cron free to
> keep retrying.
>
> If the staleness becomes routine, publish from a reliable scheduler instead
> of relying on `schedule` — any machine with `node` can run `npm run generate`
> and commit `output/`, and `workflow_dispatch` (`gh workflow run`) remains the
> manual override.

Keep the repo **public** so the Kindle can fetch without auth.

---

## Kindle setup

**Target device: Kindle Basic-class, 600×800 (167 PPI) panel.** For another
Kindle, check `cat /sys/class/graphics/fb0/modes` and set `WIDTH`/`HEIGHT`.
The Kindle's clock runs **IST (Asia/Kolkata)**; cron slots (`5,20,35,50` IST)
act as the day-rollover poller.

Everything on the device lives in `/mnt/us/dashboard/` (survives OTA updates
and is writable over **USB mass storage** too) plus one upstart job on the
rootfs that **update.sh re-installs automatically if it is missing or stale**
(OTA-proof).

### Install (SSH)

```bash
ssh kindle 'mkdir -p /mnt/us/dashboard'
scp kindle/update.sh kindle/wake-watcher.sh kindle/dashboard.conf kindle:/mnt/us/dashboard/
scp kindle/Dashboard.sh kindle:/mnt/us/documents/Dashboard.sh
ssh kindle 'mount -o remount,rw /; cp /mnt/us/dashboard/dashboard.conf /etc/upstart/dashboard.conf; mount -o remount,ro /; initctl stop dashboard; sleep 2; initctl start dashboard'
```

> **upstart quirk:** `initctl restart` reuses the *cached* job definition —
> after changing `dashboard.conf` you must `initctl stop` + `initctl start`
> (as above) for it to re-read the file.

### Sleep image (screensaver)

The firmware picks a **random illustration** (`bg_ss00..19.png`) from
`/usr/share/blanket/screensaver/` every time the Kindle suspends — writable
`/var/local` or `/mnt/us` screensaver folders are ignored on this firmware
(verified live). `update.sh` therefore overwrites **all 20 illustration
files** with the latest fetched render, so the Kindle sleeps showing the
dashboard no matter which one is picked. Refreshes happen on every new
fetch (boot, icon tap, day rollover); the staged copy
`/mnt/us/dashboard/ss_dashboard.png` doubles as an OTA self-heal marker.

Revert to stock illustrations:

```bash
ssh kindle 'mount -o remount,rw /; cp -p /mnt/us/dashboard/screensaver-backup/* /usr/share/blanket/screensaver/; mount -o remount,ro /'
```

### Install (no SSH — USB mass storage)

With the Kindle plugged into a computer, copy `update.sh`, `wake-watcher.sh`
and `dashboard.conf` into the `dashboard/` folder and `Dashboard.sh` into
`documents/`. Eject. The next cron slot runs the new script, which installs
the upstart job itself, revives SSH, and repaints. (While the Kindle is in
USB drive mode `/mnt/us` is unmounted device-side, so cron does nothing —
that is fine.)

### What `update.sh` does

1. **Self-heals the rootfs job** (copies `dashboard.conf` → `/etc/upstart/`,
   full stop/start so upstart re-reads it) and ensures the wake-watcher is
   alive.
2. Revives **dropbear** (SSH) + re-adds iptables accept rules — neither
   survives a reboot on this jailbreak.
3. Day bookkeeping: IST day number from the epoch; on cron slots, exits
   silently once today's fetch happened; otherwise polls `meta.txt` until the
   new day's render is published, then fetches. The day marker advances only
   when the fetched render's `meta.txt` day matches today — a stale icon-tap
   fetch paints but does not stamp, so cron keeps retrying.
4. **Repaint guard**: reads `com.lab126.appmgrd activeApp` and skips the
   repaint while you're in a reader/store/browser app (icon taps always
   paint). After a *reboot*, if the framework restored the scriptlet "book"
   (placeholder cover over the screen), it sends the framework home first —
   same lipc call KOReader uses on exit:
   `lipc-set-prop com.lab126.appmgrd start app://com.lab126.booklet.home`.
5. Paints with a full clear (`eips -c` + `eips -g`) and logs to
   `/mnt/us/dashboard/last-update.log`.

### `wake-watcher.sh`

Detects sleep/wake cycles without any kernel/lipc dependency: while suspended
every process is frozen, so a wall-clock jump between loop iterations is proof
of a sleep/wake cycle. On wake it repaints the cached dashboard instantly —
and fetches the new day's render first if the device slept across midnight.
After boot it waits ~75 s for the framework to settle, then shows the
dashboard.

---

## Behavior (exitable overlay — read this!)

The dashboard is **not an app** — it's an image painted onto the panel while
the framework stays alive.

| Action | Result |
| ------ | ------ |
| Tap the *Islamic Dashboard* icon | Fresh fetch → home screen flash → dashboard painted |
| Touch the screen while the dashboard shows | **Exits to the normal Kindle UI** (that's the exit) |
| Tap the icon again | Dashboard returns, freshly fetched |
| Idle wait | Kindle sleeps like normal — **stock screensaver/wallpaper shows** |
| Short-press power | Manual sleep — wallpaper shows, battery saved |
| Wake | Framework restores the home screen → **dashboard auto-repaints within seconds** (fresh data if the day rolled over) |
| Reboot | Boot → framework → last-read restore (scriptlet cover flash) → watcher sends it home and paints the fresh dashboard |
| Cron slots | Day-rollover poller only — one fetch per day, silent no-ops otherwise |

### Sleep, battery & WiFi nuances

- The device sleeps **normally** (`preventScreenSaver` is left to the
  framework; the v1–v3 always-on sticky flag is cleared automatically on the
  first v5 run). Expect normal Kindle battery life.
- The firmware **culls WiFi after a few idle minutes**. `update.sh` re-enables
  it only when a fetch is actually needed — so SSH is reachable mainly in
  windows after wake/boot/icon-tap/day-rollover slots.
- **dropbear (SSH) is not a boot service** — `update.sh` auto-revives it +
  firewall rules. After any reboot SSH returns within ≤15 min.
- If SSH is unreachable and you need file access immediately: **USB** — plug
  the cable, copy into `dashboard/` or `documents/`, eject.

### Debug trick: screenshot over SSH

`eips -k /tmp/wb.bin` dumps the e-ink working buffer. Its layout depends on
what owns the screen: with the framework stopped it is 4 stacked planes of
800×600 4-bpp (low nibble = even pixels, rotate 90°); with the framework
running it may be 8- or 16-bpp — if the decode looks like dithered noise, try
another format. The user's eyeball is the ground truth.

---

## Runbook

### Dark placeholder cover over the dashboard (after boot)

The framework re-opens the last-read item at boot — the scriptlet "book" — and
draws its placeholder cover. The watcher's boot pass sends the framework home
and repaints within ~75 s; tapping the icon does the same instantly. After
that the last active app is home, so later boots restore home directly.

### Crash dumps appearing as "books" on the home screen

Framework crashes leave `cvm_*.tgz` dumps in `documents/` and `cvm_*.core`
dumps at the volume root (both visible over USB). Purge:

```bash
ssh kindle 'initctl stop framework; rm -f /mnt/us/documents/cvm_*.tgz /mnt/us/cvm_*.core; rm -rf /mnt/us/documents/cvm_*.sdr; initctl start framework'
```

(the scanner drops their stale catalog rows once the files are gone)

**Never delete `JAILBROKEN.txt`** while glob-cleaning — it is the KMC jailbreak
marker (`Winterbreak2 Jailbreak`, 108 bytes). If lost, restore it exactly as
the installer writes it, or re-run the KMC hotfix (`/var/local/kmc/run_hotfix.sh`).
Also leave `My Clippings.txt` alone.

### SSH unreachable

1. The next cron slot / wake / icon tap revives dropbear (≤15 min).
2. Same network? (guest SSIDs with client isolation are invisible)
3. Full-subnet probe (the device ignores ping):
   `seq 2 254 | xargs -P 60 -I{} sh -c 'nc -z -G 2 192.168.1.{} 2222'`

### Icon missing after reboot

`ssh kindle 'initctl restart framework'`; if still missing, re-seed the
`cc.db` row by cloning the KOReader.sh `Entries` row with the new location
(`p_cdeKey` = `*` + `sha1(location)`; the catalog uses a custom `icu`
collation — register a stub collation when editing from a Mac).

---

## Repo layout

```
├── template.html                        # dashboard template + all SVG art
├── generate.js                          # fetch → inject → screenshot → grayscale + meta.txt
├── output/dashboard.png                 # the committed dashboard (latest render)
├── output/meta.txt                      # render's IST day number (device fetch contract)
├── kindle/update.sh                     # device-side brain: fetch policy, guard, paint
├── kindle/wake-watcher.sh               # sleep/wake detection → instant refresh
├── kindle/dashboard.conf                # upstart job (crond + watcher; self-installed)
├── kindle/Dashboard.sh                  # home-screen icon scriptlet (exitable overlay)
├── kindle/icon.png                      # 300×400 icon cover for the scriptlet
└── .github/workflows/update-dashboard.yml
```
