// detection-report.js — the lab as a detector's test rig.
// Reads every recorded run (server runs in data/runs.json and every
// device's search history in data/devices.json) and answers, from
// Google's own responses, what happened: 200 / 429 / sorry page /
// CAPTCHA / empty DOM — and what that proves and does NOT prove.
//
// What this report honestly proves:
//   - a real browser can open Google, type, scroll, click and dwell,
//     and Google returns a real results page (mechanism: proven);
//   - Google also flags such traffic (sorry page, 429, CAPTCHA) and
//     the lab logs exactly when, on which IP and which profile.
// What it does NOT prove:
//   - making a keyword trend or rank #1 from one machine. Trends
//     and #1 need massive numbers of distinct, real people searching
//     at the same time, plus news coverage, clicks from many different
//     networks and locations, and history. 20 devices x 500 searches
//     a day = 10,000 searches a day — a rounding error against
//     billions of daily searches — and searches that share one IP /
//     network, one timing pattern or one fingerprint pool are
//     correlated and discounted or flagged by Google, not counted as
//     10,000 independent people. Any reviewer told otherwise is being
//     sold a toy. The lab is useful exactly as a test rig: run it,
//     watch what Google does, and learn how such traffic is spotted.
//
// Run: npm run detection-report
// Output: data/detection-report.json + a plain-language summary.
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '..', 'data');
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }

const serverRuns = readJson(path.join(DATA, 'runs.json'), []);
const devices = readJson(path.join(DATA, 'devices.json'), []);

// Device history entries are individual searches.
const deviceSearches = devices.flatMap((d) => (d.history || []).map((h) => ({
  deviceId: d.id, profileId: d.profileId, keyword: h.keyword, kind: h.kind,
  status: h.status, detection_event: h.status === 'blocked' ? 'blocked (see server log)' : 'none',
  dwellSec: h.dwellSec, at: h.at,
})));

const all = [
  ...serverRuns.map((r) => ({ source: 'server', ...r })),
  ...deviceSearches.map((r) => ({ source: 'device', ...r })),
];
const count = (fn) => all.filter(fn).length;
const byStatus = {};
for (const r of all) byStatus[r.status || 'unknown'] = (byStatus[r.status || 'unknown'] || 0) + 1;
const byDetection = {};
for (const r of all) byDetection[r.detection_event || 'none'] = (byDetection[r.detection_event || 'none'] || 0) + 1;
const byProfile = {};
for (const r of all) { const p = r.profileId || (r.fingerprint && r.fingerprint.profileId) || 'unknown'; byProfile[p] = (byProfile[p] || 0) + 1; }

const report = {
  generatedAt: new Date().toISOString(),
  totalSearches: all.length,
  serverRuns: serverRuns.length,
  deviceSearches: deviceSearches.length,
  devices: devices.length,
  byStatus,
  byDetection,
  byProfile,
  blocked: count((r) => r.status === 'blocked'),
  ok: count((r) => r.status === 'ok'),
  verdict: {
    mechanismProven: count((r) => r.status === 'ok') > 0,
    detectionSeen: count((r) => r.status === 'blocked') > 0,
    trendingOrNumberOneProven: false,
    note: 'Trending / #1 globally cannot be proven or delivered from one machine. See the header of this script and the README: the lab is a detector\'s test rig, not a ranking machine.',
  },
};
fs.writeFileSync(path.join(DATA, 'detection-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
console.log('\n--- Plain language ---');
console.log(`Recorded searches: ${report.totalSearches} (${report.serverRuns} server runs, ${report.deviceSearches} device searches, ${report.devices} devices).`);
console.log(`Passed (Google returned a real results page): ${report.ok}. Blocked (sorry / CAPTCHA / 429 / empty DOM): ${report.blocked}.`);
console.log('Mechanism proven: ' + (report.verdict.mechanismProven ? 'YES — a real browser typed, scrolled, clicked and dwelled, and Google answered.' : 'NOT YET — no passing run recorded.'));
console.log('Detection seen: ' + (report.verdict.detectionSeen ? 'YES — Google flagged at least one session, and the log shows when and on which profile.' : 'NO — no block recorded yet in this log.'));
console.log('Trending / #1 globally proven: NO — and it cannot be, from one machine. That is the honest limit, not a bug to hide.');
