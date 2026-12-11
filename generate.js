/**
 * kindledash — generate.js
 *
 * Fetches prayer times (AlAdhan) + weather (Open-Meteo), injects them into
 * template.html, renders it headless via Playwright at the target resolution,
 * and post-processes the screenshot into an 8-bit grayscale PNG suitable for
 * e-ink display via `eips -g`.
 *
 * Config via environment variables (all optional):
 *   WIDTH / HEIGHT   output resolution in px   (default 1072 / 1448)
 *   SCALE            device scale factor for supersampling (default 2)
 *   CITY / COUNTRY   AlAdhan location         (default Pulwama / India)
 *   METHOD           AlAdhan calc method      (default 1 = Karachi)
 *   SCHOOL           1 = Hanafi, 0 = Shafi    (default 1)
 *   LAT / LON        fallback coordinates     (default Pulwama 33.87405 / 74.89955)
 *   TZ_NAME          IANA timezone            (default Asia/Kolkata)
 *   HIJRI_OFFSET     Hijri display offset in days (default -1: the AlAdhan
 *                    Hijri calendar runs a day ahead of local moon sighting
 *                    in Pulwama, so 28 Jumādā is displayed as the 27th)
 *   OUT              output path              (default output/dashboard.png)
 *   THRESHOLD        optional 0-255 bilevel threshold for crisp 1-bit output
 *   CONTRAST         optional linear contrast gain, e.g. 1.15 (default off)
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

const env = process.env;

const CFG = {
  // Internal layout canvas — the template is tuned for 1072x1448 and always
  // renders there, then downscales to the device resolution below.
  renderWidth: Number(env.RENDER_W || 1072),
  renderHeight: Number(env.RENDER_H || 1448),
  // Final output resolution (the Kindle's native panel size).
  width: Number(env.WIDTH || 1072),
  height: Number(env.HEIGHT || 1448),
  scale: Number(env.SCALE || 2),
  city: env.CITY || 'Pulwama',
  country: env.COUNTRY || 'India',
  method: env.METHOD || '1',
  school: env.SCHOOL || '1',
  lat: env.LAT || '33.87405',
  lon: env.LON || '74.89955',
  timezone: env.TZ_NAME || 'Asia/Kolkata',
  hijriOffset: env.HIJRI_OFFSET !== undefined ? Number(env.HIJRI_OFFSET) : -1,
  out: env.OUT || 'output/dashboard.png',
  threshold: env.THRESHOLD ? Number(env.THRESHOLD) : null,
  contrast: env.CONTRAST ? Number(env.CONTRAST) : null,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function fetchJson(url, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
  }
  throw lastErr;
}

/** "05:53" | "05:53 (IST)" -> minutes since midnight */
function hhmmToMinutes(s) {
  const m = /(\d{1,2}):(\d{2})/.exec(String(s).trim());
  if (!m) throw new Error(`Unparseable time: ${s}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** minutes since midnight -> { t: "6:08", ap: "AM" } */
function fmt12(mins) {
  const m = ((mins % 1440) + 1440) % 1440;
  let h = Math.floor(m / 60);
  const ap = h < 12 ? 'AM' : 'PM';
  h = h % 12;
  if (h === 0) h = 12;
  const mm = String(m % 60).padStart(2, '0');
  return { t: `${h}:${mm}`, ap, full: `${h}:${mm} ${ap}` };
}

/** canonical display names for Hijri months (with diacritics) */
const HIJRI_MONTHS = {
  1: 'Muḥarram',
  2: 'Ṣafar',
  3: 'Rabīʿ al-Awwal',
  4: 'Rabīʿ al-Thānī',
  5: 'Jumādā al-Ūlā',
  6: 'Jumādā al-Ākhirah',
  7: 'Rajab',
  8: 'Shaʿbān',
  9: 'Ramaḍān',
  10: 'Shawwāl',
  11: 'Dhū al-Qaʿdah',
  12: 'Dhū al-Ḥijjah',
};

/** WMO weather code -> { id: template icon id, label } */
function wmoToIcon(code) {
  const c = Number(code);
  if (c === 0) return { id: 'sun', label: 'Clear' };
  if (c === 1) return { id: 'suncloud', label: 'Mostly Clear' };
  if (c === 2) return { id: 'suncloud', label: 'Partly Cloudy' };
  if (c === 3) return { id: 'cloud', label: 'Overcast' };
  if (c === 45 || c === 48) return { id: 'fog', label: 'Foggy' };
  if (c >= 51 && c <= 57) return { id: 'drizzle', label: 'Drizzle' };
  if (c === 61 || c === 80) return { id: 'rain', label: 'Light Rain' };
  if (c === 63 || c === 81) return { id: 'rain', label: 'Rain' };
  if ((c >= 65 && c <= 67) || c === 82) return { id: 'rain', label: 'Heavy Rain' };
  if (c >= 71 && c <= 77) return { id: 'snow', label: 'Snow' };
  if (c === 85 || c === 86) return { id: 'snow', label: 'Snow Showers' };
  if (c >= 95) return { id: 'storm', label: 'Thunderstorm' };
  return { id: 'cloud', label: 'Cloudy' };
}

/** current wall-clock time at CFG.timezone -> minutes since midnight */
function nowMinutesAt(tz) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
  const [h, m] = parts.split(':').map(Number);
  return h * 60 + m;
}

/** seconds between UTC and the given timezone right now (e.g. +19800 for IST) */
function tzOffsetSeconds(tz, date = new Date()) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p = {};
  for (const { type, value } of dtf.formatToParts(date)) p[type] = value;
  const asUTC = Date.UTC(+p.year, p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((asUTC - date.getTime()) / 1000);
}

/** Gregorian date `days` back (in CFG.timezone) as "DD-MM-YYYY" (AlAdhan format) */
function gregDaysAgo(days) {
  const d = new Date(Date.now() - days * 86400000);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: CFG.timezone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(d).filter((p) => p.type !== 'literal');
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${v.day}-${v.month}-${v.year}`;
}

/**
 * Hijri date for a Gregorian "DD-MM-YYYY", fetched from AlAdhan. Asking for
 * the previous day is how the display offset is applied — that way month
 * lengths, month boundaries and the year boundary are all handled by the
 * API instead of guessed arithmetic.
 */
async function fetchHijriFor(greg) {
  try {
    const j = await fetchJson(`https://api.aladhan.com/v1/gToH?date=${greg}`);
    const h = j?.data?.hijri;
    if (h?.day && h?.month?.number && h?.year) return h;
    throw new Error('gToH response missing hijri fields');
  } catch (err) {
    console.warn(`[aladhan] gToH failed (${err.message}); falling back to that day's timings`);
    const qs = `latitude=${CFG.lat}&longitude=${CFG.lon}&method=${CFG.method}&school=${CFG.school}`;
    const j = await fetchJson(`https://api.aladhan.com/v1/timings/${greg}?${qs}`);
    if (!j?.data?.date?.hijri) throw new Error('timings response missing hijri date');
    return j.data.date.hijri;
  }
}

// ---------------------------------------------------------------------------
// Data fetching
// ---------------------------------------------------------------------------

async function getPrayerTimes() {
  const qs = `method=${CFG.method}&school=${CFG.school}`;
  const cityUrl = `https://api.aladhan.com/v1/timingsByCity?city=${encodeURIComponent(CFG.city)}&country=${encodeURIComponent(CFG.country)}&${qs}`;
  const coordUrl = `https://api.aladhan.com/v1/timings?latitude=${CFG.lat}&longitude=${CFG.lon}&${qs}`;

  try {
    const j = await fetchJson(cityUrl);
    const t = j?.data?.timings;
    if (t && t.Fajr && t.Dhuhr) {
      console.log(`[aladhan] city lookup OK (meta lat/lon: ${j.data.meta.latitude},${j.data.meta.longitude})`);
      return j.data;
    }
    throw new Error('city response missing timings');
  } catch (err) {
    console.warn(`[aladhan] city lookup failed (${err.message}); falling back to coordinates`);
    const j = await fetchJson(coordUrl);
    if (!j?.data?.timings) throw new Error('AlAdhan coordinate response missing timings');
    return j.data;
  }
}

async function getWeather() {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${CFG.lat}&longitude=${CFG.lon}` +
    `&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min` +
    `&timezone=${encodeURIComponent(CFG.timezone)}&forecast_days=1`;
  const j = await fetchJson(url);
  if (!j?.current || !j?.daily) throw new Error('Open-Meteo response missing fields');
  return j;
}

// ---------------------------------------------------------------------------
// Template injection
// ---------------------------------------------------------------------------

function buildTokens(aladhan, weather, hijri) {
  const t = aladhan.timings;
  const g = aladhan.date.gregorian;
  const h = hijri;

  // --- prayer times: RAW, never altered ---
  const prayers = {
    FAJR: hhmmToMinutes(t.Fajr),
    DHUHR: hhmmToMinutes(t.Dhuhr),
    ASR: hhmmToMinutes(t.Asr),
    MAGHRIB: hhmmToMinutes(t.Maghrib),
    ISHA: hhmmToMinutes(t.Isha),
  };
  const sunrise = hhmmToMinutes(t.Sunrise);
  const sunset = hhmmToMinutes(t.Sunset);

  // --- active (upcoming) prayer ---
  const order = ['FAJR', 'DHUHR', 'ASR', 'MAGHRIB', 'ISHA'];
  const nowMin = nowMinutesAt(CFG.timezone);
  let active = 'FAJR'; // after Isha -> next is tomorrow's Fajr
  for (const key of order) {
    if (prayers[key] > nowMin) {
      active = key;
      break;
    }
  }

  // --- prohibited times ---
  // After Fajr: [exact Sunrise] – [Sunrise + 20 min]
  const afterFajrEnd = sunrise + 20;
  const afterFajr = `${fmt12(sunrise).t} – ${fmt12(afterFajrEnd).full}`;
  // Zawāl: [Dhuhr - 15 min] – [exact Dhuhr]
  const zawalStart = prayers.DHUHR - 15;
  const zawal = `${fmt12(zawalStart).t} – ${fmt12(prayers.DHUHR).full}`;
  // Before Maghrib: [Maghrib - 20 min] – [exact Maghrib]
  const beforeMaghribStart = prayers.MAGHRIB - 20;
  const beforeMaghrib = `${fmt12(beforeMaghribStart).t} – ${fmt12(prayers.MAGHRIB).full}`;

  // --- fasting: Suhoor = exact Fajr, Iftaar = exact Maghrib ---
  const suhoor = fmt12(prayers.FAJR).full;
  const iftaar = fmt12(prayers.MAGHRIB).full;

  // --- gregorian date: "07-12-2026" -> "07-12-26" ---
  const [gd, gm, gy] = g.date.split('-');
  const gregShort = `${gd}-${gm}-${String(gy).slice(-2)}`;

  // --- weather ---
  const wx = wmoToIcon(weather.current.weather_code);
  const temp = Math.round(weather.current.temperature_2m);
  const hi = Math.round(weather.daily.temperature_2m_max[0]);
  const lo = Math.round(weather.daily.temperature_2m_min[0]);

  const tokens = {
    PAGE_W: String(CFG.renderWidth),
    PAGE_H: String(CFG.renderHeight),
    LOCATION: CFG.city,
    PRAYER_LOCATION: CFG.city,
    HIJRI_DAY: String(Number(h.day)),
    HIJRI_MONTH: HIJRI_MONTHS[Number(h.month.number)] || h.month.en,
    HIJRI_YEAR: String(Number(h.year)),
    GREG_DATE: gregShort,
    GREG_WEEKDAY: g.weekday.en,
    TEMP: String(temp),
    WX_LABEL: wx.label,
    WX_ICON_ID: wx.id,
    WX_HIGH: String(hi),
    WX_LOW: String(lo),
    SUNRISE: fmt12(sunrise).full,
    SUNSET: fmt12(sunset).full,
    AFTER_FAJR: afterFajr,
    ZAVAL: zawal,
    BEFORE_MAGHRIB: beforeMaghrib,
    SUHOOR: suhoor,
    IFTAAR: iftaar,
  };
  for (const key of order) {
    const f = fmt12(prayers[key]);
    tokens[`P_${key}_T`] = f.t;
    tokens[`P_${key}_AP`] = f.ap;
    tokens[`C_${key}`] = key === active ? 'active' : '';
  }

  return { tokens, debug: { nowMin, active, wx, temp, hi, lo } };
}

function injectTemplate(tpl, tokens) {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in tokens)) throw new Error(`No token value for {{${k}}}`);
    return tokens[k];
  });
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

async function render(htmlPath) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: CFG.renderWidth, height: CFG.renderHeight },
      deviceScaleFactor: CFG.scale,
    });
    await page.goto(`file://${htmlPath}`, { waitUntil: 'networkidle', timeout: 60000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    return await page.screenshot({
      clip: { x: 0, y: 0, width: CFG.renderWidth, height: CFG.renderHeight },
    });
  } finally {
    await browser.close();
  }
}

async function postProcess(png) {
  let img = sharp(png);
  if (CFG.width !== CFG.renderWidth || CFG.height !== CFG.renderHeight) {
    // downscale (supersampled) to the device's native panel resolution
    img = img.resize(CFG.width, CFG.height, { kernel: 'lanczos3' });
  }
  if (CFG.contrast) img = img.linear(CFG.contrast, 128 * (1 - CFG.contrast));
  img = img.grayscale(true).toColourspace('b-w'); // 8-bit grayscale, single channel
  if (CFG.threshold !== null) img = img.threshold(CFG.threshold);
  return img.png({ compressionLevel: 9 }).toBuffer();
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  console.log(
    `[config] layout ${CFG.renderWidth}x${CFG.renderHeight} @${CFG.scale}x -> out ${CFG.width}x${CFG.height} | ${CFG.city}, ${CFG.country} | method=${CFG.method} school=${CFG.school} | tz=${CFG.timezone}`
  );

  const [aladhan, weather] = await Promise.all([getPrayerTimes(), getWeather()]);

  // Hijri display date = AlAdhan's date shifted by HIJRI_OFFSET days.
  // Implemented by converting the shifted Gregorian date instead of doing
  // day arithmetic on the Hijri calendar itself.
  let hijri = aladhan.date.hijri;
  if (CFG.hijriOffset !== 0) {
    try {
      hijri = await fetchHijriFor(gregDaysAgo(-CFG.hijriOffset));
    } catch (err) {
      console.warn(`[hijri] adjustment fetch failed (${err.message}); using crude decrement`);
      const d = Number(hijri.day);
      hijri = { ...hijri, day: String(d > 1 ? d - 1 : d) };
    }
  }

  const { tokens, debug } = buildTokens(aladhan, weather, hijri);

  const tpl = readFileSync(path.resolve('template.html'), 'utf8');
  const html = injectTemplate(tpl, tokens);
  const htmlPath = path.resolve('output/dashboard.html');
  mkdirSync(path.dirname(htmlPath), { recursive: true });
  writeFileSync(htmlPath, html);

  console.log(`[data] hijri: ${tokens.HIJRI_DAY} ${tokens.HIJRI_MONTH} ${tokens.HIJRI_YEAR} | ${tokens.GREG_DATE} ${tokens.GREG_WEEKDAY}`);
  console.log(`[data] fajr=${tokens.P_FAJR_T} ${tokens.P_FAJR_AP} dhuhr=${tokens.P_DHUHR_T} ${tokens.P_DHUHR_AP} asr=${tokens.P_ASR_T} ${tokens.P_ASR_AP} maghrib=${tokens.P_MAGHRIB_T} ${tokens.P_MAGHRIB_AP} isha=${tokens.P_ISHA_T} ${tokens.P_ISHA_AP}`);
  console.log(`[data] sunrise=${tokens.SUNRISE} sunset=${tokens.SUNSET} zawal=${tokens.ZAVAL} suhoor=${tokens.SUHOOR} iftaar=${tokens.IFTAAR}`);
  console.log(`[data] weather: ${tokens.TEMP}°C ${tokens.WX_LABEL} (H:${tokens.WX_HIGH} L:${tokens.WX_LOW}) icon=${tokens.WX_ICON_ID} | now=${debug.nowMin}min active=${debug.active}`);

  const shot = await render(htmlPath);
  const png = await postProcess(shot);

  const outPath = path.resolve(CFG.out);
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, png);

  // Device contract: output/meta.txt tells the Kindle which day this render
  // belongs to, so it can fetch exactly once per day instead of polling all
  // day. Day number = floor((unix time + tz offset) / 86400) in CFG.timezone
  // — pure integer math the Kindle can reproduce with busybox alone.
  const tzOff = tzOffsetSeconds(CFG.timezone);
  const renderDay = Math.floor((Date.now() / 1000 + tzOff) / 86400);
  const renderIso = new Intl.DateTimeFormat('en-CA', {
    timeZone: CFG.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  writeFileSync(path.resolve('output/meta.txt'), `day=${renderDay}\ndate=${renderIso}\n`);

  const meta = await sharp(png).metadata();
  console.log(`[done] ${outPath} (${meta.width}x${meta.height}, ${meta.channels} channel(s), ${(png.length / 1024).toFixed(0)} KB) | day ${renderDay} (${renderIso})`);
}

export { buildTokens, injectTemplate };

// Render only when run as a script (`node generate.js`), not when a test
// imports this file for buildTokens / injectTemplate.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[fatal]', err);
    process.exitCode = 1;
  });
}
