// selftest-devices.js — prove v4 persistent profiles work.
// Creates 2 devices, runs one autonomous session on each (2–3
// searches, target sometimes, interests mostly), and prints the
// full JSON. Run: PLAYWRIGHT_PROXY=http://127.0.0.1:18080 npm run selftest:devices
// A device passes when: status ok, detection none, each search typed,
// result links found, a real result clicked, and its history is
// recorded in data/devices.json with its browser folder on disk.
const fs = require('fs');
const path = require('path');
const { createDevices, readDevices } = require('../src/devices');
const { runDeviceSession } = require('../src/simulator');

(async () => {
  const target = process.argv[2] || 'best software developer in Nigeria';
  const engine = process.argv[3] || 'google';
  const devices = createDevices(2, {});
  console.log(`Created ${devices.length} devices: ${devices.map((d) => `${d.id} (${d.profileId}, interests: ${d.interests.join(', ')})`).join(' | ')}`);
  for (const device of devices) {
    console.log(`\nDevice session: ${device.id} — target "${target}", engine ${engine}…`);
    const result = await runDeviceSession({ device, engine, targetKeywords: [target], targetRatio: 0.25, minDwellSec: 5, maxDwellSec: 8 });
    console.log(JSON.stringify(result, null, 2));
    const stored = readDevices().find((d) => d.id === device.id);
    const dirExists = fs.existsSync(device.userDataDir);
    console.log(`Stored: ${stored.totalSessions} session(s), ${stored.totalSearches} search(es), history: ${stored.history.map((h) => `${h.kind}:${h.keyword}`).join(' | ')}`);
    console.log(`Browser folder on disk: ${dirExists ? 'YES — ' + device.userDataDir : 'NO (persistence broken)'}`);
    if (result.status !== 'ok') console.log(`\nSession did not complete ok. See status / detection_event above.`);
  }
})().catch((e) => { console.error('SELFTEST FAILED', e); process.exit(1); });
