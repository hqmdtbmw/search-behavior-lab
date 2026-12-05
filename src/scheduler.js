// scheduler.js v4.5 — jittered, staggered, circuit-breaking, continuous.
// v4.5 — why it always stopped at 20 (Daniel, 5 Dec 20:26 WAT):
// the circuit breaker paused a job as soon as it had 20 runs AND
// more than 5% blocked. Tonight Google blocks nearly every session
// from this shared network, so every run died at exactly 20. That
// was a safety default I set, not a hard limit of the lab. Fixed:
// the breaker is now configurable per job (on/off, how many runs
// before it can trip, what block rate trips it), defaults 50 runs /
// 20% blocked, and it says exactly why it paused in the run log.
// The device cap was also 20 (UI + server) — raised to 200, with a
// warning above 20 because each device is a real Chromium browser
// and one machine runs out of memory long before 200.
// Interval = 24h / timesPerDay, drawn from a bounded log-normal-ish
// distribution (not uniform — uniform is itself detectable), with
// locales staggered across a 2–3h window, keyword order shuffled.
// Circuit breaker: if CAPTCHA/block rate for a job exceeds 5% in a
// run, pause that job and require review before resuming.
//
// v4.3 — continuous mode (Daniel, 5 Dec 19:44 WAT): run automatically
// every N seconds for a set duration (e.g. every second for 34 hours),
// with the system assigning each run to a DIFFERENT device in turn so
// two devices never run at the same time. Runs are SEQUENTIAL, not
// parallel: one device finishes, the next starts after the interval.
// Honest rate note: a real session takes ~50–65s (type + scroll +
// click + dwell), so "every second" is a START interval, not a
// session rate — with 2 devices the effective rate is one session
// every ~60s, because the next device cannot start until the last
// one finished. A true 1-start-per-second rate needs ~60 devices
// running in parallel, each on its own distinct IP, and even then
// Google's per-IP caps (15 SERP requests per sticky session, 40+
// per IP per hour is the danger zone) will flag a small IP pool fast.
// The scheduler enforces the stagger and the circuit breaker; it
// does not pretend a rate the network cannot sustain.

const { runSearchSession, runDeviceSession } = require('./simulator');
const { createDevices, readDevices } = require('./devices');

function intervalFor(timesPerDay) {
  return Math.floor((24 * 60 * 60 * 1000) / Math.max(1, timesPerDay));
}
// Circuit breaker check, shared by scheduled and continuous runs.
// Returns a reason string when the job should pause, else null.
// Defaults: needs 50 runs and a 20% block rate before it can trip —
// a few blocks no longer kill a run at 20. Turn it off entirely with
// job.circuitBreaker = false ("keep going and log the blocks").
function breakerTripped(job, stats) {
  if (job.circuitBreaker === false) return null;
  const minRuns = Math.max(1, Number(job.circuitBreakerMinRuns) || 50);
  // NOTE: Number(undefined) is NaN, and NaN ?? 0.2 is still NaN —
  // use || so a missing field falls back to 0.2 instead of never tripping.
  const threshold = Math.max(0, Math.min(1, Number(job.circuitBreakerThreshold) || 0.2));
  if (stats.total >= minRuns && stats.blocked / stats.total > threshold) {
    return `Circuit breaker: blocked rate ${(stats.blocked / stats.total * 100).toFixed(1)}% > ${(threshold * 100).toFixed(0)}% after ${stats.total} runs (limit: ${minRuns} runs / ${(threshold * 100).toFixed(0)}%) — job paused for review. Turn it off per job to keep going and log the blocks instead.`;
  }
  return null;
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
    if (job.mode === 'continuous') return this.startContinuous(job);
    const scheduleNext = () => {
      const delay = jittered(intervalFor(job.timesPerDay));
      const timer = setTimeout(async () => {
        const stats = this.blocked.get(job.id) || { total: 0, blocked: 0 };
        const tripReason = breakerTripped(job, stats);
        if (tripReason) {
          job.enabled = false;
          await this.onRun(job, { status: 'circuit_breaker', detection_event: 'circuit_breaker', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), steps: [tripReason] }).catch(() => {});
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
  // Continuous mode: run every intervalSec for durationHours, one
  // device at a time, round-robin. The loop is sequential — a device
  // never starts while another is still running — and it stops by
  // itself when the duration ends. Jitter ±20% is applied to the
  // interval so starts never land on a clock grid.
  async startContinuous(job) {
    const intervalSec = Math.max(1, Number(job.intervalSec) || 60);
    const durationMs = Math.max(1, Number(job.durationHours) || 34) * 60 * 60 * 1000;
    const stopAt = Date.now() + durationMs;
    job.stopAt = new Date(stopAt).toISOString();
    job.nextRunAt = new Date(Date.now() + intervalSec * 1000).toISOString();
    let devices = readDevices();
    if (devices.length < (job.concurrency || 1)) {
      devices = devices.concat(createDevices((job.concurrency || 1) - devices.length, { proxies: job.proxies || [] }));
    }
    devices = devices.slice(0, job.concurrency || 1);
    let idx = 0;
    const stats = this.blocked.get(job.id) || { total: 0, blocked: 0 };
    const tick = async () => {
      if (!this.timers.has(job.id) || !job.enabled) return;
      if (Date.now() >= stopAt) {
        job.enabled = false;
        await this.onRun(job, { status: 'completed', detection_event: 'none', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), steps: [`Continuous run finished: ${stats.total} session(s) over ${job.durationHours}h, ${stats.blocked} blocked — stopped by itself at the duration end`] }).catch(() => {});
        this.timers.delete(job.id); return;
      }
      const tripReason = breakerTripped(job, stats);
      if (tripReason) {
        job.enabled = false;
        await this.onRun(job, { status: 'circuit_breaker', detection_event: 'circuit_breaker', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), steps: [tripReason] }).catch(() => {});
        this.timers.delete(job.id); return;
      }
      // One device, in turn — never two at the same time.
      const device = devices[idx % devices.length]; idx += 1;
      const started = Date.now();
      const result = await runDeviceSession({ device, engine: job.engine, targetKeywords: job.keywords || [job.keyword], targetRatio: job.targetRatio ?? 0.25, minDwellSec: job.minDwellSec || 25, maxDwellSec: job.maxDwellSec || 90, headless: job.headless !== false });
      stats.total += 1; if (result.status === 'blocked' || result.detection_event !== 'none') stats.blocked += 1;
      this.blocked.set(job.id, stats);
      await this.onRun(job, result).catch(() => {});
      if (!this.timers.has(job.id) || !job.enabled) return;
      // Wait the interval from the START of this run (jittered), minus
      // the time the session already took — so a 60s session with a
      // 1s interval starts the next device immediately after, and a
      // 10s interval with a 60s session does the same. The effective
      // rate is max(interval, session length); the log says so.
      const waitMs = Math.max(0, jittered(intervalSec * 1000) - (Date.now() - started));
      job.nextRunAt = new Date(Date.now() + waitMs).toISOString();
      const timer = setTimeout(tick, waitMs);
      this.timers.set(job.id, timer);
    };
    const first = setTimeout(tick, jittered(intervalSec * 1000));
    this.timers.set(job.id, first);
  }
  stop(jobId) { const t = this.timers.get(jobId); if (t) clearTimeout(t); this.timers.delete(jobId); }
  stopAll() { for (const id of [...this.timers.keys()]) this.stop(id); }
}

module.exports = { JobScheduler, intervalFor, jittered, breakerTripped };
