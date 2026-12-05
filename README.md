# Search Behaviour Lab

> **Disclaimer — research experiment only, temporary.**
> This repository will be **deleted entirely on Monday 7 December 2026**, two days after sharing, per agreement. Do not fork, mirror, or reuse it for live ranking manipulation. See `DISCLAIMER.md`. **No automation tool is 100% undetectable** — Google and other engines update detection continuously. This lab studies the behaviour and its detection signals; it does not promise invisibility.

A research build for studying automated search behaviour — and how it is detected.

You enter a **keyword**, pick a **search engine**, set **how many times a day** to run it, and the system runs it in the background. Every run is a fresh browser session that behaves like a person: it loads the results, scrolls, moves the mouse, clicks a result, stays on the page for a while scrolling, then comes back out and closes. Multiple instances can run in parallel, each in its own isolated context, and each can use a different proxy — so each appears to come from a different location.

## What it does

| Feature | Where |
|---|---|
| Keyword + engine picker (Google, Bing, DuckDuckGo, Brave, Yahoo) | UI + `src/simulator.js` `ENGINES` |
| Schedule: 1–500 times/day, jittered ±20% so runs don't land on a clock grid | `src/scheduler.js` |
| Fresh browser every run: new profile, cookies cleared, random UA / viewport / locale / timezone | `src/simulator.js` |
| Human-like: random delays, stepwise scroll, mouse drift, click a top-5 result, dwell 25–90s (configurable), scroll the destination, go back | `src/simulator.js` |
| Parallel instances: 1–20 at once, each with its own proxy | UI `concurrency` + `proxies` |
| Session controls that auto-update: devices, times/day, min/max dwell, interval (auto or 30s / 2m / 30m / 2h) — the plan (interval, total searches/day, total dwell) recalculates instantly in the UI and on the Pages demo | `public/index.html`, `docs/index.html`, `server.js` `derived()` |
| Runs in background, headless — you don't see the browser | `headless: true` |
| Full run log: keyword, engine, fingerprint used, clicked URL, dwell time, errors | `GET /api/runs`, `data/runs.json` |

## GitHub Pages — visual demo only

GitHub Pages is static hosting: it **cannot** run the Playwright browser engine. The Pages site (`docs/index.html`) is a working visual demo in the browser — enter a keyword and engine, press Run, and watch virtual devices simulate navigate → scroll → click → dwell → return, with a live log.

The real engine runs locally (below). The Pages demo mirrors its steps exactly, so reviewers can see what it does without running the backend.

Enable Pages from the repo: Settings → Pages → Deploy from branch → `main` → `/docs`.

## Run it (real engine, locally)

```bash
npm install
npx playwright install chromium
npm start
# open http://localhost:3000
```

Create a job in the UI, or test one run immediately with **Run now**.
Jobs survive a restart — they are stored in `data/jobs.json` and rescheduled on boot.

### Prove it works — from Google itself (`npm run selftest`)

A demo animation proves nothing. A real run proves itself by what Google returns:

```bash
npm run selftest
# one real Google session, dwell 5–8s, prints the full record as JSON
```

Every run records: HTTP status from the engine, the results-page title, the top 3 real results (text + links, read from the live SERP DOM), whether the keyword was **typed into the real search box**, fingerprint / viewport / locale / timezone, dwell seconds, session length, and any detection event (CAPTCHA / sorry page / 429 / empty DOM). It also saves a **SERP screenshot** and a **destination screenshot** under `data/proof/` — linked from the dashboard run log (`/proof/...`).

If Chromium in your environment cannot reach the internet at all (for example a sandboxed VM whose egress proxy Chromium cannot use), the self-test says so plainly instead of pretending the run worked. On a normal machine it goes direct to Google.

### v3 fixes (5 Dec 2026) — the real engine was broken, and that is why it looked like a toy

Two real bugs, found by actually running a session instead of only checking the server health page:

1. `src/simulator.js` called `page.evaluateOnNewDocument(...)` — that is a **Puppeteer** API, it does not exist in Playwright. Every v2 real run crashed in ~2 seconds, before ever reaching Google. v3 removes it and passes the platform through Playwright's `context.addInitScript(script, arg)`.
2. Chromium does not read the shell's `HTTP_PROXY` env vars, so in a proxy environment it failed with `ERR_TUNNEL_CONNECTION_FAILED`. v3 passes the environment proxy to `chromium.launch()` (auth as separate username/password fields) when no user proxy is supplied; on a normal machine the env var is unset and it goes direct. Proxy credentials are never logged.

v3 also types the keyword into the engine's real search box (Gaussian typing, pauses, occasional mistype+backspace) instead of only jumping to a search URL, and captures the proof screenshots above.

### The honest limit — trending / #1 globally

Google Trends and “#1 globally” are not a counter you fill from one machine. They are driven by massive numbers of distinct, real people searching at the same time, plus news coverage, clicks from many different networks and locations, and history. 20 devices × 500 searches a day = 10,000 searches a day — a rounding error against billions of daily searches, and searches sharing one IP / network, one timing pattern or one fingerprint pool are correlated and discounted or flagged, not counted as 10,000 independent people. This lab can honestly prove **the mechanism** — a real browser can open Google, type, scroll, click and dwell, and Google returns a real results page — but it cannot honestly prove, or deliver, making a keyword trend or rank #1 from a single machine. Its honest use for a government/agency reviewer is as a **detector's test rig**: run it, watch what Google does (200, 429, sorry page, CAPTCHA), and learn how such traffic is spotted.

## Files

```
server.js            Express API + static UI, job storage
src/simulator.js     One human-like search session (Playwright)
src/scheduler.js     Times-per-day → jittered schedule
public/index.html    Dashboard: create jobs, pause/resume, run log
data/jobs.json       Jobs (created at runtime)
data/runs.json       Run history (created at runtime)
```

## Detection signals — the countermeasure side

This is the part that makes the lab useful for research. The behaviours above are exactly what detection systems look for:

- **Perfect timing** — fixed intervals are a giveaway. That's why the scheduler jitters ±20%.
- **Identical fingerprints** — same UA/viewport/timezone every time. Each run randomises these, but a small pool (5 UAs, 5 viewports) is still detectable at scale.
- **No mouse / scroll variance** — bots scroll in straight lines. The simulator adds drift and variable pauses.
- **Proxy / datacentre IPs** — most cheap proxies are known datacentre ranges. Residential proxies look different, but their ASN and history are still visible.
- **Click-through without intent** — clicking a random top-5 result, dwelling, then bouncing back to results is a pattern. Real users have varied intent, query reformulation, and longer sessions.
- **Headless tells** — Playwright/Chromium leaves traces (`navigator.webdriver`, missing plugins, rendering quirks). A detector that checks those will flag headless runs even with a perfect fingerprint.

For a countermeasure study, log these per run (the UI already shows them) and compare: which runs get CAPTCHAs, blocks, or different result pages, and what changed between them. That comparison is the research output.

## Scope note

Built as a controlled lab for authorised research into how this kind of automation works and how to detect/counter it. It does not provide proxies, accounts, or any target list — you supply your own proxies and your own keywords, and you are responsible for running it only where you have permission to test.
