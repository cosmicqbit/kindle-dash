/**
 * kindledash — generate.test.js   (run: `npm test`)
 *
 * Pins the prohibited-times rule that the dashboard gets wrong silently:
 * the After Fajr window is a range from sunrise to 20 minutes after it, in
 * the same "h:mm – h:mm AM" shape as the two rows beneath it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildTokens, injectTemplate } from './generate.js';

// AlAdhan `timingsByCity` data for Pulwama, 11-12-2026 (method=1 Karachi,
// school=1 Hanafi), plus the Hijri date AlAdhan returns for 10-12-2026 — the
// previous day, which is how HIJRI_OFFSET=-1 is applied.
const aladhan = {
  timings: {
    Fajr: '05:56', Sunrise: '07:25', Dhuhr: '12:24', Asr: '15:44', Sunset: '17:22',
    Maghrib: '17:22', Isha: '18:51', Imsak: '05:46', Midnight: '00:23',
    Firstthird: '22:03', Lastthird: '02:44',
  },
  date: {
    gregorian: {
      date: '11-12-2026', format: 'DD-MM-YYYY', day: '11',
      weekday: { en: 'Friday' }, month: { number: 12, en: 'December' }, year: '2026',
      designation: { abbreviated: 'AD', expanded: 'Anno Domini' }, lunarSighting: false,
    },
  },
};
const hijri = { day: '1', month: { number: 7, en: 'Rajab', ar: 'رَجَب', days: 30 }, year: '1448' };
// Open-Meteo forecast for the same day
const weather = {
  utc_offset_seconds: 19800, timezone: 'Asia/Kolkata', timezone_abbreviation: 'GMT+5:30', elevation: 1648.0,
  current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: '°C', weather_code: 'wmo code' },
  current: { time: '2026-12-11T22:00', interval: 900, temperature_2m: 0.1, weather_code: 3 },
  daily_units: { time: 'iso8601', temperature_2m_max: '°C', temperature_2m_min: '°C' },
  daily: { time: ['2026-12-11'], temperature_2m_max: [4.2], temperature_2m_min: [-2.0] },
};

/** visible text of the prohibited-times row labelled `label` on the rendered page */
function prohibitedRowText(html, label) {
  const at = html.indexOf(`<span>${label}</span>`);
  assert.notEqual(at, -1, `no prohibited-times row labelled "${label}"`);
  const row = html.slice(html.lastIndexOf('<div', at), html.indexOf('</div>', at));
  return row.replace(/<[^>]+>/g, '');
}

test('After Fajr is a range from sunrise to 20 minutes after it', () => {
  const { tokens } = buildTokens(aladhan, weather, hijri);
  const html = injectTemplate(readFileSync(new URL('./template.html', import.meta.url), 'utf8'), tokens);

  assert.equal(prohibitedRowText(html, 'After Fajr'), 'After Fajr7:25 – 7:45 AM');
});
