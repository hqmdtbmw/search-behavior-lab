// devices.js v4 — persistent per-device profiles.
// v3 and earlier created a FRESH browser context on every run:
// cookies cleared, no history, no profile. A real person is the
// opposite — the same browser, day after day, with cookies, history
// and a search profile that builds up over time. Google can tell a
// profile that appears out of nowhere and only ever searches one
// keyword from a profile that browses, asks different questions,
// reads things, and comes back tomorrow.
//
// A device here is a persistent identity:
//   - one coherent fingerprint (UA / platform / locale / timezone /
//     viewport), STABLE for the life of the device, never re-randomised
//   - one sticky proxy / egress, STABLE for the life of the device
//   - its own browser storage on disk: data/devices/<id>/ — cookies,
//     localStorage, cache, history live INSIDE that device's folder,
//     not in a shared local file and not on the operator's Wi-Fi.
//     That folder IS the device. Copy it to another machine and the
//     device moves with it; delete it and the device is gone.
//   - interests (3–5 topics) + a keyword pool: the target keyword(s)
//     plus interest keywords. Each session picks a DIFFERENT keyword,
//     so the device searches many things, not one thing on repeat.
//   - a history log: every search, click and dwell, with timestamps.
//
// Scaling honesty: a profile is cheap as DATA (a few MB of cookies /
// cache per device), but RUNNING a device costs a real browser —
// memory, CPU and one egress IP. One laptop cannot run 2,000,000
// browsers at once, and 2M profile folders would be terabytes.
// The registry is built to shard: devices are independent records
// with their own folders, so a fleet of workers can each run a slice
// (device 1–10,000 on worker A, 10,001–20,000 on worker B, …). The
// lab creates and runs the slice on this machine; the fleet is an
// operations decision, not a code trick.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PROFILES } = require('./profiles');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DEVICES_FILE = path.join(DATA_DIR, 'devices.json');
const DEVICES_ROOT = path.join(DATA_DIR, 'devices');
fs.mkdirSync(DEVICES_ROOT, { recursive: true });

// Interest topics with plausible everyday keywords. A device's
// interests are its cover story: what it searches for when it is
// NOT searching the target keyword.
const INTERESTS = {
  football: ['Premier League results today', 'Arsenal vs Chelsea highlights', 'Super Eagles next match', 'Champions League fixtures', 'best football boots 2026'],
  music: ['new Afrobeats songs this week', 'Rema latest album', 'best headphones for music', 'how to learn piano chords', 'top songs in Nigeria today'],
  food: ['how to cook jollof rice', 'best restaurants in Lagos', 'easy chicken recipes', 'how to make puff puff', 'healthy breakfast ideas'],
  tech: ['best laptop for programming 2026', 'how to learn Python', 'new iPhone release date', 'best VS Code extensions', 'what is AI agent'],
  movies: ['best movies on Netflix this week', 'new Nollywood films 2026', 'how to watch Champions League free', 'best series to binge', 'cinema times in Benin City'],
  news: ['Nigeria news today', 'fuel price in Nigeria today', 'dollar to naira rate today', 'weather in Lagos tomorrow', 'ASUU strike update'],
  health: ['how to sleep better', 'best home workouts', 'how many steps a day', 'healthy foods for energy', 'how to reduce stress'],
  money: ['how to save money in Nigeria', 'best bank app in Nigeria', 'how to start a small business', 'freelance jobs for designers', 'how to invest with little money'],
};
const INTEREST_KEYS = Object.keys(INTERESTS);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const shuffle = (a) => [...a].sort(() => Math.random() - 0.5);

function readDevices() {
  try { return JSON.parse(fs.readFileSync(DEVICES_FILE, 'utf8')); } catch { return []; }
}
function writeDevices(list) {
  fs.writeFileSync(DEVICES_FILE, JSON.stringify(list, null, 2));
}

function createDevice({ proxy = null, interests = null } = {}) {
  const devices = readDevices();
  const id = `dev-${String(devices.length + 1).padStart(4, '0')}-${crypto.randomBytes(3).toString('hex')}`;
  const profile = PROFILES[devices.length % PROFILES.length];
  const chosenInterests = interests && interests.length ? interests : shuffle(INTEREST_KEYS).slice(0, 3 + Math.floor(Math.random() * 3));
  const device = {
    id,
    profileId: profile.id,
    userAgent: profile.userAgent,
    platform: profile.platform,
    locale: profile.locale,
    timezoneId: profile.timezoneId,
    viewport: profile.viewport,
    deviceScaleFactor: profile.deviceScaleFactor,
    proxy: proxy || null,
    interests: chosenInterests,
    userDataDir: path.join(DEVICES_ROOT, id),
    totalSessions: 0,
    totalSearches: 0,
    targetSearches: 0,
    history: [], // last 50 entries: { at, keyword, kind: target|interest, clickedUrl, dwellSec, status }
    createdAt: new Date().toISOString(),
    lastActiveAt: null,
  };
  fs.mkdirSync(device.userDataDir, { recursive: true });
  devices.push(device);
  writeDevices(devices);
  return device;
}

function createDevices(count, { proxies = [], interests = null } = {}) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(createDevice({ proxy: proxies[i % Math.max(1, proxies.length)] || null, interests }));
  return out;
}

function getDevice(id) {
  return readDevices().find((d) => d.id === id) || null;
}

function recordSearch(deviceId, entry) {
  const devices = readDevices();
  const d = devices.find((x) => x.id === deviceId);
  if (!d) return;
  d.totalSearches += 1;
  if (entry.kind === 'target') d.targetSearches += 1;
  d.history.unshift({ at: new Date().toISOString(), ...entry });
  d.history = d.history.slice(0, 50);
  d.lastActiveAt = new Date().toISOString();
  writeDevices(devices);
}

function recordSession(deviceId) {
  const devices = readDevices();
  const d = devices.find((x) => x.id === deviceId);
  if (!d) return;
  d.totalSessions += 1;
  d.lastActiveAt = new Date().toISOString();
  writeDevices(devices);
}

// Parse "kw1, kw2, kw3" from the UI into a clean list.
function parseKeywords(input) {
  if (Array.isArray(input)) return input.map((s) => String(s).trim()).filter(Boolean);
  if (typeof input === 'string') return input.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

// Pick the next keyword for a device: mostly an interest keyword,
// sometimes the target — and never the same keyword twice in a row.
// targetRatio 0.25 means ~1 in 4 searches is the target keyword.
function pickKeyword(device, targetKeywords, targetRatio = 0.25) {
  const last = device.history && device.history[0] ? device.history[0].keyword : null;
  const isTarget = targetKeywords.length && Math.random() < targetRatio;
  const pool = isTarget
    ? targetKeywords
    : device.interests.flatMap((k) => INTERESTS[k] || []);
  const choices = pool.filter((k) => k !== last);
  const keyword = pick(choices.length ? choices : pool);
  return { keyword, kind: isTarget ? 'target' : 'interest' };
}

module.exports = { INTERESTS, INTEREST_KEYS, createDevice, createDevices, getDevice, readDevices, recordSearch, recordSession, parseKeywords, pickKeyword };
