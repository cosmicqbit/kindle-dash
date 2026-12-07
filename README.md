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
  Dhuhr`, `After Asr → until Sunset`.
- The upcoming prayer pill and the Zawāl row get an e-ink-friendly highlight.

## Configuration (env vars, all optional)

| Var        | Default       | Notes                                   |
| ---------- | ------------- | --------------------------------------- |
| `WIDTH`    | `1072`        | Output width (px)                       |
| `HEIGHT`   | `1448`        | Output height (px) — 300 PPI Kindle     |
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

### 1. Test manually over SSH (from your Mac)

```bash
ssh root@kindle
curl -sL "https://raw.githubusercontent.com/cosmicqbit/kindle-dash/main/output/dashboard.png" -o /tmp/dashboard.png
eips -c
eips -g /tmp/dashboard.png
```

(If curl complains about old SSL certificates on older firmware, add `-k`, or
install updated CA certs via KUAL/MRPI.)

### 2. Automate with cron

Copy `kindle/update.sh` to the Kindle at `/mnt/us/dashboard/update.sh`, then:

```bash
chmod +x /mnt/us/dashboard/update.sh
crontab -e
# add:
0 * * * * /bin/sh /mnt/us/dashboard/update.sh
```

The script only redraws when the fetch produced a non-empty file, so a network
blip never flashes a broken screen. Hourly redraws are gentle on the e-ink;
`eips -c` clears ghosting each refresh.

### 3. Keep the dashboard visible permanently

Disable the screensaver (add to your startup script or run once over SSH):

```bash
lipc-set-prop com.lab126.powerd preventScreenSaver 1
```

To revert: `lipc-set-prop com.lab126.powerd preventScreenSaver 0`.

## Repo layout

```
├── template.html                        # dashboard template + all SVG art
├── generate.js                          # fetch → inject → screenshot → grayscale
├── output/dashboard.png                 # the committed dashboard (latest render)
├── kindle/update.sh                     # Kindle-side cron pull script
└── .github/workflows/update-dashboard.yml
```
