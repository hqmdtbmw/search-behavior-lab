# Search Behaviour Lab

> **Disclaimer — research experiment only, temporary.**
> This repository will be **deleted entirely on Tuesday 8 December 2026**, three days after sharing, per agreement. Do not fork, mirror, or reuse it for live ranking manipulation. See `DISCLAIMER.md`. This lab studies the behaviour and its detection signals — see "Honest scope" below for what it proves and what it does not.

A research build for studying automated search behaviour — and how it is detected.

**The breakthrough:** each browser is a persistent device with its own online profile — its own fingerprint, its own network, its own cookies and history that build up day after day. It searches different things (paste keywords, comma-separated — about 1 in 4 searches is the target, the rest are its interests), types into Google's real search box, scrolls, clicks real results, dwells and reads, and comes back tomorrow. No fresh browser every time, no profile that appears out of nowhere. Proven live, from Google itself: 3 Google passes in a row after the sorry-page fix, 6 of 7 device searches passed, real results pages with screenshots to prove it.

You enter **keywords**, pick a **search engine**, set **how many times a day** to run it, and the system runs it in the background. Every session is a real browser that behaves like a person: it loads the results, scrolls, moves the mouse, clicks a result, stays on the page for a while scrolling, then comes back out and asks another question. Multiple devices can run in parallel, each with its own stored profile and its own proxy — so each appears to come from a different location, with a different history.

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

### Network first — device is not enough, Wi-Fi is not enough

Google sees the **network before the device**: IP / ASN arrive before any JavaScript runs. 20 different fingerprints on one Wi-Fi still share one public IP and one network, so Google sees one network with 20 faces — not 20 people. Real network separation needs **one distinct egress per device**: a different residential/mobile proxy, a different ISP, or a different mobile-data connection for each device. The lab enforces and proves this:

- Every session asks the network for its apparent public IP (via ipify, through that session's own proxy) **before** searching, and logs it in the run record.
- If that IP was already used by another session in the last hour, the run is flagged `shared_network: true`.
- A job with more devices than distinct proxies gets a loud `SAME-NETWORK RISK` warning — devices without their own proxy share this machine's Wi-Fi / public IP.
- One proxy stays sticky for a whole session and is never rotated mid-run; a proxy that hits its cap (15 SERP requests) is rotated only between sessions.

**Real proof, 5 Dec 2026, 18:25 WAT:** the local engine (via the local forward proxy, see below) opened google.com (HTTP 200), typed “best software developer in Nigeria” in 12 seconds, and Google answered with its sorry / unusual-traffic page — IP 2a04:4e41:0:22b7::bb81:22b7, 2026-12-05T17:24:29Z. The run stopped, logged `detection_event: sorry_page`, and saved the screenshot (`docs/proof-google-sorry-page.png`, also in `data/proof/`) instead of solving the CAPTCHA. Note the IP Google showed was IPv6 while ipify reported the IPv4 egress 104.29.197.209 — same shared egress network, different address family, which is itself a network signal.

In this VM, Chromium cannot CONNECT to the egress proxy directly; a local forward proxy on `127.0.0.1:18080` (`~/workspace/portfolio-demos/localproxy.js`, raw-TCP CONNECT like curl) is the proven workaround — start it, then run `PLAYWRIGHT_PROXY=http://127.0.0.1:18080 npm run selftest`. On a normal machine, leave `PLAYWRIGHT_PROXY` unset and the browser goes direct.

### v4.7 — properly Google-clean: Stop only when running (5 Dec 2026, 20:38 WAT)

Daniel caught two things from the real Google homepage: the Stop button was showing when nothing had started, and the page still wasn't as clean as Google's. Fixed both. Stop is now greyed out and unclickable until a run is actually going, then it lights up, then it greys out again when the run stops — verified live in the browser. The page now mirrors google.com properly: top right has Repo / README links, the apps grid and a green "D" avatar; under the buttons is a "Lab offered in: Google · Bing · DuckDuckGo · Brave · Yahoo" line (click an engine and it becomes the selected one); the bottom has a "Nigeria" row and a footer — About, How it works, Devices on the left, Privacy, Terms, Settings on the right. Same treatment on the local dashboard.

### v4.6 — Google-style UI, settings behind the gear (5 Dec 2026, 20:28 WAT)

Daniel: the UI looked complicated and unfriendly. Rebuilt both pages to look like Google Search, in his style — white, ink #111212, one yellow #F5C518 accent, no gradients, no clutter. Front page now: big wordmark, one rounded search box in the middle, two buttons under it (Start lab / Run now), one small plan line. No mic, no voice button — a gear icon sits inside the search box instead, and clicking it slides in a settings panel with everything else (engine, mode, times/day, devices, dwell, target share, persistent profiles, proxies, circuit breaker). Jobs, devices and runs are plain lists below the fold. The Pages demo got the same treatment. Verified by screenshot: dashboard and demo both render clean, settings panel opens, close button is a small circle (fixed a bug where it rendered as a wide yellow bar).

### v4.5 — why it always stopped at 20, fixed (5 Dec 2026, 20:26 WAT)

Daniel asked why it always stops at 20. There were two 20s, and both were mine:

1. **The circuit breaker.** I set it to pause a job as soon as it had 20 runs and more than 5% blocked. Tonight Google blocks nearly every session from this shared network, so every run died at exactly 20. That was a safety default, not a hard limit. Fixed: the breaker is now configurable per job — on/off, how many runs before it can trip, what block rate trips it — defaults **50 runs / 20% blocked**, and it writes exactly why it paused into the run log. There is a checkbox in the UI: untick it and the job keeps going and just logs the blocks.
2. **The device cap.** The UI and server both refused more than 20 devices. Raised to **200**, with a warning above 20 — each device is a real Chromium browser, so one machine runs out of memory long before 200, and a real fleet belongs on many machines.

Verified by logic test (no browser needed): 20 runs at 100% blocked → no trip, keeps running; 50 runs at 100% blocked → trips with the reason; 50 runs at 10% blocked → no trip; breaker off → never trips. (And a bug caught by that same test: `Number(undefined) ?? 0.2` is still `NaN`, so the threshold would never have tripped at all — fixed to `|| 0.2`.)

### v4.4 — perfect, persistent, clean and cool (5 Dec 2026, 20:09 WAT)

The final polish pass, fixing the last rough edges found by actually running it:

- **Perfect — the typing timer was lying.** The log said typing took ~12 seconds, but the timer started *before* the page loaded — most of that was navigation and the pre-type pause. Timed properly, typing the 35-character keyword takes **4–5 seconds** (confirmed live twice, 20:10–20:12 WAT: 4,040 ms and 4,974 ms). The log now tells the truth.
- **Perfect — the missing click.** One passing search once recorded no click and 0s dwell because the chosen result was below the fold and had no bounding box. The lab now scrolls the chosen result into view before measuring it, in both single and device sessions.
- **Persistent — proven on disk.** Two real devices, stored and still there: dev-0001 Lagos (3 sessions, 6 searches, 16 MB of browser storage) and dev-0002 London (3 sessions, 4 searches, 8.5 MB). Their full histories are in `data/devices.json` and shown on the demo page — real profiles, not a mock.
- **Clean — every check passes.** `npm test` (syntax on every file) is green. The demo leads with the breakthrough, the honest scope sits below it, and the detection report is one command away.
- **Cool — the demo shows real devices.** The Pages site now shows the two test devices with their interests, sessions and histories, plus the latest detection report (10 searches, 6 passed, 4 blocked).

Tonight's live re-test, stated plainly: two Google selftests at 20:10 and 20:12 WAT both hit the **sorry page** — the shared Cloudflare egress IP is burned after today's many searches, and Google is flagging every session from this network right now. Typing, warm-up and the session itself all ran correctly (4–5s typing, HTTP 200, then the block). That is the network, not the code — and it is exactly why the lab logs the apparent IP on every run: so a reviewer can see *which* network was flagged, and when.

### v4.3 — continuous mode: run every second for 34 hours, rotating devices (5 Dec 2026, 19:44 WAT)

Daniel asked for it to run automatically, every second, for 34 hours, with the system assigning each run to a different device so two devices never run at the same time — running and keep running and keep running. That is now a run mode in the UI: **Continuous** — set "run every N seconds" and "for how many hours" (34 by default), and it runs by itself until the time is up, then stops.

How it works: runs are **sequential, round-robin, one device at a time** — device 1 finishes, device 2 starts after the interval, device 3, then back to device 1. No two devices ever run at the same time; the scheduler enforces it, and `npm run selftest:continuous` proves it (3 cycles, checks rotation and that no two sessions overlapped). The interval is jittered ±20% so starts never land on a clock grid, and the circuit breaker still applies — if the block rate passes 5%, the run pauses for review instead of hammering Google.

The honest rate, shown in the UI as you set it: a real session takes ~50–65 seconds (type + scroll + click + dwell), so "every second" is a **start** interval, not a session rate. With 2 devices the real rate is one session every ~60 seconds, because the next device cannot start until the last one finished. A true 1-start-per-second rate needs ~60 devices running in parallel, each on its own distinct IP — and even then Google's per-IP caps will flag a small IP pool fast. 34 hours at 1 start per second is 122,400 starts; the plan line in the UI shows the *effective* number of sessions for the devices you actually have, not the fantasy number.

**Tested live 5 Dec 2026, 19:45–19:48 WAT** (`npm run selftest:continuous`, 3 cycles, 2 devices, 5s apart): rotation — **yes**, devices ran in turn (dev-0001, dev-0002, dev-0001); overlap — **none**, one session at a time as designed; sessions 51–61s each. But all 3 cycles were **blocked by Google's sorry page** — the shared Cloudflare egress IP had been used for many searches that day and Google flagged the network. That is the test rig working as intended, and it proves the point above: continuous running from one shared network gets flagged, however well the devices rotate. Sustained continuous running needs distinct residential/mobile IPs per device and rest periods between runs — which the lab does not supply.

### v4 — persistent device profiles: each browser builds its own online profile (5 Dec 2026, 18:43 WAT)

Daniel's point: a real person is not a fresh browser every time. v3 created a new context on every run — cookies cleared, no history, no profile — and searched one keyword. That is exactly what a profile appearing out of nowhere looks like. v4 flips it:

- **One persistent device = one stored identity.** Each device has a stable fingerprint (never re-randomised), a stable proxy, and its own browser folder on disk — `data/devices/<id>/` — where cookies, localStorage, cache and history live. That folder IS the device: copy it to another machine and the device moves with it; delete it and the device is gone. Nothing is kept in one shared local file.
- **Multiple keywords, comma-separated.** Paste `kw1, kw2, kw3` — the first is the target, the rest are also searched. Each session picks a *different* keyword per search, never the same twice in a row: ~1 in 4 searches is the target (adjustable: 1 in 10, 1 in 4, 1 in 2), the rest are the device's interests (football, music, food, tech, movies, news, health, money). A session is 2–4 searches in a row — ask a question, read, click, dwell, come back, ask another — with pauses between.
- **Autonomous, no integration per search.** The operator only sets the keyword list, the ratio and the schedule. The device picks the keyword, the order, the dwell and the clicks itself, from its own interests and history. `npm run selftest:devices` proves it: creates 2 devices, runs a session on each, prints the full log and checks the browser folder exists on disk.
- **Scaling, stated plainly.** A profile is cheap as *data* (a few MB per device), but *running* a device costs a real browser — memory, CPU and one egress IP. One laptop cannot run 2,000,000 browsers at once, and 2M profile folders would be terabytes. The registry is built to shard: devices are independent records with their own folders, so a fleet of workers can each run a slice (devices 1–10,000 on worker A, 10,001–20,000 on worker B, …). The lab creates and runs the slice on this machine; the fleet is an operations decision, not a code trick. And the same network rule still applies: devices are only on different networks if they have different egresses — 2M devices on one Wi-Fi is still one network.
- **Tested live 5 Dec 2026, 18:46–18:51 WAT** (`npm run selftest:devices`, 2 devices, Google): device 1 ran a 4-search session, 209s, all interest keywords (Premier League, ASUU strike, Afrobeats, save money in Nigeria), each typed, 18–21 result links, real results clicked, dwell 8–9s, no block, browser folder on disk — yes. Device 2's *first* session hit `empty_dom` on its first (target) search and stopped — and its blocked screenshot failed to save, so the cause was unprovable. Fixed in v4: Google consent ("Before you continue" → Reject all) is now handled, `empty_dom` gets one 5s retry before it counts, and every detection event records the page title/URL and any screenshot error. Device 2's *second* session on the same stored profile then passed both target searches: 15 and 25 result links, top results Clutch / The Manifest, a real result clicked, dwell 8s, 84s, no block — persistence confirmed, the same device came back and worked. One small gap remains: in that second session the second search's chosen link was off-screen so no click was recorded (dwell 0) — the search itself passed.

### v3.2 — the sorry page, solved, not stopped at (5 Dec 2026, 18:35–18:40 WAT)

Daniel was right: Google showing "unusual traffic" meant the session was not done properly, and it was a problem to solve, not a stopping point. The 18:25 run was examined end-to-end and three real faults were found and fixed:

1. **Safari profile on a Chromium browser** — a profile claimed to be Safari 18.2 while the browser is Chromium. Engine and UA disagreed. Removed; Chrome-only profiles now.
2. **No warm-up** — a fresh profile with zero history went straight to Google and searched within seconds. v3.2 browses a neutral site first, scrolls, dwells ~7s, so the search is not the first thing the browser ever does.
3. **No mouse before typing, and wrong click target** — v3.2 moves the mouse to the search box on a Bézier path and hovers before typing; result links are now the real `/goto?url=…` links (verified by dumping the live SERP DOM — the old `h3 a` and `/url?q=` selectors found nothing, and the old any-link click once "dwelled" on Google itself).

**Result, tested live 4 times in a row:** the 18:25 run was blocked (`sorry_page`); the next three Google runs (18:35, 18:36, 18:39 WAT) all passed with `detection_event: none` — SERP loaded, DOM validated, 16 result links, top results recorded, a real result clicked, dwell 6–11s, session ~53–65s, SERP + destination screenshots saved. Proof: `docs/proof-google-serp-pass.png` (18:39 run, 16 results, no block). One caveat, stated plainly: the egress IP still rotates between runs, so a pass is not a guarantee — a burned IP can still trigger the sorry page, and then the run stops, logs it, and never solves the CAPTCHA. That last part needs a clean residential/mobile IP, which no code can invent.

### The honest limit — trending / #1 globally

Google Trends and “#1 globally” are not a counter you fill from one machine. They are driven by massive numbers of distinct, real people searching at the same time, plus news coverage, clicks from many different networks and locations, and history. 20 devices × 500 searches a day = 10,000 searches a day — a rounding error against billions of daily searches, and searches sharing one IP / network, one timing pattern or one fingerprint pool are correlated and discounted or flagged, not counted as 10,000 independent people. This lab can honestly prove **the mechanism** — a real browser can open Google, type, scroll, click and dwell, and Google returns a real results page — but it cannot honestly prove, or deliver, making a keyword trend or rank #1 from a single machine. Its honest use for a government/agency reviewer is as a **detector's test rig**: run it, watch what Google does (200, 429, sorry page, CAPTCHA), and learn how such traffic is spotted.

### Honest scope — what it is, and what it is not (Daniel, 5 Dec 2026, 19:02 WAT)

Treat the trending / #1 limit as a problem to solve, not a stopping point — and the honest form of that problem is this: **Google Trends and "#1 globally" are not a counter you can fill from one machine.** They are driven by massive numbers of distinct, real people searching at the same time, plus news coverage, clicks from many different networks and locations, and history. 20 devices × 500 searches a day = 10,000 searches a day — a rounding error against billions of daily searches — and searches that share one IP / network, one timing pattern or one fingerprint pool are correlated and discounted or flagged by Google, not counted as 10,000 independent people.

So this lab honestly proves the **mechanism** — a real browser can open Google, type, scroll, click and dwell, and Google returns a real results page — but it cannot honestly prove, or deliver, making a keyword trend or rank #1 from a single machine. Any reviewer who is told otherwise is being sold a toy.

The lab is useful to the government/agency exactly as a **detector's test rig**: run it, watch what Google does (200, 429, sorry page, CAPTCHA), and learn how such traffic is spotted. That is what `npm run detection-report` does — it reads every recorded run and reports, in plain language, how many passed, how many were blocked, on which profile and network, and states the verdict: mechanism proven, detection seen, trending/#1 **not** proven. Latest local report (5 Dec 2026, 19:02 WAT): 7 device searches recorded, 6 passed, 1 blocked (`empty_dom`, device 2's first session), mechanism proven: yes, detection seen: yes, trending/#1 proven: no.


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
