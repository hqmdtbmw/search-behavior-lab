// profiles.js — coherent identities (research §2.1).
// One profile = one plausible device/person. UA + client hints + platform
// + locale + timezone + viewport + proxy geo must all describe THAT device.
// Stable WITHIN a session, varied BETWEEN sessions. Never randomise
// one field in isolation — incoherence across layers is what gets flagged.

const PROFILES = [
  {
    id: 'win10-chrome-lagos',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'Win32', locale: 'en-NG', timezoneId: 'Africa/Lagos',
    viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1,
    languages: ['en-NG', 'en'],
  },
  {
    id: 'win11-chrome-london',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'Win32', locale: 'en-GB', timezoneId: 'Europe/London',
    viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1,
    languages: ['en-GB', 'en'],
  },
  {
    id: 'mac-chrome-newyork',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'MacIntel', locale: 'en-US', timezoneId: 'America/New_York',
    viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2,
    languages: ['en-US', 'en'],
  },
  {
    // v3.2 fix: the old 'mac-safari-toronto' profile claimed to be
    // Safari (Version/18.2, WebKit 605.1.15) while the browser is
    // Chromium — engine and UA disagreed, a classic incoherence flag.
    // Chromium can only plausibly be Chrome (or Edge). Safari is gone.
    id: 'mac-chrome-toronto',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'MacIntel', locale: 'en-CA', timezoneId: 'America/Toronto',
    viewport: { width: 1536, height: 864 }, deviceScaleFactor: 2,
    languages: ['en-CA', 'en'],
  },
  {
    id: 'linux-chrome-berlin',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'Linux x86_64', locale: 'de-DE', timezoneId: 'Europe/Berlin',
    viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1,
    languages: ['de-DE', 'de', 'en'],
  },
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function pickProfile() { return pick(PROFILES); }

module.exports = { PROFILES, pickProfile };
