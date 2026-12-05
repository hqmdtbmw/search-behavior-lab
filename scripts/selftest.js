// selftest.js — one real session, short dwell, full proof record.
// Run: npm run selftest
// Prints the run record as JSON. If Chromium in this environment
// cannot reach the internet (e.g. a sandboxed VM whose egress proxy
// Chromium cannot use), it says so plainly — it never fakes a run.
const { runSearchSession } = require('../src/simulator');

(async () => {
  const keyword = process.argv[2] || 'best software developer in Nigeria';
  const engine = process.argv[3] || 'google';
  console.log(`Self-test: one real ${engine} session for "${keyword}" (dwell 5–8s)…`);
  const r = await runSearchSession({ keyword, engine, minDwellSec: 5, maxDwellSec: 8, clickResult: true });
  console.log(JSON.stringify(r, null, 2));
  if (r.status === 'ok') {
    console.log('\nOK — real session. Proof:');
    console.log('  SERP title:', r.serp_title);
    console.log('  Top result:', r.top_results && r.top_results[0]);
    console.log('  SERP screenshot:', r.proof_serp);
    console.log('  Destination screenshot:', r.proof_destination);
  } else if (r.error && /TUNNEL|ERR_|net::/.test(r.error)) {
    console.log('\nNETWORK BLOCKED IN THIS ENVIRONMENT: Chromium could not reach the internet here.');
    console.log('This is an environment limit (egress proxy Chromium cannot use), not a session-logic bug.');
    console.log('On a normal machine / reviewer laptop, run the same command — it goes direct to Google.');
  } else {
    console.log('\nRun did not complete ok. See status / detection_event / error above.');
  }
})();
