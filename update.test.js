/**
 * kindledash — update.test.js   (run: `npm test`)
 *
 * Pins the Kindle-side fetch policy around the day marker. The bug this
 * guards against: GitHub may not have published today's render yet, an icon
 * tap (`launch`) fetches the *old* image anyway, and stamping the day marker
 * with it silences every later cron retry until midnight — the device then
 * shows yesterday's dashboard all day with no further attempts.
 *
 * The real kindle/update.sh runs here against stub Kindle binaries
 * (lipc-*, eips, curl), so the assertions cover the actual shell logic.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, cpSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL('./kindle/update.sh', import.meta.url));

/** same formula update.sh uses: IST day number from the UTC epoch */
function istDay(ms = Date.now()) {
  return Math.floor((ms / 1000 + 19800) / 86400);
}

/** minimal Kindle stand-in: stub commands on PATH, fake base/run dirs */
function harness({ publishedDay, stateDay = null }) {
  const root = mkdtempSync(path.join(tmpdir(), 'kindledash-test-'));
  const base = path.join(root, 'base');
  const rundir = path.join(root, 'run');
  const bin = path.join(root, 'bin');
  const ss = path.join(root, 'screensaver');
  for (const d of [base, rundir, bin, ss]) mkdirSync(d, { recursive: true });

  // identical conf on both sides -> skip the self-heal/restart branch
  writeFileSync(path.join(base, 'dashboard.conf'), '# test conf\n');
  const upstart = path.join(root, 'dashboard.conf');
  writeFileSync(upstart, '# test conf\n');

  // the "published" artifacts the stubbed curl serves
  writeFileSync(path.join(root, 'meta.txt'), `day=${publishedDay}\ndate=whatever\n`);
  writeFileSync(path.join(root, 'dashboard.png'), 'fake-png-bytes');

  const stub = (name, body) => {
    const p = path.join(bin, name);
    writeFileSync(p, `#!/bin/sh\n${body}\n`);
    chmodSync(p, 0o755);
  };
  // curl: -o <file> <url>; serve meta.txt or the png depending on the URL
  stub('curl', `out=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift 2;; -*) shift;; *) url="$1"; shift;; esac
done
case "$url" in
  *meta.txt*) cp "${root}/meta.txt" "$out" ;;
  *) cp "${root}/dashboard.png" "$out" ;;
esac
exit 0`);
  stub('lipc-get-prop', `case "$2" in
  cmState) echo CONNECTED ;;
  activeApp) echo com.lab126.booklet.home ;;
esac
exit 0`);
  stub('lipc-set-prop', 'exit 0');
  stub('eips', 'echo eips "$@" >> "$KINDLE_DASH_BASE/eips.log"');
  stub('mount', 'exit 0');
  stub('iptables', 'exit 0');
  stub('setsid', 'shift; "$@" ; exit 0');
  stub('pgrep', 'echo 4242'); // wake-watcher "already running"
  stub('sync', 'exit 0');

  const env = {
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    KINDLE_DASH_BASE: base,
    KINDLE_DASH_RUN: rundir,
    KINDLE_DASH_UPSTART_CONF: upstart,
    KINDLE_DASH_SS_DIR: ss,
  };
  if (stateDay !== null) writeFileSync(path.join(base, 'last-fetched-day'), `${stateDay}\n`);

  return {
    root,
    env,
    run: (mode) => run('/bin/sh', [SCRIPT, mode], { env }),
    state: () => {
      const p = path.join(base, 'last-fetched-day');
      return existsSync(p) ? readFileSync(p, 'utf8').trim() : null;
    },
    log: () => {
      const p = path.join(base, 'last-update.log');
      return existsSync(p) ? readFileSync(p, 'utf8') : '';
    },
    painted: () => {
      const p = path.join(base, 'eips.log');
      return existsSync(p) ? readFileSync(p, 'utf8') : '';
    },
  };
}

test('launch paints but does NOT stamp the day when today is unpublished', async () => {
  const today = istDay();
  const h = harness({ publishedDay: today - 1, stateDay: today - 1 });

  await h.run('launch');

  assert.match(h.painted(), /-g/, 'the tap still paints the cached image');
  assert.equal(h.state(), String(today - 1), 'day marker must stay at yesterday');
  assert.match(h.log(), new RegExp(`day ${today} stays unfetched`));
});

test('cron after a stale launch retries and stamps once today is published', async () => {
  const today = istDay();
  // device state after the stale launch above
  const h = harness({ publishedDay: today, stateDay: today - 1 });

  await h.run('cron');

  assert.equal(h.state(), String(today), 'cron must fetch and stamp today');
  assert.doesNotMatch(h.log(), /already fetched/);
});

test('launch stamps the day when today IS published', async () => {
  const today = istDay();
  const h = harness({ publishedDay: today, stateDay: today - 1 });

  await h.run('launch');

  assert.equal(h.state(), String(today));
  assert.match(h.painted(), /-g/);
});

test('cron stays a silent no-op once today is already fetched', async () => {
  const today = istDay();
  const h = harness({ publishedDay: today, stateDay: today });

  await h.run('cron');

  assert.match(h.log(), new RegExp(`already fetched day ${today}`));
  assert.doesNotMatch(h.painted(), /-g/, 'no repaint on a no-op slot');
});
