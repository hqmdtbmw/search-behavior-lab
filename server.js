// server.js — Search Behaviour Lab
// Web UI + API for scheduled keyword searches.
// Run: npm install && npx playwright install chromium && npm start
// Then open http://localhost:3000

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { JobScheduler } = require('./src/scheduler');
const { runSearchSession, runDeviceSession, ENGINES } = require('./src/simulator');
const { createDevices, readDevices, getDevice, parseKeywords } = require('./src/devices');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
const RUNS_FILE = path.join(DATA_DIR, 'runs.json');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

let jobs = readJson(JOBS_FILE, []);
let runs = readJson(RUNS_FILE, []);

const scheduler = new JobScheduler({
  onRun: async (job, result) => {
    runs.unshift({ id: crypto.randomUUID(), jobId: job.id, keyword: job.keyword, ...result });
    runs = runs.slice(0, 500);
    writeJson(RUNS_FILE, runs);
    console.log(`[${new Date().toISOString()}] ${job.keyword} (${job.engine}) -> ${result.status} ${result.clickedUrl || ''} dwell ${result.dwellSec || 0}s`);
  },
});

// restore schedules on boot
for (const job of jobs) scheduler.start(job);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
// Proof screenshots from real runs (SERP + destination), served so
// reviewers can open them from the dashboard and check Google itself.
app.use('/proof', express.static(path.join(DATA_DIR, 'proof')));

// Derived numbers — the auto-updating maths the UI shows, so a change
// to devices / times-per-day / dwell is reflected everywhere at once.
function derived(job) {
  // v4.3 continuous mode: run every intervalSec for durationHours,
  // one device at a time, round-robin. Total runs is the duration
  // divided by the effective interval — which is at least a session
  // length (~60s), because the next device cannot start until the
  // last one finished. The UI shows that effective rate honestly.
  if (job.mode === 'continuous') {
    const intervalSec = Math.max(1, job.intervalSec || 60);
    const durationHours = job.durationHours || 34;
    const devices = job.concurrency || 1;
    const effectiveIntervalSec = Math.max(intervalSec, 60); // a session takes ~60s
    const totalRuns = Math.floor((durationHours * 3600) / effectiveIntervalSec);
    return {
      mode: 'continuous', intervalSec, durationHours, devices,
      effectiveIntervalSec,
      totalRuns,
      runsPerHour: Math.floor(3600 / effectiveIntervalSec),
      note: intervalSec < 60 ? `Starts every ${intervalSec}s, but each session takes ~60s, so the real rate is one session every ~${effectiveIntervalSec}s, rotating across ${devices} device(s) — one at a time, never overlapping.` : `One session every ${intervalSec}s, rotating across ${devices} device(s), for ${durationHours}h.`,
    };
  }
  const times = job.timesPerDay || 1;
  const devices = job.concurrency || 1;
  const intervalMs = Math.floor((24 * 60 * 60 * 1000) / times);
  const avgDwell = Math.round(((job.minDwellSec || 25) + (job.maxDwellSec || 90)) / 2);
  return {
    intervalMs,
    intervalMinutes: Math.round(intervalMs / 60000),
    searchesPerDayPerDevice: times,
    totalSearchesPerDay: times * devices,
    searchesPerHour: Math.round((times * devices) / 24 * 10) / 10,
    avgDwellSec: avgDwell,
    totalDwellSecPerDay: times * devices * avgDwell,
  };
}

app.get('/api/health', (req, res) => res.json({ ok: true, engines: Object.keys(ENGINES), jobs: jobs.length, runs: runs.length }));

app.get('/api/jobs', (req, res) => res.json(jobs.map((j) => ({ ...j, derived: derived(j) }))));

// v4 — persistent devices. A device is a stored identity with its
// own browser folder, interests and history. Create N, list them,
// and run one device session on demand.
app.get('/api/devices', (req, res) => {
  res.json(readDevices().map((d) => ({ ...d, userDataDir: undefined, history: d.history.slice(0, 10) })));
});

app.post('/api/devices', (req, res) => {
  const { count = 1, proxies = [], interests = null } = req.body || {};
  // v4.5: device cap raised 20 → 200. Above ~20 a single machine
  // runs out of memory (each device is a real Chromium browser), so
  // large fleets belong on many machines, not one — but the lab no
  // longer refuses to create them.
  const n = Math.max(1, Math.min(200, Number(count) || 1));
  const made = createDevices(n, { proxies: Array.isArray(proxies) ? proxies.filter(Boolean) : [], interests });
  res.status(201).json(made.map((d) => ({ ...d, userDataDir: undefined })));
});

app.post('/api/devices/:id/run-now', async (req, res) => {
  const device = getDevice(req.params.id);
  if (!device) return res.status(404).json({ error: 'device not found' });
  const { engine = 'google', targetKeywords = [], targetRatio = 0.25, minDwellSec = 25, maxDwellSec = 90 } = req.body || {};
  const result = await runDeviceSession({ device, engine, targetKeywords: parseKeywords(targetKeywords), targetRatio: Number(targetRatio) || 0.25, minDwellSec, maxDwellSec });
  runs.unshift({ id: crypto.randomUUID(), jobId: null, deviceId: device.id, keyword: result.searches.map((s) => s.keyword).join(', '), ...result });
  runs = runs.slice(0, 500);
  writeJson(RUNS_FILE, runs);
  res.json(result);
});

app.post('/api/jobs', (req, res) => {
  const { keyword, keywords, engine = 'google', timesPerDay = 10, concurrency = 1, minDwellSec = 25, maxDwellSec = 90, proxies = [], clickResult = true, targetRatio = 0.25, useDevices = false, mode = 'scheduled', intervalSec = 60, durationHours = 34, circuitBreaker = true, circuitBreakerMinRuns = 50, circuitBreakerThreshold = 0.2 } = req.body || {};
  // v4: keywords may be a comma-separated list — "kw1, kw2, kw3" —
  // the first is the target, the rest are also searched by devices
  // so no device ever searches only one thing. Back-compat: a single
  // `keyword` string still works.
  const keywordList = parseKeywords(keywords || keyword);
  if (!keywordList.length) return res.status(400).json({ error: 'keyword(s) required — one keyword, or several separated by commas' });
  if (!ENGINES[engine]) return res.status(400).json({ error: `unknown engine: ${engine}` });
  if (timesPerDay < 1 || timesPerDay > 500) return res.status(400).json({ error: 'timesPerDay must be 1–500' });

  const concurrencyClamped = Math.max(1, Math.min(200, Number(concurrency) || 1));
  const proxyList = Array.isArray(proxies) ? proxies.filter(Boolean) : [];
  // Network rule: devices are only on different networks if they have
  // different egresses. Same Wi-Fi = same public IP = same network,
  // however different the fingerprints are. Warn loudly instead of
  // letting a multi-device job pretend otherwise.
  const networkWarning = concurrencyClamped > 1 && proxyList.length < concurrencyClamped
    ? `SAME-NETWORK RISK: ${concurrencyClamped} devices but only ${proxyList.length} distinct prox${proxyList.length === 1 ? 'y' : 'ies'} — devices without their own proxy share this machine's Wi-Fi / public IP, so Google sees them as one network. Supply ${concurrencyClamped} distinct proxies (one per device) for real network separation.`
    : null;
  const job = {
    id: crypto.randomUUID(),
    keyword: keywordList[0],
    keywords: keywordList,
    targetRatio: Math.max(0, Math.min(1, Number(targetRatio) || 0.25)),
    useDevices: useDevices === true || mode === 'continuous',
    mode: mode === 'continuous' ? 'continuous' : 'scheduled',
    intervalSec: Math.max(1, Number(intervalSec) || 60),
    durationHours: Math.max(1, Math.min(168, Number(durationHours) || 34)),
    circuitBreaker: circuitBreaker !== false,
    circuitBreakerMinRuns: Math.max(1, Number(circuitBreakerMinRuns) || 50),
    circuitBreakerThreshold: Math.max(0, Math.min(1, Number(circuitBreakerThreshold) || 0.2)),
    engine, timesPerDay: Number(timesPerDay),
    concurrency: concurrencyClamped,
    minDwellSec: Number(minDwellSec) || 25,
    maxDwellSec: Number(maxDwellSec) || 90,
    proxies: proxyList,
    clickResult: clickResult !== false,
    networkWarning,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
  jobs.push(job);
  writeJson(JOBS_FILE, jobs);
  scheduler.start(job);
  res.status(201).json({ ...job, derived: derived(job) });
});

app.post('/api/jobs/:id/run-now', async (req, res) => {
  const job = jobs.find((j) => j.id === req.params.id);
  if (!job) return res.status(404).json({ error: 'job not found' });
  const result = await runSearchSession({
    keyword: job.keyword, engine: job.engine,
    proxy: job.proxies[0], minDwellSec: job.minDwellSec, maxDwellSec: job.maxDwellSec,
  });
  runs.unshift({ id: crypto.randomUUID(), jobId: job.id, keyword: job.keyword, ...result });
  runs = runs.slice(0, 500);
  writeJson(RUNS_FILE, runs);
  res.json(result);
});

app.post('/api/jobs/:id/toggle', (req, res) => {
  const job = jobs.find((j) => j.id === req.params.id);
  if (!job) return res.status(404).json({ error: 'job not found' });
  job.enabled = !job.enabled;
  writeJson(JOBS_FILE, jobs);
  if (job.enabled) scheduler.start(job); else scheduler.stop(job.id);
  res.json(job);
});

app.delete('/api/jobs/:id', (req, res) => {
  scheduler.stop(req.params.id);
  jobs = jobs.filter((j) => j.id !== req.params.id);
  writeJson(JOBS_FILE, jobs);
  res.json({ ok: true });
});

app.get('/api/runs', (req, res) => {
  const { jobId } = req.query;
  res.json(jobId ? runs.filter((r) => r.jobId === jobId) : runs.slice(0, 100));
});

app.listen(PORT, () => {
  console.log(`Search Behaviour Lab running at http://localhost:${PORT}`);
  console.log(`Engines: ${Object.keys(ENGINES).join(', ')} — ${jobs.length} job(s) restored`);
});
