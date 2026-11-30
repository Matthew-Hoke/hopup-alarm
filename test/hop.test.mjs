// Run: node test/hop.test.mjs
// Simulates a person in front of the camera (MediaPipe-style landmarks) and checks
// that real hops count and other movements do not.
import { standingCheck, HopCounter, MotionHopCounter, nextOccurrence, levelAt } from '../hop.js';

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (got ${got}, want ${want})`);
}

// deterministic jitter
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);

// A standing body; dy moves it (negative = up), hipDrop bends the knees,
// scale shrinks it around the feet (walking away), ankleLift raises only the feet/heels.
function body({ dy = 0, hipDrop = 0, scale = 1, ankleLift = 0, jitter = 0.004, ankleVis = 0.95, x = 0.5 } = {}) {
  const base = { 0: 0.15, 11: 0.25, 12: 0.25, 13: 0.38, 14: 0.38, 15: 0.48, 16: 0.48,
    23: 0.5, 24: 0.5, 25: 0.68, 26: 0.68, 27: 0.85, 28: 0.85 };
  const xs = { 0: 0, 11: -0.06, 12: 0.06, 13: -0.08, 14: 0.08, 15: -0.08, 16: 0.08,
    23: -0.04, 24: 0.04, 25: -0.04, 26: 0.04, 27: -0.04, 28: 0.04 };
  const lm = [];
  for (let i = 0; i < 33; i++) {
    let y = base[i] ?? 0.3;
    if (i === 23 || i === 24) y += hipDrop;
    if (i === 25 || i === 26) y += hipDrop / 2;
    if (i <= 24 && i !== 0 && hipDrop) y += hipDrop * (i >= 11 ? 1 : 0) * (i >= 23 ? 0 : 1);
    if (i === 0) y += hipDrop;
    if (i === 27 || i === 28) y -= ankleLift;
    y = 0.85 - (0.85 - y) * scale + dy + rnd() * jitter;
    lm.push({ x: x + (xs[i] ?? 0) * scale + rnd() * jitter, y, z: 0,
      visibility: (i === 27 || i === 28) ? ankleVis : 0.95 });
  }
  return lm;
}

function run(counter, frames) { let r; for (const [lm, t] of frames) r = counter.update(lm, t); return r.hops; }

// Builds a timeline: list of segments {ms, fn(progress 0..1) -> body opts}
function timeline(segs, fps = 30) {
  const out = []; let t = 0;
  for (const s of segs) {
    const n = Math.round((s.ms / 1000) * fps);
    for (let i = 0; i < n; i++) { out.push([body(s.fn(i / n)), t]); t += 1000 / fps; }
  }
  return out;
}
const still = (ms) => ({ ms, fn: () => ({}) });
const crouch = (ms) => ({ ms, fn: (p) => ({ hipDrop: 0.04 * Math.sin(Math.PI * p) }) });
const air = (ms, h) => ({ ms, fn: (p) => ({ dy: -h * 4 * p * (1 - p) }) });
const hop = (h = 0.08, airMs = 350) => [crouch(200), air(airMs, h), crouch(150)];

// ---- standing check
check('standing person is standing', standingCheck(body({ jitter: 0 })).ok, true);
check('no person', standingCheck(null).reason, 'none');
check('feet hidden', standingCheck(body({ ankleVis: 0.1 })).reason, 'feet');
check('too far away', standingCheck(body({ scale: 0.3 })).reason, 'far');
const sitting = body({ jitter: 0 }); for (const i of [27, 28]) sitting[i].y = 0.72; for (const i of [25, 26]) sitting[i].y = 0.62;
check('sitting is not standing', standingCheck(sitting).reason, 'sitting');
const lying = body({ jitter: 0 }); lying.forEach((p, i) => { const y = p.y; p.y = 0.5 + (p.x - 0.5) * 0.2; p.x = y; });
check('lying down is not standing', standingCheck(lying).ok, false);

// ---- hops
check('3 normal hops = 3', run(new HopCounter(), timeline([still(1000), ...hop(), still(600), ...hop(), still(600), ...hop(), still(800)])), 3);
check('3 small hops (5cm-ish) = 3', run(new HopCounter(), timeline([still(1000), ...hop(0.05, 280), still(500), ...hop(0.05, 280), still(500), ...hop(0.05, 280), still(800)])), 3);
check('5 back-to-back hops = 5', run(new HopCounter(), timeline([still(1000), ...[1, 2, 3, 4, 5].flatMap(() => hop(0.08, 300)), still(800)])), 5);
check('3 hops at 15 fps = 3', run(new HopCounter(), timeline([still(1000), ...hop(), still(600), ...hop(), still(600), ...hop(), still(800)], 15)), 3);
check('standing still 10 s = 0', run(new HopCounter(), timeline([still(10000)])), 0);
check('3 squats = 0', run(new HopCounter(), timeline([still(1000), ...[1, 2, 3].flatMap(() => [{ ms: 1200, fn: (p) => ({ hipDrop: 0.12 * Math.sin(Math.PI * p) }) }, still(300)])])), 0);
check('3 calf raises = 0', run(new HopCounter(), timeline([still(1000), ...[1, 2, 3].flatMap(() => [{ ms: 700, fn: (p) => ({ ankleLift: 0.02 * Math.sin(Math.PI * p), dy: -0.015 * Math.sin(Math.PI * p) }) }, still(400)])])), 0);
check('walking away from camera = 0', run(new HopCounter(), timeline([still(1000), { ms: 2500, fn: (p) => ({ dy: -0.12 * p, scale: 1 - 0.3 * p }) }, still(2000)])), 0);
check('walking toward camera = 0', run(new HopCounter(), timeline([still(1000), { ms: 2500, fn: (p) => ({ dy: 0.1 * p, scale: 1 + 0.2 * p }) }, still(2000)])), 0);

// losing the person for a moment doesn't break counting
{
  const c = new HopCounter(); const f = timeline([still(1000), ...hop(), still(600), ...hop(), still(600), ...hop(), still(800)]);
  let r; for (let i = 0; i < f.length; i++) r = c.update(i % 9 === 0 ? null : f[i][0], f[i][1]);
  check('3 hops with dropped frames = 3', r.hops, 3);
}

// ---- motion fallback
{
  const m = new MotionHopCounter(); let t = 0, r;
  const feed = (frac, ms) => { for (let i = 0; i < ms / 33; i++) { r = m.update(frac, t); t += 33; } };
  feed(0.01, 1000); for (let k = 0; k < 3; k++) { feed(0.25, 400); feed(0.01, 700); }
  check('motion: 3 bursts = 3 hops', r.hops, 3);
  const m2 = new MotionHopCounter(); t = 0; r = null;
  const feed2 = (frac, ms) => { for (let i = 0; i < ms / 33; i++) { r = m2.update(frac, t); t += 33; } };
  feed2(0.02, 5000); feed2(0.3, 4000); feed2(0.02, 1000);
  check('motion: 4 s of constant movement is not a hop', r.hops, 0);
}

// ---- schedule helpers
const at = new Date(2026, 10, 30, 23, 30);
check('7:00 set at 23:30 rings tomorrow', new Date(nextOccurrence('07:00', at)).getDate(), 1);
check('23:45 set at 23:30 rings today', new Date(nextOccurrence('23:45', at)).getDate(), 30);
check('level at start', levelAt(0, 40), 0);
check('level halfway', levelAt(20000, 40), 2);
check('level at max', levelAt(40000, 40), 4);
check('level long after', levelAt(600000, 40), 4);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
