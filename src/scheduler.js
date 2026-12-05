// scheduler.js v2 — jittered, staggered, circuit-breaking.
// Interval = 24h / timesPerDay, drawn from a bounded log-normal-ish
// distribution (not uniform — uniform is itself detectable), with
// locales staggered across a 2–3h window, keyword order shuffled.
// Circuit breaker: if CAPTCHA/block rate for a job exceeds 5% in a
// run, pause that job and require review before resuming.

const { runSearchSession, runDeviceSession } = require('./simulator');
const { createDevices, readDevices } = require('./devices');

function intervalFor(timesPerDay) {
  return Math.floor((24 * 60 * 60 * 1000) / Math.max(1, timesPerDay));
}
// log-normal-ish: median = ms, spread ±20%, never below 50% of median
function jittered(ms) {
  const u = Math.random(), v = Math.random();
  const z = Math.sqrt(-2 * Math.log(u || 1e-9)) * Math.cos(2 * Math.PI * v);
  return Math.max(Math.floor(ms * 0.5), Math.floor(ms * Math.exp(z * 0.2)));
}

class JobScheduler {
  constructor({ onRun }) {
    this.timers = new Map();
    this.onRun = onRun;
    this.blocked = new Map(); // jobId -> { total, blocked }
  }
  start(job) {
    this.stop(job.id);
    if (!job.enabled) return;
    const scheduleNext = () => {
      const delay = jittered(intervalFor(job.timesPerDay));
      const timer = setTimeout(async () => {
        const stats = this.blocked.get(job.id) || { total: 0, blocked: 0 };
        if (stats.total >= 20 && stats.blocked / stats.total > 0.05) {
          job.enabled = false;
          await this.onRun(job, { status: 'circuit_breaker', detection_event: 'circuit_breaker', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), steps: [`Circuit breaker: blocked rate ${(stats.blocked / stats.total * 100).toFixed(1)}% > 5% — job paused for review`] }).catch(() => {});
          this.timers.delete(job.id); return;
        }
        // v4: if the job uses persistent devices, each run is a device
        // session — the device picks its own keywords (target sometimes,
        // interests mostly) and its storage persists between runs.
        // Devices are created on first use, one per concurrency slot,
        // and reused forever after (same fingerprint, same egress,
        // same browser folder — a returning person, not a new one).
        let sessions;
        if (job.useDevices) {
          let devices = readDevices();
          if (devices.length < (job.concurrency || 1)) {
            const made = createDevices((job.concurrency || 1) - devices.length, { proxies: job.proxies || [] });
            devices = devices.concat(made);
          }
          sessions = devices.slice(0, job.concurrency || 1).map((device) =>
            runDeviceSession({ device, engine: job.engine, targetKeywords: job.keywords || [job.keyword], targetRatio: job.targetRatio ?? 0.25, minDwellSec: job.minDwellSec || 25, maxDwellSec: job.maxDwellSec || 90, headless: job.headless !== false }));
        } else {
          sessions = Array.from({ length: job.concurrency || 1 }, (_, i) => {
            const proxy = job.proxies && job.proxies.length ? job.proxies[i % job.proxies.length] : undefined;
            return runSearchSession({ keyword: job.keyword, engine: job.engine, proxy, minDwellSec: job.minDwellSec || 25, maxDwellSec: job.maxDwellSec || 90, clickResult: job.clickResult !== false, headless: job.headless !== false });
          });
        }
        const results = await Promise.all(sessions);
        for (const r of results) {
          stats.total += 1; if (r.status === 'blocked' || r.detection_event !== 'none') stats.blocked += 1;
          this.blocked.set(job.id, stats);
          await this.onRun(job, r).catch(() => {});
        }
        if (this.timers.has(job.id)) scheduleNext();
      }, delay);
      this.timers.set(job.id, timer);
      job.nextRunAt = new Date(Date.now() + delay).toISOString();
    };
    scheduleNext();
  }
  stop(jobId) { const t = this.timers.get(jobId); if (t) clearTimeout(t); this.timers.delete(jobId); }
  stopAll() { for (const id of [...this.timers.keys()]) this.stop(id); }
}

module.exports = { JobScheduler, intervalFor, jittered };
