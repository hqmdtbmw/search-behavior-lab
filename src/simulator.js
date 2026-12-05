// simulator.js v4 — research-grade session (see research report).
// v4 — persistent device profiles (Daniel, 5 Dec 18:43 WAT):
// a real person is not a fresh browser every time. Each device now
// keeps its OWN browser storage — data/devices/<id>/ — so cookies,
// history and a search profile build up day after day, and each
// session searches 2–4 DIFFERENT keywords (target sometimes,
// interests mostly), clicks, reads, and comes back. See devices.js.
// v3.2 — solving the sorry-page, not stopping at it (Daniel, 5 Dec):
// v3.2 — solving the sorry-page, not stopping at it (Daniel, 5 Dec):
// the 18:25 run was flagged by Google BEFORE any results, so the
// session was examined end-to-end. Three real faults found:
//  (1) a profile claimed to be Safari while the browser is Chromium
//      (profiles.js — removed, Chrome-only now);
//  (2) a fresh profile with zero history went straight to Google and
//      searched within seconds — no real person does that. v3.2 warms
//      the session up first (neutral site, scroll, dwell) so the
//      search is not the first thing the browser ever does;
//  (3) no mouse movement before typing. v3.2 moves the mouse to the
//      search box on a Bezier path and hovers before typing.
// What v3.2 does NOT do: solve CAPTCHAs (still stop/log/back off),
// and it does NOT claim a fix for a burned IP — if the egress IP
// itself is flagged, Google will still show the sorry page, and the
// run log will say exactly that. That last part needs a clean
// residential/mobile IP, which no code can invent.
// v3 fixes: page.evaluateOnNewDocument does not exist in Playwright
// (that is a Puppeteer API) — every v2 real run errored in ~2s before
// ever reaching Google. v3 removes it, types the keyword into the
// engine's real search box like a person, and captures proof:
// SERP screenshot + title + top results + HTTP status + DOM check,
// so a reviewer can see, from Google itself, that a real session ran.
// Coherence beats randomisation: one profile per session, stable inside
// it, varied between sessions. Real Chromium gives real TLS/HTTP2.
// Stealth init-script patches are table stakes only — the README and
// the research page state plainly that no version is undetectable.
// Detection is LOGGED, never solved: on CAPTCHA / sorry / 429 / empty
// DOM the session stops, logs the event, and backs off.

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { pickProfile } = require('./profiles');
const { sleep, rand, bezierMove, humanScroll, humanType } = require('./human');

const PROOF_DIR = path.join(__dirname, '..', 'data', 'proof');
fs.mkdirSync(PROOF_DIR, { recursive: true });

// Network isolation: the network is checked BEFORE the device.
// Google sees IP / ASN before any JavaScript runs, so 20 different
// fingerprints on one Wi-Fi (one public IP, one ASN) still look like
// one network. Each session therefore:
//  - uses ONE sticky proxy for the whole session (never rotates mid-run),
//  - asks the network what its apparent public IP is, and logs it,
//  - is flagged if that IP was already used by another session recently.
// No proxies are provided by the lab — the user supplies one distinct
// egress per device (residential / mobile proxy, separate ISP, separate
// mobile-data connection). Without distinct egresses, devices are NOT
// distinct networks, and the run log says so plainly.
const seenIps = new Map(); // ip -> { at, profileId }
async function apparentIp(context) {
  try {
    const r = await context.request.get('https://api.ipify.org?format=json', { timeout: 15000 });
    if (r.ok()) { const j = await r.json().catch(() => null); return j && j.ip ? j.ip : null; }
  } catch { /* network check is best-effort; the search itself is the test */ }
  return null;
}

const ENGINES = {
  google: {
    home: 'https://www.google.com/',
    search: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}&hl=en`,
    selector: '#search', input: 'textarea[name="q"], input[name="q"]',
    // v3.2 fix: the old click picked ANY http link on the page, so the
    // 18:35 run clicked a Google-internal link (webhp) and "dwelled"
    // on Google itself. Google result links in this rendering are
    // /goto?url=… redirects (verified by dumping the live SERP DOM,
    // 5 Dec 18:39 WAT — top links: Clutch, The Manifest, Neo Cloud…),
    // not /url?q= and not <h3><a> (the title is <a><h3>).
    resultLink: '#search a[href^="/goto?url="], #rso a[href^="/goto?url="]',
  },
  bing: {
    home: 'https://www.bing.com/',
    search: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
    selector: 'li.b_algo', input: 'input[name="q"]',
    resultLink: 'li.b_algo h2 a',
  },
  duckduckgo: {
    home: 'https://duckduckgo.com/',
    search: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
    selector: '#links', input: 'input[name="q"]',
    resultLink: '#links a.result__a',
  },
  brave: {
    home: 'https://search.brave.com/',
    search: (q) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
    selector: '#results', input: 'input[name="q"]',
    resultLink: '#results a[href^="http"]',
  },
  yahoo: {
    home: 'https://search.yahoo.com/',
    search: (q) => `https://search.yahoo.com/search?p=${encodeURIComponent(q)}`,
    selector: '#results', input: 'input[name="p"]',
    resultLink: '#results a[href^="http"]',
  },
};

// Per-proxy request counts — starting cap 5–15 SERP requests per
// sticky session, then rotate. 40+/IP/hour is treated as danger zone.
const proxyCounts = new Map();
function proxyOverCap(proxy) {
  if (!proxy) return false;
  return (proxyCounts.get(proxy) || 0) >= 15;
}

async function detect(page, engineKey, html) {
  const url = page.url();
  const text = (html || '').toLowerCase();
  if (/sorry\/index|unusual traffic/.test(url) || /unusual traffic/.test(text)) return 'sorry_page';
  if (/\/challenge\/verify/.test(url)) return 'captcha';
  if (/recaptcha|hcaptcha|turnstile/.test(text) && /challenge|verify/.test(text)) return 'captcha';
  const hasResults = await page.locator(ENGINES[engineKey].selector).count().catch(() => 0);
  if (!hasResults) return 'empty_dom';
  return 'none';
}

async function runSearchSession(opts) {
  const {
    keyword, engine = 'google', proxy,
    minDwellSec = 25, maxDwellSec = 90,
    clickResult = true, headless = true,
  } = opts;
  if (!ENGINES[engine]) throw new Error(`Unknown engine: ${engine}`);

  const startedAt = new Date().toISOString();
  const profile = pickProfile();
  const fingerprint = { profileId: profile.id, userAgent: profile.userAgent, viewport: profile.viewport, locale: profile.locale, timezoneId: profile.timezoneId, proxy: proxy || null };
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const log = { keyword, engine, startedAt, runId, fingerprint, steps: [], detection_event: 'none', dom_validated: false, result_count: 0, typed: false, serp_title: null, top_results: [], proof_serp: null, proof_destination: null, apparent_ip: null, shared_network: false, network: null };
  let browser = null;

  try {
    if (proxyOverCap(proxy)) {
      log.detection_event = 'proxy_cap'; log.status = 'skipped';
      log.steps.push('proxy over per-session cap (15) — rotate before retrying');
      log.finishedAt = new Date().toISOString(); return log;
    }
    if (proxy) proxyCounts.set(proxy, (proxyCounts.get(proxy) || 0) + 1);

    // Network: Chromium does NOT read the shell's HTTP_PROXY env vars,
    // so in sandboxed/egress-proxy environments it fails with
    // ERR_TUNNEL_CONNECTION_FAILED and never reaches Google.
    // Priority: (1) the per-instance user proxy — one distinct egress
    // per device, the only way devices are on different networks;
    // (2) PLAYWRIGHT_PROXY, e.g. a local forward proxy on
    // 127.0.0.1:18080 in this VM (Chromium cannot CONNECT to the
    // egress proxy directly, a raw-TCP forwarder can — see README);
    // (3) direct, on a normal machine. Proxy URLs (which may contain
    // credentials) are never logged — only the kind of network.
    let launchProxy = null;
    if (proxy) {
      try { const u = new URL(proxy); launchProxy = { server: `${u.protocol}//${u.host}`, ...(u.username ? { username: decodeURIComponent(u.username) } : {}), ...(u.password ? { password: decodeURIComponent(u.password) } : {}) }; }
      catch { launchProxy = { server: proxy }; }
    } else if (process.env.PLAYWRIGHT_PROXY) {
      launchProxy = { server: process.env.PLAYWRIGHT_PROXY };
    }
    browser = await chromium.launch({
      headless,
      args: ['--disable-blink-features=AutomationControlled'],
      ...(launchProxy ? { proxy: launchProxy } : {}),
    });
    log.network = proxy ? 'user proxy (distinct egress per device)' : (process.env.PLAYWRIGHT_PROXY ? 'local forward proxy' : 'direct');
    const context = await browser.newContext({
      userAgent: profile.userAgent, viewport: profile.viewport,
      deviceScaleFactor: profile.deviceScaleFactor,
      locale: profile.locale, timezoneId: profile.timezoneId,
      // Intercepting egress proxies (this VM's included) re-sign TLS
      // with their own CA, so Chromium reports ERR_CERT_AUTHORITY_INVALID
      // and never loads Google. ignoreHTTPSErrors lets the lab run
      // behind such a proxy; it does not hide Google's own blocks,
      // which are detected separately (sorry page / CAPTCHA / 429).
      ignoreHTTPSErrors: true,
      ...(proxy ? { proxy: { server: proxy } } : {}),
    });
    // Stealth init script — table stakes only, see README.
    // Playwright's addInitScript(script, arg) is the correct API;
    // page.evaluateOnNewDocument is Puppeteer-only and crashed v2.
    await context.addInitScript((platform) => {
      window.__profilePlatform = platform;
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      Object.defineProperty(navigator, 'platform', { get: () => window.__profilePlatform || 'Win32' });
      if (!window.chrome) window.chrome = { runtime: {}, app: {}, csi: () => {}, loadTimes: () => ({}) };
    }, profile.platform);
    // Network check, before any search: what public IP does Google
    // actually see for THIS session? If it matches an IP another
    // session used recently, the sessions share a network — same
    // Wi-Fi, same public IP — no matter how different the fingerprints
    // are. That is logged as shared_network, never hidden.
    log.apparent_ip = await apparentIp(context);
    if (log.apparent_ip) {
      const prev = seenIps.get(log.apparent_ip);
      if (prev && prev.profileId !== profile.id && Date.now() - prev.at < 60 * 60 * 1000) {
        log.shared_network = true;
        log.steps.push(`NETWORK WARNING: apparent IP ${log.apparent_ip} was already used by another session in the last hour — same network, different fingerprint only`);
      }
      seenIps.set(log.apparent_ip, { at: Date.now(), profileId: profile.id });
      log.steps.push(`apparent public IP for this session: ${log.apparent_ip} (${log.network})`);
    } else {
      log.steps.push('apparent-IP check unavailable (ipify unreachable) — network not verified for this run');
    }
    const page = await context.newPage();

    // Warm-up (v3.2): a real person does not open a brand-new browser
    // and search Google within seconds. Browse a neutral site first,
    // scroll, dwell — the session now has cookies/history before the
    // search, and Google is not the first thing it ever does.
    try {
      const w0 = Date.now();
      // example.com is tiny and fast; wikipedia timed out (20s) via
      // this proxy on the Bing test, which wasted the whole run.
      await page.goto('https://example.com/', { waitUntil: 'domcontentloaded', timeout: 10000 });
      await humanScroll(page, 1);
      await sleep(rand(2000, 4000));
      log.steps.push(`warm-up: browsed example.com, scrolled, dwelled ${Math.round((Date.now() - w0) / 1000)}s before searching`);
    } catch (e) {
      log.steps.push(`warm-up skipped (example.com unreachable: ${String(e.message).split('\n')[0]})`);
    }

    // Real-person flow: open the engine home page, click the search
    // box, type the keyword character-by-character (Gaussian timing,
    // pauses, occasional mistype+backspace — see human.js), press
    // Enter. Only if the box cannot be found do we fall back to a
    // direct search URL, and that fallback is logged as such.
    let resp = await page.goto(ENGINES[engine].home, { waitUntil: 'domcontentloaded', timeout: 30000 });
    log.http_status = resp ? resp.status() : null;
    log.steps.push(`opened ${ENGINES[engine].home} (HTTP ${log.http_status})`);
    await sleep(rand(1200, 2800));
    const input = page.locator(ENGINES[engine].input).first();
    if (await input.count()) {
      // Move the mouse to the box on a Bezier path and hover first —
      // a real hand arrives at the box, it does not teleport there.
      const box = await input.boundingBox().catch(() => null);
      if (box) await bezierMove(page, rand(100, 400), rand(100, 300), box.x + box.width / 2, box.y + box.height / 2);
      // v4.4 fix: the timer used to start BEFORE the page load, so the
      // log claimed typing took ~12s when most of that was navigation
      // + the pre-type pause. Time the typing itself, from here.
      const t0 = Date.now();
      await humanType(page, ENGINES[engine].input, keyword);
      log.typed = true;
      log.steps.push(`typed "${keyword}" into the search box (${Date.now() - t0}ms, human typing)`);
      await page.keyboard.press('Enter');
      await page.waitForSelector(ENGINES[engine].selector, { timeout: 30000 }).catch(() => {});
    } else {
      const url = ENGINES[engine].search(keyword);
      log.steps.push(`search box not found — fallback: direct navigate ${url}`);
      resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      log.http_status = resp ? resp.status() : null;
    }
    if (resp && resp.status() === 429) { log.detection_event = 'http_429'; log.status = 'blocked'; log.steps.push('HTTP 429 — honour Retry-After, back off, do not hammer'); }
    await sleep(rand(1800, 4200));

    const html = await page.content().catch(() => '');
    log.detection_event = await detect(page, engine, html);
    if (log.detection_event !== 'none') {
      log.status = 'blocked'; log.steps.push(`detection event: ${log.detection_event} — stopping, logging, backing off (never solving CAPTCHAs)`);
      const shot = path.join(PROOF_DIR, `${runId}-blocked.png`);
      await page.screenshot({ path: shot }).catch(() => {});
      log.proof_serp = `/proof/${path.basename(shot)}`;
      log.finishedAt = new Date().toISOString(); await context.close(); return log;
    }
    log.dom_validated = true;
    log.serp_title = await page.title().catch(() => null);
    // Result links only — the old count used every http link on the
    // page (header, nav, Google's own links), so it under/over-counted
    // and top_results came back empty on Google, whose result hrefs
    // are /url?q=… redirects, not plain http links.
    log.result_count = await page.locator(ENGINES[engine].resultLink).count().catch(() => 0);
    log.steps.push(`DOM validated (${ENGINES[engine].selector} present), ${log.result_count} result links, page title: "${log.serp_title}"`);
    // Top 3 real results, from Google itself — the proof a reviewer checks.
    log.top_results = await page.locator(ENGINES[engine].resultLink).evaluateAll((els) => els.slice(0, 3).map((a) => ({ text: (a.textContent || '').trim().slice(0, 120), href: a.href }))).catch(() => []);
    const serpShot = path.join(PROOF_DIR, `${runId}-serp.png`);
    await page.screenshot({ path: serpShot }).catch(() => {});
    log.proof_serp = `/proof/${path.basename(serpShot)}`;

    await humanScroll(page);
    log.steps.push('scrolled results page (jittered, multi-step)');

    let clickedUrl = null, dwellSec = 0;
    if (clickResult) {
      const link = page.locator(ENGINES[engine].resultLink).nth(rand(0, Math.max(0, Math.min(4, log.result_count - 1))));
      // v4.4 fix: a result below the fold has no bounding box until it
      // is scrolled into view — that is why one passing search once
      // recorded no click and 0s dwell. Bring it into view first.
      await link.scrollIntoViewIfNeeded().catch(() => {});
      const box = await link.boundingBox().catch(() => null);
      if (box) {
        clickedUrl = await link.getAttribute('href').catch(() => null);
        await bezierMove(page, rand(100, 400), rand(100, 300), box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { delay: rand(80, 160) });
        log.steps.push(`clicked ${clickedUrl} via Bezier mouse`);
        await sleep(rand(1500, 3500));
        const dwellMs = rand(minDwellSec * 1000, maxDwellSec * 1000);
        const t0 = Date.now();
        while (Date.now() - t0 < dwellMs) { await humanScroll(page, 1); await sleep(rand(800, 2500)); }
        dwellSec = Math.round((Date.now() - t0) / 1000);
        log.steps.push(`dwelled ${dwellSec}s on destination, scrolling`);
        log.destination_title = await page.title().catch(() => null);
        const destShot = path.join(PROOF_DIR, `${runId}-destination.png`);
        await page.screenshot({ path: destShot }).catch(() => {});
        log.proof_destination = `/proof/${path.basename(destShot)}`;
        await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
        await sleep(rand(1000, 3000));
      }
    }
    await context.close();
    log.finishedAt = new Date().toISOString();
    log.session_seconds = Math.round((new Date(log.finishedAt) - new Date(startedAt)) / 1000);
    log.clickedUrl = clickedUrl; log.dwellSec = dwellSec; log.status = 'ok';
    return log;
  } catch (err) {
    log.finishedAt = new Date().toISOString(); log.status = 'error'; log.error = String(err && err.message || err); return log;
  } finally { if (browser) await browser.close().catch(() => {}); }
}

// ---------------------------------------------------------------------------
// v4 — runDeviceSession: one persistent device, one real browsing session.
//
// The device's browser storage lives in data/devices/<id>/ and is
// REUSED across sessions (launchPersistentContext), so Google sees a
// returning browser with cookies and history, not a brand-new one
// that appears out of nowhere and searches one keyword.
// A session is autonomous: it decides its own searches — 2–4 of
// them, a mix of the target keyword (targetRatio, default 1 in 4)
// and the device's interest keywords — with pauses, clicks, dwells
// and a return to the results page between searches, like a person
// who asks Google a question, reads, then asks another.
// No human integration is needed per search: the device picks the
// keyword, the order, the dwell and the clicks itself, from its own
// interests and history. The operator only sets the keyword list,
// the ratio and the schedule; the device does the rest.
async function runDeviceSession(opts) {
  const {
    device, engine = 'google', targetKeywords = [], targetRatio = 0.25,
    searchesPerSession = null, minDwellSec = 25, maxDwellSec = 90,
    headless = true,
  } = opts;
  if (!device) throw new Error('runDeviceSession needs a device');
  const { pickKeyword, recordSearch, recordSession } = require('./devices');
  const startedAt = new Date().toISOString();
  const sessionId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const n = searchesPerSession || (2 + Math.floor(Math.random() * 3)); // 2–4
  const log = { sessionId, deviceId: device.id, profileId: device.profileId, engine, startedAt, searchesPlanned: n, searches: [], detection_event: 'none', apparent_ip: null, shared_network: false };
  let context = null;

  try {
    let launchProxy = null;
    if (device.proxy) {
      try { const u = new URL(device.proxy); launchProxy = { server: `${u.protocol}//${u.host}`, ...(u.username ? { username: decodeURIComponent(u.username) } : {}), ...(u.password ? { password: decodeURIComponent(u.password) } : {}) }; }
      catch { launchProxy = { server: device.proxy }; }
    } else if (process.env.PLAYWRIGHT_PROXY) launchProxy = { server: process.env.PLAYWRIGHT_PROXY };

    // Persistent context: storage is NOT wiped after the session.
    context = await chromium.launchPersistentContext(device.userDataDir, {
      headless,
      args: ['--disable-blink-features=AutomationControlled'],
      userAgent: device.userAgent, viewport: device.viewport,
      deviceScaleFactor: device.deviceScaleFactor,
      locale: device.locale, timezoneId: device.timezoneId,
      ignoreHTTPSErrors: true,
      ...(launchProxy ? { proxy: launchProxy } : {}),
    });
    log.network = device.proxy ? 'device proxy (distinct egress)' : (process.env.PLAYWRIGHT_PROXY ? 'local forward proxy' : 'direct');
    await context.addInitScript((platform) => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      Object.defineProperty(navigator, 'platform', { get: () => platform });
    }, device.platform);
    log.apparent_ip = await apparentIp(context);
    if (log.apparent_ip) {
      const prev = seenIps.get(log.apparent_ip);
      if (prev && prev.profileId !== device.profileId && Date.now() - prev.at < 60 * 60 * 1000) {
        log.shared_network = true;
        log.steps = [`NETWORK WARNING: apparent IP ${log.apparent_ip} was already used by another device in the last hour`];
      }
      seenIps.set(log.apparent_ip, { at: Date.now(), profileId: device.profileId });
    }
    const page = context.pages()[0] || await context.newPage();
    recordSession(device.id);

    // Warm-up on an interest site, not a blank page: a person opens
    // their browser and reads something before they search.
    try {
      await page.goto('https://en.wikipedia.org/wiki/Main_Page', { waitUntil: 'domcontentloaded', timeout: 15000 });
      await humanScroll(page, 2);
      await sleep(rand(3000, 6000));
    } catch { /* warm-up is best-effort; the searches are the test */ }

    for (let i = 0; i < n; i++) {
      const { keyword, kind } = pickKeyword(device, targetKeywords, targetRatio);
      const sub = await runOneSearchInSession(page, { keyword, kind, engine, minDwellSec, maxDwellSec });
      log.searches.push(sub);
      recordSearch(device.id, { keyword, kind, clickedUrl: sub.clickedUrl || null, dwellSec: sub.dwellSec || 0, status: sub.status });
      if (sub.detection_event && sub.detection_event !== 'none') { log.detection_event = sub.detection_event; log.status = 'blocked'; break; }
      // Between searches a person pauses, sometimes minutes. Here:
      // a short pause, longer when the next search is a while away.
      if (i < n - 1) await sleep(rand(8000, 30000));
    }
    log.status = log.detection_event === 'none' ? 'ok' : 'blocked';
    log.finishedAt = new Date().toISOString();
    log.session_seconds = Math.round((new Date(log.finishedAt) - new Date(startedAt)) / 1000);
    return log;
  } catch (err) {
    log.finishedAt = new Date().toISOString(); log.status = 'error'; log.error = String(err && err.message || err); return log;
  } finally { if (context) await context.close().catch(() => {}); }
}

// One search inside an already-open persistent session: type, read
// results, click a real result, dwell, come back.
async function runOneSearchInSession(page, { keyword, kind, engine, minDwellSec, maxDwellSec }) {
  const t0 = Date.now();
  const sub = { keyword, kind, detection_event: 'none', typed: false, result_count: 0, clickedUrl: null, dwellSec: 0 };
  try {
    const resp = await page.goto(ENGINES[engine].home, { waitUntil: 'domcontentloaded', timeout: 30000 });
    sub.http_status = resp ? resp.status() : null;
    await sleep(rand(1200, 2800));
    // Consent: a brand-new persistent profile can be shown Google's
    // "Before you continue" screen. A real person clicks Reject all
    // and carries on — so does the device. (Device 2's first session,
    // 5 Dec 18:49, hit empty_dom on its first search; the blocked
    // screenshot also failed to save, so the cause was unprovable —
    // both are fixed here: consent is handled, and the page title/URL
    // are recorded on every detection event.)
    try {
      const reject = page.getByRole('button', { name: /reject all/i }).first();
      if (await reject.count()) { await reject.click({ timeout: 5000 }); await sleep(rand(1000, 2000)); sub.consent = 'rejected'; }
    } catch { /* no consent screen — carry on */ }
    const input = page.locator(ENGINES[engine].input).first();
    if (await input.count()) {
      const box = await input.boundingBox().catch(() => null);
      if (box) await bezierMove(page, rand(100, 400), rand(100, 300), box.x + box.width / 2, box.y + box.height / 2);
      await humanType(page, ENGINES[engine].input, keyword);
      sub.typed = true;
      await page.keyboard.press('Enter');
      await page.waitForSelector(ENGINES[engine].selector, { timeout: 30000 }).catch(() => {});
    } else {
      await page.goto(ENGINES[engine].search(keyword), { waitUntil: 'domcontentloaded', timeout: 30000 });
      sub.fallback = 'direct navigate';
    }
    await sleep(rand(1800, 4200));
    const html = await page.content().catch(() => '');
    sub.detection_event = await detect(page, engine, html);
    if (sub.detection_event === 'empty_dom') {
      // One retry: the results may simply be slow to render. Only
      // after a second check is it really a block.
      await sleep(5000);
      const retry = await detect(page, engine, await page.content().catch(() => ''));
      if (retry === 'none') sub.detection_event = 'none';
    }
    if (sub.detection_event !== 'none') {
      sub.status = 'blocked';
      sub.page_title = await page.title().catch(() => null);
      sub.page_url = page.url();
      const shot = path.join(PROOF_DIR, `${Date.now()}-device-blocked.png`);
      try { await page.screenshot({ path: shot }); sub.proof_serp = `/proof/${path.basename(shot)}`; }
      catch (e) { sub.screenshot_error = String(e.message).split('\n')[0]; }
      return sub;
    }
    sub.serp_title = await page.title().catch(() => null);
    sub.result_count = await page.locator(ENGINES[engine].resultLink).count().catch(() => 0);
    sub.top_results = await page.locator(ENGINES[engine].resultLink).evaluateAll((els) => els.slice(0, 3).map((a) => ({ text: (a.textContent || '').trim().slice(0, 120), href: a.href }))).catch(() => []);
    const serpShot = path.join(PROOF_DIR, `${Date.now()}-device-serp.png`);
    await page.screenshot({ path: serpShot }).catch(() => {});
    sub.proof_serp = `/proof/${path.basename(serpShot)}`;
    await humanScroll(page);
    const link = page.locator(ENGINES[engine].resultLink).nth(rand(0, Math.max(0, Math.min(4, sub.result_count - 1))));
    // v4.4 fix: scroll the chosen result into view first (see above).
    await link.scrollIntoViewIfNeeded().catch(() => {});
    const box = await link.boundingBox().catch(() => null);
    if (box) {
      sub.clickedUrl = await link.getAttribute('href').catch(() => null);
      await bezierMove(page, rand(100, 400), rand(100, 300), box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { delay: rand(80, 160) });
      await sleep(rand(1500, 3500));
      const dwellMs = rand(minDwellSec * 1000, maxDwellSec * 1000);
      const d0 = Date.now();
      while (Date.now() - d0 < dwellMs) { await humanScroll(page, 1); await sleep(rand(800, 2500)); }
      sub.dwellSec = Math.round((Date.now() - d0) / 1000);
      sub.destination_title = await page.title().catch(() => null);
      await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
      await sleep(rand(1000, 3000));
    }
    sub.session_seconds = Math.round((Date.now() - t0) / 1000);
    sub.status = 'ok';
    return sub;
  } catch (err) { sub.status = 'error'; sub.error = String(err && err.message || err); return sub; }
}

module.exports = { runSearchSession, runDeviceSession, ENGINES, proxyCounts };
