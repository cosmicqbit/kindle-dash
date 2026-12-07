# kindledash — Kindle E-Ink Islamic & Weather Dashboard

An automated pipeline that renders an **8-bit grayscale PNG dashboard** (prayer
times, Hijri date, fasting times, prohibited prayer times, weather, and an
engraved mountain skyline) for a jailbroken Kindle, refreshed automatically by
GitHub Actions. The Kindle simply pulls the latest image over HTTPS — no keys,
no server, no push.

**Latest image (always current):**

```
https://raw.githubusercontent.com/cosmicqbit/kindle-dash/main/output/dashboard.png
```

---

## End-to-end flow

```
        ┌──────────────────── GitHub (public repo) ───────────────────────┐
        │                                                                 │
AlAdhan ───►│ Actions cron  :00 / :30 UTC                                 │
Open-Meteo ─►│   node generate.js                                          │
        │    │    ├─ fetch prayer + weather data                            │
        │    │    ├─ render layout 1072×1448 @2× (headless Chromium)        │
        │    │    └─ downscale → 8-bit grayscale 600×800 → commit          │
        │    │         output/dashboard.png                                 │
        │    │                                                             │
        └────┼─────────────────────────────────────────────────────────────┘
             │
             │  raw.githubusercontent.com/…/output/dashboard.png
             ▼
Kindle (600×800 panel, 167 ppi) — cron  5,20,35,50 * * * *  (UTC)
  └─ /mnt/us/dashboard/update.sh
       ├─ revive dropbear + firewall rules   (SSH access)
       ├─ wake WiFi (firmware culls it when idle)
       ├─ curl latest PNG
       ├─ eips -c  (full clear — kills ghosting)
       ├─ eips -g  (repaint)
       └─ re-assert preventScreenSaver
```

**Data freshness:** CI renders at :00/:30; the Kindle repaints at
:05/:20/:35/:50 — worst case ~20 minutes stale, typically ~5.

**Home-screen icon (dashboard mode):** tapping the *Islamic Dashboard* icon
runs the scriptlet, which stops the Kindle UI entirely (see
[Dashboard mode](#dashboard-mode-modified-behavior)) and repaints instantly.

---

## Stack

| Piece         | Tech                                                               |
| ------------- | ------------------------------------------------------------------ |
| Template      | `template.html` — self-contained HTML/CSS + inline SVG line art     |
| Renderer      | `generate.js` — Playwright (headless Chromium) + Sharp             |
| Prayer data   | [AlAdhan API](https://aladhan.com/prayer-times-api) — no API key    |
| Weather       | [Open-Meteo API](https://open-meteo.com) — no API key              |
| CI            | `.github/workflows/update-dashboard.yml` — cron every 30 min       |
| Output        | `output/dashboard.png` — 600×800, 8-bit grayscale (1 channel)      |

### Rendering details

1. Fetch AlAdhan timings (`method=1` Karachi, `school=1` Hanafi) and Open-Meteo
   weather for **Pulwama, India**.
2. Inject data into `template.html` and render at **2×** on a fixed
   1072×1448 layout canvas (fonts chosen for uniform stroke width — Bitter
   slab serif — no hairlines on e-ink).
3. Lanczos-downscale to the device's native 600×800, then convert to
   single-channel 8-bit grayscale with Sharp.

### Time rules (important)

- All prayer times are the **raw API timestamps, never altered or padded** —
  Fajr, Dhuhr, Asr, Maghrib, Isha, Sunrise, Sunset.
- `Suhoor (End)` = exact Fajr · `Iftaar` = exact Maghrib.
- Prohibited windows: `After Fajr → until Sunrise`, `Zawāl = Dhuhr − 15 min →
  Dhuhr`, `Before Maghrib = Maghrib − 20 min → Maghrib`.
- The upcoming prayer pill and the Zawāl row get an e-ink-friendly highlight.

---

## Configuration (env vars, all optional)

| Var        | Default       | Notes                                   |
| ---------- | ------------- | --------------------------------------- |
| `WIDTH`    | `1072`        | Output width (px) — set to device panel size (this deployment: `600`) |
| `HEIGHT`   | `1448`        | Output height (px) — set to device panel size (this deployment: `800`) |
| `RENDER_W` / `RENDER_H` | `1072` / `1448` | Internal layout canvas (always rendered here, then downscaled) |
| `SCALE`    | `2`           | Supersampling factor for text crispness |
| `CITY`     | `Pulwama`     | AlAdhan city                            |
| `COUNTRY`  | `India`       | AlAdhan country                         |
| `METHOD`   | `1`           | Calculation method (1 = Karachi)        |
| `SCHOOL`   | `1`           | Jurisprudence (1 = Hanafi, 0 = Shafi)   |
| `LAT`/`LON`| Pulwama coords| Fallback if city lookup fails           |
| `TZ_NAME`  | `Asia/Kolkata`| Timezone for "next prayer" logic        |
| `OUT`      | `output/dashboard.png` | Output path                    |
| `THRESHOLD`| *(off)*       | e.g. `180` → crisp bilevel output       |
| `CONTRAST` | *(off)*       | e.g. `1.15` → linear contrast gain      |

## Local development

```bash
npm install
npx playwright install chromium
WIDTH=600 HEIGHT=800 node generate.js    # writes output/dashboard.png
```

## GitHub Actions

The workflow runs every 30 minutes (plus manual `workflow_dispatch`), re-renders
the PNG, and commits it straight to `main` — so the raw URL above always serves
the latest dashboard. Requires **Actions → Workflow permissions → Read and
write** (the workflow requests `contents: write` explicitly).

Keep the repo **public** so the Kindle can fetch without auth. (Private repo →
use a fine-grained read-only PAT in the Kindle's curl call instead.)

---

## Kindle setup (pull architecture)

**This deployment targets a Kindle Basic-class device with a 600×800 (167 PPI)
panel** — the workflow renders its 1072×1448 layout internally and downscales.
For another Kindle, check its panel via
`cat /sys/class/graphics/fb0/modes` and set `WIDTH`/`HEIGHT` accordingly.
The Kindle's clock runs in **UTC** here; cron slots (`5,20,35,50` UTC) fire 5
minutes after each GitHub render — always fresh.

### 1. Test manually over SSH (from your Mac)

```bash
ssh root@kindle
curl -sL "https://raw.githubusercontent.com/cosmicqbit/kindle-dash/main/output/dashboard.png" -o /tmp/dashboard.png
eips -c
eips -g /tmp/dashboard.png
```

(If curl complains about old SSL certificates on older firmware, add `-k`, or
install updated CA certs via KUAL/MRPI. On this device the CA bundle was fine.)

### 2. Install the pull script + cron

```bash
ssh kindle 'mkdir -p /mnt/us/dashboard /var/spool/cron/crontabs'
scp kindle/update.sh kindle:/mnt/us/dashboard/update.sh

# refresh every 15 min, 5 min after each CI render
ssh kindle 'printf "5,20,35,50 * * * * /bin/sh /mnt/us/dashboard/update.sh\n" > /tmp/ct && crontab /tmp/ct && crontab -l'
```

The script only redraws when the fetch produced a non-empty file (so a network
blip never flashes a broken screen), re-asserts `preventScreenSaver`, flashes a
full clear (`eips -c`) to kill ghosting, then draws, and appends a line to
`/mnt/us/dashboard/last-update.log` for debugging.

### 3. Make crond survive reboots (upstart job)

The stock firmware starts no cron daemon. `kindle/dashboard.conf` supervises
busybox `crond` under upstart (`respawn` included). The rootfs is ext3 mounted
read-only, so remount to install:

```bash
ssh kindle 'mount -o remount,rw /'
scp kindle/dashboard.conf kindle:/etc/upstart/dashboard.conf
ssh kindle 'mount -o remount,ro / && initctl start dashboard'
```

> ⚠️ OTA firmware updates can wipe `/etc/upstart/dashboard.conf` (rootfs) —
> re-run this step after an update if refreshes stop. The crontab and script on
> `/mnt/us` survive updates.

### 4. Keep the dashboard visible permanently

`update.sh` runs `lipc-set-prop com.lab126.powerd preventScreenSaver 1` on every
refresh, so the device never auto-suspends. To revert:

```bash
lipc-set-prop com.lab126.powerd preventScreenSaver 0
```

Trade-off: the device no longer sleeps, so expect more frequent charging.

### 5. Home-screen icon (dashboard mode)

The KMC-patched framework treats shell scripts in `/mnt/us/documents/*.sh` as
launchable home-screen icons (that's how the KOReader icon works). We install
one:

- `kindle/Dashboard.sh` — scriptlet with `# Name:` / `# Icon:` metadata. The
  icon cover is a 300×400 thumbnail of the dashboard itself
  (`kindle/icon.png`).
- Tapping it enters **dashboard mode** (see below): stops the Kindle UI, then
  fetches and paints the latest render full-screen.

Install:

```bash
scp kindle/Dashboard.sh kindle:/mnt/us/documents/Dashboard.sh
scp kindle/icon.png kindle:/mnt/us/documents/Dashboard.sh.sdr/icon.png
```

If the icon doesn't appear on the home screen, force a framework restart
(`ssh kindle 'initctl restart framework'`). On stubborn firmware, the content
catalog (`/var/local/cc.db`) can be seeded manually by cloning the KOReader.sh
`Entries` row with the new location (the row's `p_cdeKey` is
`*` + `sha1(location)`).

---

## Dashboard mode (modified Kindle behavior — read this!)

The dashboard is **not an app** — it's an image painted straight onto the e-ink
panel. Tapping the home-screen icon enters *dashboard mode*:

1. **The framework (home UI + reader) is stopped.** This matters because the
   Kindle treats the scriptlet as a "book": if the UI stayed alive, its reader
   would re-draw the scriptlet's cover page + a "0 %" progress badge right in
   the middle of the screen, on top of every repaint. With the UI stopped,
   nothing can ever draw over the image.
2. The latest render is fetched and painted with a full clear.
3. **Touches become inert** — there is no UI running to respond, so the screen
   cannot be disturbed.

### What works / what doesn't in dashboard mode

| Action | Result |
| ------ | ------ |
| Touch / swipe the screen | Nothing — dashboard stays (no UI to respond) |
| Short-press power | Device suspends — visually invisible (e-ink keeps the image; no screensaver can draw with the UI stopped). Wake → dashboard still there |
| Reboot | Boots into the **normal Kindle UI** (home screen, KOReader, etc.) |
| Cron | Keeps refreshing every 15 min — independent of the UI |

### Exiting dashboard mode

- **Hold the power button ~15 s** → force reboot → normal Kindle UI comes back.
- Or over SSH: `ssh kindle 'initctl start framework'`.

To re-enter: tap the *Islamic Dashboard* icon on the home screen.

### Boot timeline (what happens after every reboot)

1. Boot → framework starts → **the Kindle re-opens the last-read "book"**,
   which is our scriptlet — expect the cover thumbnail + "0 %" placeholder to
   flash over the screen. Harmless and temporary: the first cron refresh (≤15
   min) full-clears it, or just tap the icon to enter dashboard mode again.
2. `crond` starts (upstart job) and the first refresh runs within ≤15 min:
   revives dropbear + firewall rules, wakes WiFi, repaints, re-arms
   `preventScreenSaver`.
3. From that point the device is a self-maintaining dashboard again.

### Sleep & power nuances

- `preventScreenSaver=1` blocks the **idle auto-suspend** — verified at the
  `powerd` level, which runs independent of the stopped framework.
- The power button still works normally: short-press = manual suspend
  (visually invisible in dashboard mode), long-press = reboot menu.
- Even in the worst case (prop reset + auto-suspend), the e-ink keeps showing
  the last image — the only effect is paused updates until wake.
- Cost: the device stays awake 24/7 → charge every few days instead of weeks.

### WiFi & SSH nuances

- The firmware **culls WiFi after a few idle minutes**, even while the device
  is awake. `update.sh` re-enables it on every run — so the device is
  SSH-reachable mainly in windows right after each cron slot (and while you are
  actively using it).
- **dropbear (SSH) is not a boot service** on this jailbreak — it's KOReader's
  binary, started ad hoc. `update.sh` auto-revives it + re-adds the firewall
  accept rules (iptables clears at boot). After any reboot, SSH returns within
  ≤15 min without manual action.
- If SSH is unreachable and you need file access immediately: **USB** — plug
  the Kindle into a computer and copy files to the mounted volume
  (`documents/`, `dashboard/`), then eject.

### Debug trick: screenshot over SSH

`eips -k /tmp/wb.bin` dumps the working buffer: 4 stacked planes of
800×600 4-bit grayscale (landscape). To see the current screen, decode plane 0
(low nibble = even pixels, high nibble = odd pixels) and rotate 90°:

```bash
ssh kindle 'eips -k /tmp/wb.bin' && scp kindle:/tmp/wb.bin /tmp/wb.bin
node -e "
const sharp = require('sharp'); const fs = require('fs');
const buf = fs.readFileSync('/tmp/wb.bin'); const w = 800, h = 600;
const g = Buffer.alloc(w*h);
for (let i = 0; i < w*h; i++) {
  const b = buf[i >> 1];
  g[i] = ((i % 2 === 0) ? (b & 0xf) : (b >> 4) & 0xf) * 17;
}
sharp(g, {raw:{width:w,height:h,channels:1}}).rotate(90).png().toFile('/tmp/screen.png');
"
```

---

## Runbook

### Crash dumps appearing as "books" on the home screen

If the framework crashes (e.g. during framework restarts), it writes
`cvm_*.tgz` dumps into `/mnt/us/documents/` which the scanner shows as books.
Purge them — files, sidecars, and catalog rows:

```bash
ssh kindle 'initctl stop framework'
ssh kindle 'rm -f /mnt/us/documents/cvm_*.tgz; rm -rf /mnt/us/documents/cvm_*.sdr'
ssh kindle 'initctl start framework'   # scanner drops their stale rows
```

**Never delete `JAILBROKEN.txt`** while glob-cleaning `*.txt` files — it is the
KMC jailbreak marker (`Winterbreak2 Jailbreak`, 108 bytes). If lost, restore it
exactly as the installer writes it, or re-run the KMC hotfix
(`/var/local/kmc/run_hotfix.sh`). Also leave `My Clippings.txt` alone.

### SSH unreachable even though WiFi looks connected

1. dropbear may have died (it is not a boot service) — the next cron slot
   revives it (≤15 min), or start it manually:
   `ssh` won't help here… instead use the KOReader terminal:
   `cd /mnt/us/koreader && ./dropbear -R -p 2222 -P /tmp/db.pid`
2. Check the Kindle is on the **same network** as your Mac (a guest SSID or
   hotspot with client isolation is invisible to LAN scans).
3. Full-subnet probe (the device ignores ping):
   `seq 2 254 | xargs -P 60 -I{} sh -c 'nc -z -G 2 192.168.1.{} 2222'`

### Icon missing after reboot

The Kindle re-opens the last-read book at boot (see boot timeline) — the cover
flash is expected and self-heals. If the *icon itself* is missing from the home
grid: `ssh kindle 'initctl restart framework'`; if still missing, re-seed the
`cc.db` row (see step 5).

---

## Repo layout

```
├── template.html                        # dashboard template + all SVG art
├── generate.js                          # fetch → inject → screenshot → grayscale
├── output/dashboard.png                 # the committed dashboard (latest render)
├── kindle/update.sh                     # Kindle-side cron pull script
├── kindle/dashboard.conf                # upstart job supervising crond at boot
├── kindle/Dashboard.sh                  # home-screen icon scriptlet (dashboard mode)
├── kindle/icon.png                      # 300×400 icon cover for the scriptlet
└── .github/workflows/update-dashboard.yml
```
