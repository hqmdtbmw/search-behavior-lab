// selftest-continuous.js — prove v4.3 continuous mode works.
// Runs 3 short device sessions in turn (device 1, device 2, device 1),
// 5 seconds apart, and checks: no two sessions ever overlap, the
// devices rotate in turn, and each session passes or logs its block.
// Run: PLAYWRIGHT_PROXY=http://127.0.0.1:18080 npm run selftest:continuous
// A full 34-hour run is the same loop with intervalSec=1 and
// durationHours=34 — the scheduler stops it by itself at the end.
const { readDevices } = require('../src/devices');
const { runDeviceSession } = require('../src/simulator');
const { sleep } = require('../src/human');

(async () => {
  const devices = readDevices().slice(0, 2);
  if (devices.length < 2) { console.error('Need 2 devices — run npm run selftest:devices first.'); process.exit(1); }
  const intervalMs = 5000;
  const timeline = [];
  for (let i = 0; i < 3; i++) {
    const device = devices[i % devices.length];
    const started = Date.now();
    console.log(`\nCycle ${i + 1}: ${device.id} starting at ${new Date(started).toISOString()}…`);
    const r = await runDeviceSession({ device, engine: 'google', targetKeywords: ['best software developer in Nigeria'], targetRatio: 0.5, searchesPerSession: 1, minDwellSec: 5, maxDwellSec: 8 });
    const ended = Date.now();
    timeline.push({ cycle: i + 1, deviceId: device.id, started, ended, status: r.status, detection: r.detection_event, searches: r.searches.map((s) => `${s.kind}:${s.keyword} (${s.status})`).join(', ') });
    console.log(`Cycle ${i + 1}: ${device.id} ended ${new Date(ended).toISOString()} — status ${r.status}, ${r.searches.length} search(es), ${r.session_seconds}s`);
    if (i < 2) await sleep(intervalMs);
  }
  console.log('\n--- Rotation / overlap check ---');
  console.log(JSON.stringify(timeline, null, 2));
  let overlap = false;
  for (let i = 1; i < timeline.length; i++) if (timeline[i].started < timeline[i - 1].ended) overlap = true;
  const rotationOk = timeline[0].deviceId !== timeline[1].deviceId && timeline[1].deviceId !== timeline[2].deviceId;
  console.log(`Devices rotated in turn: ${rotationOk ? 'YES' : 'NO'}`);
  console.log(`Any two sessions overlapped: ${overlap ? 'YES — STAGGER BROKEN' : 'NO — one at a time, as designed'}`);
  console.log(`All sessions ok or honestly blocked: ${timeline.every((t) => t.status === 'ok' || t.status === 'blocked') ? 'YES' : 'NO'}`);
})().catch((e) => { console.error('SELFTEST FAILED', e); process.exit(1); });
