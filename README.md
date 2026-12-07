# kindledash — Kindle E-Ink Islamic & Weather Dashboard

An automated pipeline that renders an **8-bit grayscale PNG dashboard** (prayer
times, Hijri date, fasting times, prohibited prayer times, weather, and an
engraved mountain skyline) for a jailbroken Kindle, updated every 30 minutes by
GitHub Actions. The Kindle simply pulls the latest image over HTTPS — no keys,
no server, no push.

**Latest image (always current):**

```
https://raw.githubusercontent.com/cosmicqbit/kindle-dash/main/output/dashboard.png
```

## Stack

| Piece         | Tech                                                               |
| ------------- | ------------------------------------------------------------------ |
| Template      | `template.html` — self-contained HTML/CSS + inline SVG line art     |
| Renderer      | `generate.js` — Playwright (headless Chromium) + Sharp             |
| Prayer data   | [AlAdhan API](https://aladhan.com/prayer-times-api) — no API key    |
| Weather       | [Open-Meteo API](https://open-meteo.com) — no API key              |
| CI            | `.github/workflows/update-dashboard.yml` — cron every 30 min       |
| Output        | `output/dashboard.png` — 1072×1448, 8-bit grayscale (1 channel)    |

## Rendering pipeline

1. Fetch AlAdhan timings (`method=1` Karachi, `school=1` Hanafi) and Open-Meteo
   current weather + daily high/low for **Pulwama, India**.
2. Inject data into `template.html` (rendered at **2×** then Lanczos-downscaled
   for crisp text).
3. Post-process with Sharp → single-channel 8-bit grayscale PNG, optimized for
   `eips -g`.

### Time rules (important)

- All displayed times are the **raw API timestamps, never altered or padded** —
  Fajr, Dhuhr, Asr, Maghrib, Isha, Sunrise, Sunset.
- `Suhoor (End)` = exact Fajr · `Iftaar` = exact Maghrib.
- Prohibited windows: `After Fajr → until Sunrise`, `Zawāl = Dhuhr − 15 min →
  Dhuhr`, `Before Maghrib = Maghrib − 20 min → Maghrib`.
- The upcoming prayer pill and the Zawāl row get an e-ink-friendly highlight.

## Configuration (env vars, all optional)

| Var        | Default       | Notes                                   |
| ---------- | ------------- | --------------------------------------- |
| `WIDTH`    | `1072`        | Output width (px) — set to device panel size (this deployment: `600`) |
| `HEIGHT`   | `1448`        | Output height (px) — set to device panel size (this deployment: `800`) |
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
node generate.js          # writes output/dashboard.png
```

## GitHub Actions

The workflow runs every 30 minutes (plus manual `workflow_dispatch`), re-renders
the PNG, and commits it straight to `main` — so the raw URL above always serves
the latest dashboard. Requires **Actions → Workflow permissions → Read and
write** (or the default `GITHUB_TOKEN` with `contents: write`, which the
workflow requests explicitly).

Keep the repo **public** so the Kindle can fetch without auth. (Private repo →
use a fine-grained read-only PAT in the Kindle's curl call instead.)

## Kindle hookup (pull architecture)

**This deployment targets a Kindle Basic-class device with a 600×800 (167 PPI)
panel** — the workflow renders its 1072×1448 layout internally and downscales
(`WIDTH=600 HEIGHT=800` env in the workflow). For another Kindle, check its
panel via `cat /sys/class/graphics/fb0/modes` and set `WIDTH`/`HEIGHT`
accordingly. The Kindle's clock runs in UTC here, so the `5,35` cron fires
5 minutes after each GitHub render (which lands at :00/:30 UTC) — always fresh.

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

# production schedule — refresh every 15 min, 5 min after each CI render
ssh kindle 'printf "5,20,35,50 * * * * /bin/sh /mnt/us/dashboard/update.sh\n" > /tmp/ct && crontab /tmp/ct && crontab -l'
```

The script only redraws when the fetch produced a non-empty file (so a network
blip never flashes a broken screen), re-asserts `preventScreenSaver`, flashes a
full clear (`eips -c`) to kill ghosting, then draws, and appends a line to
`/mnt/us/dashboard/last-update.log` for debugging.

### 5. Home-screen icon (tap to show + quick refresh)

The KMC-patched framework treats shell scripts in `/mnt/us/documents/*.sh` as
launchable home-screen icons (that's how the KOReader icon works). We install
one:

- `kindle/Dashboard.sh` — scriptlet with `# Name:` / `# Icon:` metadata. The
  icon cover is a 300×400 thumbnail of the dashboard itself
  (`kindle/icon.png`).
- Tapping it enters **dashboard mode**: the framework is stopped (so the
  reader can't redraw its "cover page" over the image, and touches become
  inert), then the latest render is fetched and painted full-screen.

**Exiting dashboard mode:** hold the power button ~15 s (force reboot → normal
Kindle UI), or run `ssh kindle 'initctl start framework'`. The 15-minute cron
keeps refreshing the screen either way.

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

### How it behaves on the device (read this!)

The dashboard is **not an app** — there is nothing to launch or open. It's an
image painted straight onto the e-ink panel by cron. Consequences:

- **Don't touch it and it stays forever.** E-ink is persistent; the image just
  sits there with zero power.
- **Touching the screen wakes the stock UI underneath** (home screen, KOReader,
  or an internal screen like the "TRML local test" page) which paints *over*
  the dashboard. That's expected — nothing broke.
- **It self-heals**: cron repaints every 15 minutes (`5,20,35,50` past each
  hour), so the dashboard always returns on its own.
- **Instant manual refresh from the device**: open **KOReader → tools (wrench
  icon) → Terminal emulator** and run
  `/bin/sh /mnt/us/dashboard/update.sh` — the dashboard repaints over
  whatever is on screen.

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

### Crash dumps on the home screen

If the framework ever crashes (e.g. during framework restarts), it writes
`cvm_*.tgz` dumps into `/mnt/us/documents/` which the scanner shows as books.
Purge them — files, sidecars, and catalog rows:

```bash
ssh kindle 'initctl stop framework'
ssh kindle 'rm -f /mnt/us/documents/cvm_*.tgz; rm -rf /mnt/us/documents/cvm_*.sdr'
ssh kindle 'initctl start framework'   # scanner drops their stale rows
```

**Never delete `JAILBROKEN.txt`** while glob-cleaning `*.txt` files — it is the
KMC jailbreak marker (`Winterbreak2 Jailbreak`). If lost, restore it exactly as
the installer writes it (`You are jailbroken! / (jb.sh v2.6.0) / … /
Winterbreak2 Jailbreak` — 108 bytes) or re-run the KMC hotfix.

### 4. Keep the dashboard visible permanently

`update.sh` runs `lipc-set-prop com.lab126.powerd preventScreenSaver 1` on every
refresh, so the display never sleeps to the book-cover screensaver. To revert:

```bash
lipc-set-prop com.lab126.powerd preventScreenSaver 0
```

Trade-off: the device no longer sleeps, so expect more frequent charging.

## Repo layout

```
├── template.html                        # dashboard template + all SVG art
├── generate.js                          # fetch → inject → screenshot → grayscale
├── output/dashboard.png                 # the committed dashboard (latest render)
├── kindle/update.sh                     # Kindle-side cron pull script
├── kindle/dashboard.conf                # upstart job supervising crond at boot
└── .github/workflows/update-dashboard.yml
```
