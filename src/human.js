// human.js — human-like input, bounded not maximally random.
// Research §2.3: cubic Bezier mouse (12–50 steps, ease-in/out, ~1.5px
// wobble, 15% overshoot), Gaussian typing (~70ms mean), jittered
// multi-step scroll. Excessive randomness is as implausible as
// perfect regularity, so every behaviour stays inside a per-session
// pace range that is consistent within that session.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
// Gaussian (Box–Muller), clamped, for inter-key delays
function gaussian(mean, spread, min, max) {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return Math.max(min, Math.min(max, Math.round(mean + z * spread)));
}

async function bezierMove(page, fromX, fromY, toX, toY) {
  // cubic Bezier with 2 random perpendicular control points
  const steps = rand(12, 50);
  const cx1 = fromX + (toX - fromX) * 0.3 + rand(-60, 60);
  const cy1 = fromY + (toY - fromY) * 0.3 + rand(-40, 40);
  const cx2 = fromX + (toX - fromX) * 0.7 + rand(-60, 60);
  const cy2 = fromY + (toY - fromY) * 0.7 + rand(-40, 40);
  let lastX = fromX, lastY = fromY;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    // ease-in-out
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const x = Math.pow(1 - e, 3) * fromX + 3 * Math.pow(1 - e, 2) * e * cx1 + 3 * (1 - e) * e * e * cx2 + e * e * e * toX + rand(-1, 1);
    const y = Math.pow(1 - e, 3) * fromY + 3 * Math.pow(1 - e, 2) * e * cy1 + 3 * (1 - e) * e * e * cy2 + e * e * e * toY + rand(-1, 1);
    await page.mouse.move(x, y);
    lastX = x; lastY = y;
    await sleep(rand(8, 28));
  }
  // 15% overshoot + correction, like a real hand
  if (Math.random() < 0.15) {
    await page.mouse.move(lastX + rand(4, 10), lastY + rand(-4, 4));
    await sleep(rand(40, 120));
    await page.mouse.move(toX, toY);
  }
  await sleep(rand(60, 180)); // hover pause before click
}

async function humanType(page, selector, text) {
  await page.click(selector, { delay: rand(60, 180) });
  for (const ch of text) {
    await page.keyboard.type(ch, { delay: gaussian(68, 24, 30, 160) });
    if (ch === ' ' || ch === ',' || ch === '.') await sleep(rand(100, 280));
    if (Math.random() < 0.05) await sleep(rand(300, 600)); // thinking pause
    if (Math.random() < 0.01) { // occasional mistype + backspace
      await page.keyboard.type('x');
      await sleep(rand(80, 200));
      await page.keyboard.press('Backspace');
    }
  }
}

async function humanScroll(page, steps = null) {
  const total = steps ?? rand(3, 7);
  for (let i = 0; i < total; i++) {
    await page.mouse.wheel(0, rand(300, 800));
    await sleep(rand(600, 2200));
    await page.mouse.move(rand(100, 900), rand(100, 600), { steps: rand(3, 10) });
    await sleep(rand(200, 900));
  }
}

module.exports = { sleep, rand, gaussian, bezierMove, humanType, humanScroll };
