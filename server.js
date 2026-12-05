// server.js — Search Behaviour Lab
// Web UI + API for scheduled keyword searches.
// Run: npm install && npx playwright install chromium && npm start
// Then open http://localhost:3000

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { JobScheduler } = require('./src/scheduler');
const { runSearchSession, ENGINES } = require('./src/simulator');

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

app.get('/api/health', (req, res) => res.json({ ok: true, engines: Object.keys(ENGINES), jobs: jobs.length, runs: runs.length }));

app.get('/api/jobs', (req, res) => res.json(jobs));

app.post('/api/jobs', (req, res) => {
  const { keyword, engine = 'google', timesPerDay = 10, concurrency = 1, minDwellSec = 25, maxDwellSec = 90, proxies = [], clickResult = true } = req.body || {};
  if (!keyword || typeof keyword !== 'string') return res.status(400).json({ error: 'keyword is required' });
  if (!ENGINES[engine]) return res.status(400).json({ error: `unknown engine: ${engine}` });
  if (timesPerDay < 1 || timesPerDay > 500) return res.status(400).json({ error: 'timesPerDay must be 1–500' });

  const job = {
    id: crypto.randomUUID(),
    keyword: keyword.trim(),
    engine, timesPerDay: Number(timesPerDay),
    concurrency: Math.max(1, Math.min(5, Number(concurrency) || 1)),
    minDwellSec: Number(minDwellSec) || 25,
    maxDwellSec: Number(maxDwellSec) || 90,
    proxies: Array.isArray(proxies) ? proxies.filter(Boolean) : [],
    clickResult: clickResult !== false,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
  jobs.push(job);
  writeJson(JOBS_FILE, jobs);
  scheduler.start(job);
  res.status(201).json(job);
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
