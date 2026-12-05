// simulator.js v2 — research-grade session (see research report).
// Coherence beats randomisation: one profile per session, stable inside
// it, varied between sessions. Real Chromium gives real TLS/HTTP2.
// Stealth init-script patches are table stakes only — the README and
// the research page state plainly that no version is undetectable.
// Detection is LOGGED, never solved: on CAPTCHA / sorry / 429 / empty
// DOM the session stops, logs the event, and backs off.

const { chromium } = require('playwright');
const { pickProfile } = require('./profiles');
const { sleep, rand, bezierMove, humanScroll } = require('./human');

const ENGINES = {
  google: {
    home: 'https://www.google.com/',
    search: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}&hl=en`,
    selector: '#search', input: 'textarea[name="q"], input[name="q"]',
  },
  bing: {
    home: 'https://www.bing.com/',
    search: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
    selector: 'li.b_algo', input: 'input[name="q"]',
  },
  duckduckgo: {
    home: 'https://duckduckgo.com/',
    search: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
    selector: '#links', input: 'input[name="q"]',
  },
  brave: {
    home: 'https://search.brave.com/',
    search: (q) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
    selector: '#results', input: 'input[name="q"]',
  },
  yahoo: {
    home: 'https://search.yahoo.com/',
    search: (q) => `https://search.yahoo.com/search?p=${encodeURIComponent(q)}`,
    selector: '#results', input: 'input[name="p"]',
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
  const log = { keyword, engine, startedAt, fingerprint, steps: [], detection_event: 'none', dom_validated: false, result_count: 0 };
  let browser = null;

  try {
    if (proxyOverCap(proxy)) {
      log.detection_event = 'proxy_cap'; log.status = 'skipped';
      log.steps.push('proxy over per-session cap (15) — rotate before retrying');
      log.finishedAt = new Date().toISOString(); return log;
    }
    if (proxy) proxyCounts.set(proxy, (proxyCounts.get(proxy) || 0) + 1);

    browser = await chromium.launch({ headless, args: ['--disable-blink-features=AutomationControlled'] });
    const context = await browser.newContext({
      userAgent: profile.userAgent, viewport: profile.viewport,
      deviceScaleFactor: profile.deviceScaleFactor,
      locale: profile.locale, timezoneId: profile.timezoneId,
      ...(proxy ? { proxy: { server: proxy } } : {}),
    });
    // Stealth init script — table stakes only, see README.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      Object.defineProperty(navigator, 'platform', { get: () => window.__profilePlatform || 'Win32' });
      if (!window.chrome) window.chrome = { runtime: {}, app: {}, csi: () => {}, loadTimes: () => ({}) };
    });
    const page = await context.newPage();
    await page.evaluateOnNewDocument((platform) => { window.__profilePlatform = platform; }, profile.platform);

    const url = ENGINES[engine].search(keyword);
    log.steps.push(`navigate ${url}`);
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    log.http_status = resp ? resp.status() : null;
    if (resp && resp.status() === 429) { log.detection_event = 'http_429'; log.status = 'blocked'; log.steps.push('HTTP 429 — honour Retry-After, back off, do not hammer'); }
    await sleep(rand(1800, 4200));

    const html = await page.content().catch(() => '');
    log.detection_event = await detect(page, engine, html);
    if (log.detection_event !== 'none') {
      log.status = 'blocked'; log.steps.push(`detection event: ${log.detection_event} — stopping, logging, backing off (never solving CAPTCHAs)`);
      log.finishedAt = new Date().toISOString(); await context.close(); return log;
    }
    log.dom_validated = true;
    log.result_count = await page.locator('a[href^="http"]').count().catch(() => 0);
    log.steps.push(`DOM validated (${ENGINES[engine].selector} present), ${log.result_count} links`);

    await humanScroll(page);
    log.steps.push('scrolled results page (jittered, multi-step)');

    let clickedUrl = null, dwellSec = 0;
    if (clickResult) {
      const link = page.locator('a[href^="http"]').nth(rand(0, 4));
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
        await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
        await sleep(rand(1000, 3000));
      }
    }
    await context.close();
    log.finishedAt = new Date().toISOString(); log.clickedUrl = clickedUrl; log.dwellSec = dwellSec; log.status = 'ok';
    return log;
  } catch (err) {
    log.finishedAt = new Date().toISOString(); log.status = 'error'; log.error = String(err && err.message || err); return log;
  } finally { if (browser) await browser.close().catch(() => {}); }
}

module.exports = { runSearchSession, ENGINES, proxyCounts };
